#![cfg(test)]

// ---------------------------------------------------------------------------
// #2390 — Two-step admin transfer
//
// Flow: propose_admin → (optionally) cancel_admin_transfer | accept_admin
//
// Auth testing note:
//   `env.mock_all_auths()` makes every `require_auth` succeed regardless of
//   who is signing, which hides wrong-address checks.  Permission tests (3,
//   5, 6) therefore use `env.mock_auths(&[…])` with a single specific signer
//   so that a require_auth on any other address causes the call to fail.
// ---------------------------------------------------------------------------

use soroban_sdk::{
    testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, Env, Symbol, TryIntoVal, Val, Vec,
};
use staking_vault::{LockTier, StakingError, StakingVault, StakingVaultClient, UnbondingConfig};

const LOCK: u64 = 30 * 86_400;

// ── Setup ────────────────────────────────────────────────────────────────────

struct Setup {
    env: Env,
    client: StakingVaultClient<'static>,
    admin: Address,
    token: TokenClient<'static>,
    asset: StellarAssetClient<'static>,
}

fn setup() -> Setup {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(StakingVault, ());
    let client = StakingVaultClient::new(&env, &contract_id);
    let admin = Address::generate(&env);
    let fee_source = Address::generate(&env);

    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let token = TokenClient::new(&env, &sac.address());
    let asset = StellarAssetClient::new(&env, &sac.address());

    let mut tiers = Vec::new(&env);
    tiers.push_back(LockTier {
        duration: LOCK,
        boost_bps: 10_000,
    });

    client.initialize(
        &admin,
        &sac.address(),
        &fee_source,
        &tiers,
        &UnbondingConfig {
            cooldown_period: 7 * 86_400,
            penalty_bps: 500,
        },
    );

    Setup {
        env,
        client,
        admin,
        token,
        asset,
    }
}

/// Stake `amount` tokens for a fresh staker and advance the ledger past the
/// lock period so admin-only operations can be tested without interference.
fn staked(s: &Setup, amount: i128) -> Address {
    let staker = Address::generate(&s.env);
    s.asset.mint(&staker, &amount);
    s.client.stake(&staker, &amount, &LOCK);
    let now = s.env.ledger().timestamp();
    s.env.ledger().with_mut(|l| l.timestamp = now + LOCK);
    staker
}

fn has_event(s: &Setup, t0: &str, t1: &str) -> bool {
    s.env.events().all().iter().any(|event| {
        if event.0 != s.client.address || event.1.len() != 2 {
            return false;
        }
        let a: Result<Symbol, _> = event.1.get(0).unwrap().try_into_val(&s.env);
        let b: Result<Symbol, _> = event.1.get(1).unwrap().try_into_val(&s.env);
        matches!((a, b), (Ok(a), Ok(b))
            if a == Symbol::new(&s.env, t0) && b == Symbol::new(&s.env, t1))
    })
}

// ── Test 1: Transfer completes only after acceptance ─────────────────────────

