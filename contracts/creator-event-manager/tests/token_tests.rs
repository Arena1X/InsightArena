/// Integration tests for TokenHelper allowance pre-check (#2401).
///
/// These tests exercise `TokenHelper::transfer_from` directly inside
/// `env.as_contract` so that the real SAC allowance ledger state is
/// observed — `mock_all_auths` bypasses `require_auth` calls but does
/// not fabricate ledger entries, so `client.allowance(from, spender)`
/// still returns the genuine stored value (0 when never set).
use creator_event_manager::storage_types::DataKey;
use creator_event_manager::token::{TokenError, TokenHelper};
use soroban_sdk::testutils::Address as _;
use soroban_sdk::token::{Client as TokenClient, StellarAssetClient};
use soroban_sdk::{Address, Env};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/// Minimal env + contract setup. Returns (env, contract_id, xlm_token).
fn setup() -> (Env, Address, Address) {
    let env = Env::default();
    env.mock_all_auths();

    // Register the contract so we have a real contract address to act as spender.
    let contract_id = env.register(creator_event_manager::CreatorEventManagerContract, ());

    // Deploy a Stellar Asset Contract to use as the token.
    let token_admin = Address::generate(&env);
    let xlm_token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();

    // Initialize the contract so its storage is consistent (required by some
    // internal helpers, though not strictly needed for token-only paths).
    let admin = Address::generate(&env);
    let ai_agent = Address::generate(&env);
    let treasury = Address::generate(&env);
    creator_event_manager::CreatorEventManagerContractClient::new(&env, &contract_id)
        .initialize(&admin, &ai_agent, &treasury, &xlm_token, &1_000_000i128);

    (env, contract_id, xlm_token)
}

/// Mint `amount` tokens to `user` via the SAC admin path.
fn mint(env: &Env, token: &Address, user: &Address, amount: i128) {
    StellarAssetClient::new(env, token).mint(user, &amount);
}

/// Set the allowance that `from` grants to `spender` for `amount` tokens.
/// Uses ledger sequence 0 as a minimal non-expiring expiration ledger.
fn approve(env: &Env, token: &Address, from: &Address, spender: &Address, amount: i128) {
    TokenClient::new(env, token).approve(from, spender, &amount, &10_000u32);
}

// ---------------------------------------------------------------------------
// Test 1: insufficient allowance returns the specific error
// ---------------------------------------------------------------------------

/// When the from-address has not approved the contract for any amount,
/// `transfer_from` must return `TokenError::InsufficientAllowance` and
/// must not attempt the transfer.
#[test]
fn test_transfer_from_insufficient_allowance_returns_specific_error() {
    let (env, contract_id, xlm_token) = setup();

    let from = Address::generate(&env);
    let to = Address::generate(&env);
    let amount: i128 = 500_000;

    // Give `from` a sufficient balance — the allowance is intentionally left
    // at 0 (never approved) to isolate the allowance check.
    mint(&env, &xlm_token, &from, amount);

    let result = env.as_contract(&contract_id, || {
        TokenHelper::transfer_from(&env, &xlm_token, &from, &to, amount)
    });

    assert_eq!(
        result,
        Err(TokenError::InsufficientAllowance),
        "expected InsufficientAllowance when no allowance has been granted"
    );
}

/// When the from-address has approved less than the requested amount,
/// `transfer_from` must still return `TokenError::InsufficientAllowance`.
#[test]
fn test_transfer_from_partial_allowance_returns_specific_error() {
    let (env, contract_id, xlm_token) = setup();

    let from = Address::generate(&env);
    let to = Address::generate(&env);
    let amount: i128 = 500_000;

    mint(&env, &xlm_token, &from, amount);
    // Approve only half the required amount.
    approve(&env, &xlm_token, &from, &contract_id, amount / 2);

    let result = env.as_contract(&contract_id, || {
        TokenHelper::transfer_from(&env, &xlm_token, &from, &to, amount)
    });

    assert_eq!(
        result,
        Err(TokenError::InsufficientAllowance),
        "expected InsufficientAllowance when allowance is less than the transfer amount"
    );
}

// ---------------------------------------------------------------------------
// Test 2: sufficient allowance transfers successfully
// ---------------------------------------------------------------------------

/// When both balance and allowance are >= amount, `transfer_from` succeeds
/// and the tokens move from `from` to `to`.
#[test]
fn test_transfer_from_sufficient_allowance_succeeds() {
    let (env, contract_id, xlm_token) = setup();

    let from = Address::generate(&env);
    let to = Address::generate(&env);
    let amount: i128 = 500_000;

    mint(&env, &xlm_token, &from, amount);
    approve(&env, &xlm_token, &from, &contract_id, amount);

    let token = TokenClient::new(&env, &xlm_token);
    let from_before = token.balance(&from);
    let to_before = token.balance(&to);

    let result = env.as_contract(&contract_id, || {
        TokenHelper::transfer_from(&env, &xlm_token, &from, &to, amount)
    });

    assert_eq!(result, Ok(()), "transfer should succeed with sufficient allowance");
    assert_eq!(
        token.balance(&from),
        from_before - amount,
        "sender balance must decrease by the transfer amount"
    );
    assert_eq!(
        token.balance(&to),
        to_before + amount,
        "recipient balance must increase by the transfer amount"
    );
}

// ---------------------------------------------------------------------------
// Test 3: no state changes persist on failure
// ---------------------------------------------------------------------------

/// A failed transfer (insufficient allowance) must leave all balances
/// exactly as they were before the call.
#[test]
fn test_transfer_from_no_state_changes_on_allowance_failure() {
    let (env, contract_id, xlm_token) = setup();

    let from = Address::generate(&env);
    let to = Address::generate(&env);
    let amount: i128 = 500_000;

    // Fund `from` but grant no allowance.
    mint(&env, &xlm_token, &from, amount);

    let token = TokenClient::new(&env, &xlm_token);
    let from_before = token.balance(&from);
    let to_before = token.balance(&to); // 0

    let result = env.as_contract(&contract_id, || {
        TokenHelper::transfer_from(&env, &xlm_token, &from, &to, amount)
    });

    assert_eq!(result, Err(TokenError::InsufficientAllowance));

    // Balances must be unchanged — no partial state.
    assert_eq!(
        token.balance(&from),
        from_before,
        "sender balance must not change on a failed transfer"
    );
    assert_eq!(
        token.balance(&to),
        to_before,
        "recipient balance must not change on a failed transfer"
    );
}

/// A failed transfer due to insufficient balance (allowance set, funds missing)
/// also leaves all balances unchanged.
#[test]
fn test_transfer_from_no_state_changes_on_balance_failure() {
    let (env, contract_id, xlm_token) = setup();

    let from = Address::generate(&env);
    let to = Address::generate(&env);
    let amount: i128 = 500_000;

    // Approve the full amount but only mint half — balance check fires.
    mint(&env, &xlm_token, &from, amount / 2);
    approve(&env, &xlm_token, &from, &contract_id, amount);

    let token = TokenClient::new(&env, &xlm_token);
    let from_before = token.balance(&from);
    let to_before = token.balance(&to);

    let result = env.as_contract(&contract_id, || {
        TokenHelper::transfer_from(&env, &xlm_token, &from, &to, amount)
    });

    assert_eq!(result, Err(TokenError::InsufficientBalance));
    assert_eq!(token.balance(&from), from_before);
    assert_eq!(token.balance(&to), to_before);
}
