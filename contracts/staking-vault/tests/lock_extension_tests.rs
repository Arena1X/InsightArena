//! Integration tests for lock-extension support (issue #2388).
//!
//! Covers the three required scenarios:
//!   1. An active lock can be extended to a later-expiring tier.
//!   2. Attempting to shorten (or keep equal) a lock is rejected.
//!   3. The share multiplier updates correctly on extension.

#![cfg(test)]

use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Vec,
};
use staking_vault::{LockTier, StakingError, StakingVault, StakingVaultClient, UnbondingConfig};

// ── Shared helpers ────────────────────────────────────────────────────────────

fn setup_token(env: &Env) -> (Address, TokenClient<'static>, StellarAssetClient<'static>) {
    let admin = Address::generate(env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let address = sac.address();
    (
        address.clone(),
        TokenClient::new(env, &address),
        StellarAssetClient::new(env, &address),
    )
}

fn tiers(env: &Env) -> Vec<LockTier> {
    let mut v = Vec::new(env);
    v.push_back(LockTier { duration: 30 * 86_400,  boost_bps: 10_000 }); // 1.0x
    v.push_back(LockTier { duration: 90 * 86_400,  boost_bps: 15_000 }); // 1.5x
    v.push_back(LockTier { duration: 365 * 86_400, boost_bps: 20_000 }); // 2.0x
    v
}

/// Spin up a vault, return (client, staker, token_client, asset_client).
/// The staker is pre-minted with 1_000_000 tokens.
fn setup(env: &Env) -> (StakingVaultClient<'static>, Address, TokenClient<'static>, StellarAssetClient<'static>) {
    let (token_addr, token_client, asset_client) = setup_token(env);
    let admin = Address::generate(env);
    let fee_source = Address::generate(env);

    let contract_id = env.register(StakingVault, ());
    let client = StakingVaultClient::new(env, &contract_id);

    client.initialize(
        &admin,
        &token_addr,
        &fee_source,
        &tiers(env),
        &UnbondingConfig { cooldown_period: 7 * 86_400, penalty_bps: 500 },
    );

    let staker = Address::generate(env);
    asset_client.mint(&staker, &1_000_000);

    (client, staker, token_client, asset_client)
}

// ── Test 1: an active lock can be extended ────────────────────────────────────

/// Staking at the 30-day tier then calling extend_lock with the 90-day tier
/// must succeed. Both unlock_at and shares must reflect the new tier.
#[test]
fn active_lock_can_be_extended() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, staker, _token, _asset) = setup(&env);

    // Stake 1_000 tokens at 30-day (1.0x) starting at t=0.
    client.stake(&staker, &1_000, &(30 * 86_400));

    let pos_before = client.get_position(&staker).unwrap();
    assert_eq!(pos_before.shares, 1_000);       // 1.0x
    assert_eq!(pos_before.unlock_at, 30 * 86_400);

    // Advance time to t=1_000 (still before unlock) and extend to 90-day tier.
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    let new_unlock_at = client.extend_lock(&staker, &(90 * 86_400));

    // new unlock_at = 1_000 + 90d, strictly greater than the old 30d.
    assert_eq!(new_unlock_at, 1_000 + 90 * 86_400);

    let pos_after = client.get_position(&staker).unwrap();
    assert_eq!(pos_after.unlock_at, new_unlock_at);
    // Shares recomputed from scratch: 1_000 × 1.5x = 1_500.
    assert_eq!(pos_after.shares, 1_500);
}

// ── Test 2: shortening is rejected ───────────────────────────────────────────

/// If the resulting unlock_at would not strictly exceed the current one,
/// extend_lock must return LockExtensionShortening.
#[test]
fn lock_shortening_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, staker, _token, _asset) = setup(&env);

    // Stake for 90 days at t=0 → unlock_at = 90d.
    client.stake(&staker, &1_000, &(90 * 86_400));

    // At t=0, "30d" gives new unlock_at = 30d < current 90d → shortening.
    let result = client.try_extend_lock(&staker, &(30 * 86_400));
    assert_eq!(result, Err(Ok(StakingError::LockExtensionShortening)));
}

// ── Test 3: the multiplier updates correctly ──────────────────────────────────

/// Extending from 30-day (1.0x) to 365-day (2.0x) must recompute shares
/// and update the pool total_shares accordingly.
#[test]
fn extend_lock_multiplier_updates_correctly() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, staker, _token, _asset) = setup(&env);

    // Stake 2_000 tokens at 30-day (1.0x) → 2_000 shares.
    client.stake(&staker, &2_000, &(30 * 86_400));
    assert_eq!(client.get_position(&staker).unwrap().shares, 2_000);
    assert_eq!(client.get_pool().total_shares, 2_000);

    // Extend to 365-day (2.0x) at t=1_000.
    env.ledger().with_mut(|l| l.timestamp = 1_000);
    client.extend_lock(&staker, &(365 * 86_400));

    let pos = client.get_position(&staker).unwrap();
    // 2_000 × 2.0x = 4_000 shares.
    assert_eq!(pos.shares, 4_000);
    // Pool total reflects the updated share count.
    assert_eq!(client.get_pool().total_shares, 4_000);
}