#[test]
fn transfer_completes_only_after_acceptance() {
    let s = setup();
    let new_admin = Address::generate(&s.env);

    // After propose, admin is still the old one.
    s.client.propose_admin(&new_admin);
    assert_eq!(s.client.get_pending_admin(), Some(new_admin.clone()));

    // The old admin can still exercise admin privileges.
    s.client.pause(); // would fail if admin changed
    s.client.unpause();

    // After accept, admin is the new one and pending is cleared.
    s.client.accept_admin();
    assert_eq!(s.client.get_pending_admin(), None);

    // New admin can now pause (proves they have admin power).
    s.env.mock_auths(&[MockAuth {
        address: &new_admin,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "pause",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.client.pause();
    assert!(s.client.is_paused());
}

// ── Test 2: Pending transfer can be cancelled ─────────────────────────────────

#[test]
fn pending_transfer_can_be_cancelled() {
    let s = setup();
    let candidate = Address::generate(&s.env);

    s.client.propose_admin(&candidate);
    assert!(s.client.get_pending_admin().is_some());

    s.client.cancel_admin_transfer();
    assert_eq!(s.client.get_pending_admin(), None);

    // accept_admin now fails with no-pending error.
    let result = s.client.try_accept_admin();
    assert_eq!(result, Err(Ok(StakingError::NoPendingAdminTransfer)));
}

// ── Test 3: Pending admin has no power until acceptance ───────────────────────
//
// After propose, the proposed address is tried against EVERY admin-only
// function.  Each call uses mock_auths with ONLY the proposed address so a
// missing or wrong require_auth check would manifest as an unexpected success.

#[test]
fn proposed_admin_has_no_power_before_acceptance() {
    let s = setup();
    let proposed = Address::generate(&s.env);

    s.client.propose_admin(&proposed);

    // pause — only proposed signing.
    s.env.mock_auths(&[MockAuth {
        address: &proposed,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "pause",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_pause().is_err(), "proposed must not pause");

    // unpause — first actually pause it as the real admin, then try unpause as proposed.
    s.env.mock_all_auths();
    s.client.pause();

    s.env.mock_auths(&[MockAuth {
        address: &proposed,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "unpause",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_unpause().is_err(), "proposed must not unpause");
    s.env.mock_all_auths();
    s.client.unpause();

    // set_unstake_cooldown — only proposed signing.
    let cooldown_val: u64 = 86_400;
    let cooldown_scval = cooldown_val.try_into_val(&s.env).unwrap();
    s.env.mock_auths(&[MockAuth {
        address: &proposed,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "set_unstake_cooldown",
            args: soroban_sdk::vec![&s.env, cooldown_scval],
            sub_invokes: &[],
        },
    }]);
    assert!(
        s.client.try_set_unstake_cooldown(&cooldown_val).is_err(),
        "proposed must not set cooldown"
    );

    // propose_admin (re-propose as the proposed address — must fail).
    let another = Address::generate(&s.env);
    let another_scval = another.clone().try_into_val(&s.env).unwrap();
    s.env.mock_auths(&[MockAuth {
        address: &proposed,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "propose_admin",
            args: soroban_sdk::vec![&s.env, another_scval],
            sub_invokes: &[],
        },
    }]);
    assert!(
        s.client.try_propose_admin(&another).is_err(),
        "proposed must not re-propose"
    );

    // cancel_admin_transfer — only proposed signing.
    s.env.mock_auths(&[MockAuth {
        address: &proposed,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "cancel_admin_transfer",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(
        s.client.try_cancel_admin_transfer().is_err(),
        "proposed must not cancel"
    );

    // set_paused — only proposed signing.
    let paused_scval = true.try_into_val(&s.env).unwrap();
    s.env.mock_auths(&[MockAuth {
        address: &proposed,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "set_paused",
            args: soroban_sdk::vec![&s.env, paused_scval],
            sub_invokes: &[],
        },
    }]);
    assert!(
        s.client.try_set_paused(&true).is_err(),
        "proposed must not set_paused"
    );

    // Confirm the old admin still works.
    s.env.mock_all_auths();
    s.client.pause();
    assert!(s.client.is_paused());
    s.client.unpause();
}

// ── Test 4: Old admin loses power after acceptance ────────────────────────────

#[test]
fn old_admin_loses_power_after_acceptance() {
    let s = setup();
    let new_admin = Address::generate(&s.env);

    s.client.propose_admin(&new_admin);
    s.client.accept_admin();

    // Old admin can no longer pause (only the old admin's auth is provided).
    s.env.mock_auths(&[MockAuth {
        address: &s.admin,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "pause",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(
        s.client.try_pause().is_err(),
        "old admin must not retain pause power"
    );
}

// ── Test 5: Only the current admin can propose or cancel ─────────────────────

#[test]
fn only_current_admin_can_propose() {
    let s = setup();
    let attacker = Address::generate(&s.env);
    let candidate = Address::generate(&s.env);

    let candidate_scval = candidate.clone().try_into_val(&s.env).unwrap();

    s.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "propose_admin",
            args: soroban_sdk::vec![&s.env, candidate_scval],
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_propose_admin(&candidate).is_err());
    // No pending transfer was created.
    assert_eq!(s.client.get_pending_admin(), None);
}

#[test]
fn only_current_admin_can_cancel() {
    let s = setup();
    let attacker = Address::generate(&s.env);
    let candidate = Address::generate(&s.env);

    // Establish a pending transfer first.
    s.client.propose_admin(&candidate);
    assert!(s.client.get_pending_admin().is_some());

    s.env.mock_auths(&[MockAuth {
        address: &attacker,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "cancel_admin_transfer",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_cancel_admin_transfer().is_err());
    // Pending transfer still present.
    assert!(s.client.get_pending_admin().is_some());
}

// ── Test 6: Only the pending address can accept ───────────────────────────────

#[test]
fn only_pending_admin_can_accept() {
    let s = setup();
    let candidate = Address::generate(&s.env);
    let random = Address::generate(&s.env);

    s.client.propose_admin(&candidate);

    // Random address cannot accept.
    s.env.mock_auths(&[MockAuth {
        address: &random,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "accept_admin",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_accept_admin().is_err());

    // Old admin cannot accept either.
    s.env.mock_auths(&[MockAuth {
        address: &s.admin,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "accept_admin",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_accept_admin().is_err());

    // Transfer is still pending — only the candidate can complete it.
    assert!(s.client.get_pending_admin().is_some());
}

// ── Test 7: Accept or cancel with nothing pending fails ───────────────────────

#[test]
fn accept_with_no_pending_transfer_fails() {
    let s = setup();
    assert_eq!(s.client.get_pending_admin(), None);
    let result = s.client.try_accept_admin();
    assert_eq!(result, Err(Ok(StakingError::NoPendingAdminTransfer)));
}

#[test]
fn cancel_with_no_pending_transfer_fails() {
    let s = setup();
    assert_eq!(s.client.get_pending_admin(), None);
    let result = s.client.try_cancel_admin_transfer();
    assert_eq!(result, Err(Ok(StakingError::NoPendingAdminTransfer)));
}

// ── Test 8: Re-propose overwrites the pending admin ──────────────────────────

#[test]
fn repropose_overwrites_pending_admin() {
    let s = setup();
    let first = Address::generate(&s.env);
    let second = Address::generate(&s.env);

    s.client.propose_admin(&first);
    assert_eq!(s.client.get_pending_admin(), Some(first.clone()));

    // Overwrite with a new candidate.
    s.client.propose_admin(&second);
    assert_eq!(s.client.get_pending_admin(), Some(second.clone()));

    // First candidate can no longer accept (only first's auth is provided).
    s.env.mock_auths(&[MockAuth {
        address: &first,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "accept_admin",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_accept_admin().is_err());

    // Second candidate can accept.
    s.env.mock_auths(&[MockAuth {
        address: &second,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "accept_admin",
            args: Vec::<Val>::new(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.client.accept_admin();
    assert_eq!(s.client.get_pending_admin(), None);
}

// ── Test 9: Proposing the current admin is rejected ───────────────────────────

#[test]
fn proposing_current_admin_as_new_admin_is_rejected() {
    let s = setup();
    let result = s.client.try_propose_admin(&s.admin);
    assert_eq!(result, Err(Ok(StakingError::AdminTransferToSelf)));
    assert_eq!(s.client.get_pending_admin(), None);
}

// ── Test 10: Events are emitted for propose, accept, and cancel ──────────────

#[test]
fn events_are_emitted_for_full_transfer_flow() {
    let s = setup();
    let candidate = Address::generate(&s.env);

    s.client.propose_admin(&candidate);
    assert!(has_event(&s, "admin", "transfer_proposed"));

    s.client.accept_admin();
    assert!(has_event(&s, "admin", "transfer_accepted"));
}

#[test]
fn events_are_emitted_for_cancel_flow() {
    let s = setup();
    let candidate = Address::generate(&s.env);

    s.client.propose_admin(&candidate);
    s.client.cancel_admin_transfer();
    assert!(has_event(&s, "admin", "transfer_cancelled"));
}

// ── Test 11: Full end-to-end — staker sees continuity ────────────────────────
//
// A staker deposits, the admin rotates, and the new admin exercises its powers
// while the old one cannot.

#[test]
fn admin_rotation_does_not_disrupt_stakers() {
    let s = setup();
    let new_admin = Address::generate(&s.env);

    // A staker deposits.
    let staker = staked(&s, 1_000);
    assert_eq!(s.client.get_position(&staker).unwrap().amount, 1_000);

    // Admin rotates.
    s.client.propose_admin(&new_admin);
    s.client.accept_admin();

    // Staker's position is unchanged.
    assert_eq!(s.client.get_position(&staker).unwrap().amount, 1_000);

    // New admin can set a cooldown.
    s.env.mock_auths(&[MockAuth {
        address: &new_admin,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "set_unstake_cooldown",
            args: soroban_sdk::vec![&s.env, (86_400_u64).try_into_val(&s.env).unwrap()],
            sub_invokes: &[],
        },
    }]);
    s.client.set_unstake_cooldown(&86_400);
    assert_eq!(s.client.get_unstake_cooldown(), 86_400);

    // Old admin cannot set cooldown any more.
    s.env.mock_auths(&[MockAuth {
        address: &s.admin,
        invoke: &MockAuthInvoke {
            contract: &s.client.address,
            fn_name: "set_unstake_cooldown",
            args: soroban_sdk::vec![&s.env, (0_u64).try_into_val(&s.env).unwrap()],
            sub_invokes: &[],
        },
    }]);
    assert!(s.client.try_set_unstake_cooldown(&0).is_err());
}

// ── Test 12: get_pending_admin reflects the lifecycle correctly ───────────────

#[test]
fn get_pending_admin_reflects_lifecycle() {
    let s = setup();
    let candidate = Address::generate(&s.env);

    // Before any proposal: None.
    assert_eq!(s.client.get_pending_admin(), None);

    // After propose: Some(candidate).
    s.client.propose_admin(&candidate);
    assert_eq!(s.client.get_pending_admin(), Some(candidate.clone()));

    // After accept: None.
    s.client.accept_admin();
    assert_eq!(s.client.get_pending_admin(), None);
}
