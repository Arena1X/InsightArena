/// Tests for the configurable, bounded prediction edit grace window (#2205).
///
/// The grace window closes `grace` seconds before `match_time`, so edits that
/// land at or after `match_time - grace` are rejected. The window is admin-
/// configurable and bounded to
/// `[MIN_PREDICTION_EDIT_GRACE_SECONDS, MAX_PREDICTION_EDIT_GRACE_SECONDS]`.
use creator_event_manager::CreatorEventManagerContractClient;
use soroban_sdk::testutils::Address as _;
use soroban_sdk::testutils::Ledger as _;
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{Address, Env, String, Vec};

const FEE: i128 = 1_000_000;
const LOCK_LEAD_SECONDS: u64 = 600;
const MATCH_OFFSET: u64 = 100_000;

// Must mirror the bounds declared in `storage_types.rs`.
const MIN_GRACE: u64 = 60; // MIN_PREDICTION_EDIT_GRACE_SECONDS
const MAX_GRACE: u64 = 86_400; // MAX_PREDICTION_EDIT_GRACE_SECONDS

struct Fixture {
    env: Env,
    client: CreatorEventManagerContractClient<'static>,
    admin: Address,
    predictor: Address,
    match_id: u64,
    match_time: u64,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();

    let contract_id = env.register(creator_event_manager::CreatorEventManagerContract, ());
    let client = CreatorEventManagerContractClient::new(&env, &contract_id);
    let client: CreatorEventManagerContractClient<'static> =
        unsafe { core::mem::transmute(client) };

    let admin = Address::generate(&env);
    let ai_agent = Address::generate(&env);
    let treasury = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let xlm_token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();

    client.initialize(&admin, &ai_agent, &treasury, &xlm_token, &FEE);
    client.set_prediction_lock_lead_seconds(&admin, &LOCK_LEAD_SECONDS);

    let creator = Address::generate(&env);
    StellarAssetClient::new(&env, &xlm_token).mint(&creator, &FEE);

    let now = env.ledger().timestamp();
    let (event_id, invite_code) = client.create_event(
        &creator,
        &String::from_str(&env, "Edit Grace Cup"),
        &String::from_str(&env, "Prediction edit grace window tests."),
        &10u32,
        &(now + 3_600),
        &(now + 200_000),
        &0i128,
        &Vec::new(&env),
        &0i128,
    );

    let match_time = now + MATCH_OFFSET;
    let match_id = client.create_match(
        &creator,
        &event_id,
        &String::from_str(&env, "Team A"),
        &String::from_str(&env, "Team B"),
        &match_time,
        &1u32,
    );

    let predictor = Address::generate(&env);
    client.join_event(&predictor, &invite_code);

    Fixture {
        env,
        client,
        admin,
        predictor,
        match_id,
        match_time,
    }
}

// ---------------------------------------------------------------------------
// Test: an edit within the window succeeds
// ---------------------------------------------------------------------------

#[test]
fn test_edit_within_grace_window_succeeds() {
    let f = setup();
    let grace: u64 = 3_600;
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &grace);

    let prediction_id = f.client.submit_prediction(&f.predictor, &f.match_id, &1u32, &0u32);
    let original = f.client.get_prediction(&prediction_id);

    // The deadline is now driven by the grace window, not the lock lead-time.
    let deadline = f.client.get_prediction_edit_deadline(&f.match_id);
    assert_eq!(deadline, f.match_time - grace);

    // One second before the deadline is still within the edit window.
    f.env.ledger().with_mut(|l| l.timestamp = deadline - 1);
    let applied = f.client.edit_prediction(&f.predictor, &prediction_id, &0u32, &2u32);

    assert!(applied);
    let edited = f.client.get_prediction(&prediction_id);
    assert_eq!(edited.predicted_home_score, 0);
    assert_eq!(edited.predicted_away_score, 2);
    // The original submission time is preserved across the edit.
    assert_eq!(edited.predicted_at, original.predicted_at);
}

// ---------------------------------------------------------------------------
// Test: an edit after the window is rejected
// ---------------------------------------------------------------------------

#[test]
fn test_edit_after_grace_window_rejected() {
    let f = setup();
    let grace: u64 = 3_600;
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &grace);

    let prediction_id = f.client.submit_prediction(&f.predictor, &f.match_id, &1u32, &0u32);

    let deadline = f.client.get_prediction_edit_deadline(&f.match_id);

    // One second after the deadline — inside the closed grace window.
    f.env.ledger().with_mut(|l| l.timestamp = deadline + 1);
    let applied = f.client.edit_prediction(&f.predictor, &prediction_id, &0u32, &2u32);

    assert!(!applied);
    let unchanged = f.client.get_prediction(&prediction_id);
    assert_eq!(unchanged.predicted_home_score, 1);
    assert_eq!(unchanged.predicted_away_score, 0);
}

#[test]
fn test_edit_at_exact_grace_deadline_rejected() {
    let f = setup();
    let grace: u64 = 7_200;
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &grace);

    let prediction_id = f.client.submit_prediction(&f.predictor, &f.match_id, &1u32, &0u32);

    let deadline = f.client.get_prediction_edit_deadline(&f.match_id);
    f.env.ledger().with_mut(|l| l.timestamp = deadline);

    assert!(!f.client.edit_prediction(&f.predictor, &prediction_id, &2u32, &2u32));
    assert_eq!(
        f.client.get_prediction(&prediction_id).predicted_home_score,
        1
    );
}

// ---------------------------------------------------------------------------
// Test: the window is configurable and bounded
// ---------------------------------------------------------------------------

#[test]
fn test_grace_window_is_configurable() {
    let f = setup();

    // Unset by default: the getter reports 0 and the edit deadline falls back
    // to the per-match prediction_lock_time (match_time - lock lead-time).
    assert_eq!(f.client.get_prediction_edit_grace_seconds(), 0);
    assert_eq!(
        f.client.get_prediction_edit_deadline(&f.match_id),
        f.match_time - LOCK_LEAD_SECONDS
    );

    // Configuring the window moves the deadline to match_time - grace.
    let grace: u64 = 1_800;
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &grace);
    assert_eq!(f.client.get_prediction_edit_grace_seconds(), grace);
    assert_eq!(
        f.client.get_prediction_edit_deadline(&f.match_id),
        f.match_time - grace
    );

    // Reconfiguring to a new value takes effect immediately.
    let grace2: u64 = 2 * 3_600;
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &grace2);
    assert_eq!(f.client.get_prediction_edit_grace_seconds(), grace2);
    assert_eq!(
        f.client.get_prediction_edit_deadline(&f.match_id),
        f.match_time - grace2
    );
}

#[test]
fn test_grace_window_accepts_bound_edges() {
    let f = setup();

    // The exact lower and upper bounds are both accepted.
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &MIN_GRACE);
    assert_eq!(f.client.get_prediction_edit_grace_seconds(), MIN_GRACE);

    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &MAX_GRACE);
    assert_eq!(f.client.get_prediction_edit_grace_seconds(), MAX_GRACE);
}

#[test]
#[should_panic(expected = "invalid_edit_grace_window")]
fn test_grace_window_below_lower_bound_rejected() {
    let f = setup();
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &(MIN_GRACE - 1));
}

#[test]
#[should_panic(expected = "invalid_edit_grace_window")]
fn test_grace_window_above_upper_bound_rejected() {
    let f = setup();
    f.client
        .set_prediction_edit_grace_seconds(&f.admin, &(MAX_GRACE + 1));
}

#[test]
#[should_panic(expected = "unauthorized")]
fn test_grace_window_non_admin_rejected() {
    let f = setup();
    let stranger = Address::generate(&f.env);
    f.client
        .set_prediction_edit_grace_seconds(&stranger, &3_600);
}
