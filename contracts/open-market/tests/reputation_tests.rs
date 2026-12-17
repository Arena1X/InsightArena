#![cfg(test)]

use insightarena_contract::config::{self, ReputationDecayMode};
use insightarena_contract::market::CreateMarketParams;
use insightarena_contract::reputation::*;
use insightarena_contract::storage_types::CreatorStats;
use insightarena_contract::{InsightArenaContract, InsightArenaContractClient, InsightArenaError};
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::token::{Client as TokenClient, StellarAssetClient};
use soroban_sdk::{symbol_short, vec, Address, Env, String, Symbol, TryFromVal, BytesN};

fn register_token(env: &Env) -> Address {
    let token_admin = Address::generate(env);
    env.register_stellar_asset_contract_v2(token_admin)
        .address()
}

fn deploy(env: &Env) -> (InsightArenaContractClient<'_>, Address, Address, Address) {
    let id = env.register(InsightArenaContract, ());
    let client = InsightArenaContractClient::new(env, &id);
    let admin = Address::generate(env);
    let oracle = Address::generate(env);
    let xlm_token = register_token(env);
    env.mock_all_auths();
    client.initialize(&admin, &oracle, &200_u32, &xlm_token);
    (client, admin, oracle, xlm_token)
}

fn default_params(env: &Env) -> CreateMarketParams {
    let now = env.ledger().timestamp();
    CreateMarketParams {
        title: String::from_str(env, "Test market"),
        description: String::from_str(env, "desc"),
        category: Symbol::new(env, "Sports"),
        outcomes: vec![env, symbol_short!("yes"), symbol_short!("no")],
        end_time: now + 1000,
        resolution_time: now + 2000,
        dispute_window: 86_400,
        creator_fee_bps: 100,
        min_stake: 10_000_000,
        max_stake: 100_000_000,
        is_public: true,
        metadata_hash: BytesN::from_array(env, &[0u8; 32]),
    }
}

// ── Pure formula tests ────────────────────────────────────────────────────

#[test]
fn reputation_zero_for_new_creator() {
    let stats = CreatorStats {
        markets_created: 0,
        markets_resolved: 0,
        average_participant_count: 0,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 0);
}

#[test]
fn test_reputation_zero_markets_returns_zero() {
    let stats = CreatorStats {
        markets_created: 0,
        markets_resolved: 0,
        average_participant_count: 0,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 0);
}

#[test]
fn test_reputation_perfect_resolution_rate_scores_600() {
    // 10/10 resolved, no participants, no disputes -> 600
    let stats = CreatorStats {
        markets_created: 10,
        markets_resolved: 10,
        average_participant_count: 0,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 600);
}

#[test]
fn test_reputation_dispute_penalty_reduces_score() {
    let without_dispute = CreatorStats {
        markets_created: 10,
        markets_resolved: 10,
        average_participant_count: 20,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };

    let with_dispute = CreatorStats {
        dispute_count: 2,
        ..without_dispute.clone()
    };

    let base = calculate_creator_reputation(&without_dispute);
    let penalized = calculate_creator_reputation(&with_dispute);
    assert!(penalized < base);
}

#[test]
fn test_reputation_capped_at_1000() {
    // Deliberately oversized resolved/created ratio to verify explicit clamp.
    let stats = CreatorStats {
        markets_created: 1,
        markets_resolved: 100,
        average_participant_count: 200,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 1000);
}

#[test]
fn test_reputation_participation_bonus_adds_up_to_200() {
    let medium_participation = CreatorStats {
        markets_created: 10,
        markets_resolved: 10,
        average_participant_count: 50,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    let high_participation = CreatorStats {
        average_participant_count: 300,
        ..medium_participation.clone()
    };

    let medium_score = calculate_creator_reputation(&medium_participation);
    let high_score = calculate_creator_reputation(&high_participation);
    assert_eq!(medium_score, 700);
    assert_eq!(high_score, 800);
}

#[test]
fn reputation_perfect_score_no_disputes() {
    // 10/10 resolved, 100 avg participants → 600 + 200 - 0 = 800
    let stats = CreatorStats {
        markets_created: 10,
        markets_resolved: 10,
        average_participant_count: 100,
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 800);
}

#[test]
fn reputation_clamped_to_1000() {
    let stats = CreatorStats {
        markets_created: 1,
        markets_resolved: 1,
        average_participant_count: 300, // bonus capped at 200
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    // 600 + 200 = 800
    assert_eq!(calculate_creator_reputation(&stats), 800);
}

#[test]
fn reputation_dispute_penalty_capped_at_200() {
    // 10 * 50 = 500, capped at 200 → 600 + 0 - 200 = 400
    let stats = CreatorStats {
        markets_created: 10,
        markets_resolved: 10,
        average_participant_count: 0,
        dispute_count: 10,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 400);
}

#[test]
fn reputation_never_underflows() {
    // 0 resolved, max disputes → saturating_sub → 0
    let stats = CreatorStats {
        markets_created: 10,
        markets_resolved: 0,
        average_participant_count: 0,
        dispute_count: 100,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 0);
}

#[test]
fn reputation_partial_resolution() {
    // 5/10 * 600 = 300, 10 * 2 = 20, 1 * 50 = 50 → 270
    let stats = CreatorStats {
        markets_created: 10,
        markets_resolved: 5,
        average_participant_count: 10,
        dispute_count: 1,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 270);
}

#[test]
fn reputation_participation_bonus_capped_at_200() {
    let stats = CreatorStats {
        markets_created: 1,
        markets_resolved: 1,
        average_participant_count: 200, // 200 * 2 = 400, capped at 200
        dispute_count: 0,
        reputation_score: 0,
        last_updated: 0,
    };
    assert_eq!(calculate_creator_reputation(&stats), 800);
}

// ── Integration tests ─────────────────────────────────────────────────────

#[test]
fn get_creator_stats_returns_default_for_unknown_creator() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, _, _) = deploy(&env);
    let unknown = Address::generate(&env);

    let stats = client.get_creator_stats(&unknown);
    assert_eq!(stats.markets_created, 0);
    assert_eq!(stats.markets_resolved, 0);
    assert_eq!(stats.reputation_score, 0);
}

#[test]
fn stats_updated_on_market_creation() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.create_market(&creator, &default_params(&env));

    let stats = client.get_creator_stats(&creator);
    assert_eq!(stats.markets_created, 1);
    assert_eq!(stats.markets_resolved, 0);
}

#[test]
fn stats_updated_on_market_resolution() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));

    let stats = client.get_creator_stats(&creator);
    assert_eq!(stats.markets_created, 1);
    assert_eq!(stats.markets_resolved, 1);
}

#[test]
fn stats_accumulate_across_multiple_markets() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let id1 = client.create_market(&creator, &default_params(&env));
    let id2 = client.create_market(&creator, &default_params(&env));

    let stats = client.get_creator_stats(&creator);
    assert_eq!(stats.markets_created, 2);

    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id1, &symbol_short!("yes"));
    client.resolve_market(&oracle, &id2, &symbol_short!("no"));

    let stats = client.get_creator_stats(&creator);
    assert_eq!(stats.markets_resolved, 2);
}

#[test]
fn reputation_score_stored_in_stats() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));

    let stats = client.get_creator_stats(&creator);
    // 1/1 resolved = 600, 0 participants, 0 disputes → 600
    assert_eq!(stats.reputation_score, 600);
}

#[test]
fn reputation_score_always_in_range() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    for _ in 0..3 {
        let id = client.create_market(&creator, &default_params(&env));
        env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
        client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    }

    let stats = client.get_creator_stats(&creator);
    assert!(stats.reputation_score <= 1000);
}

#[test]
fn test_reputation_decay_over_time() {
    // Test that reputation scores decay appropriately over time.
    // Ensures inactive users don't maintain high scores indefinitely.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    // Create and resolve market to get positive reputation.
    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    let stats = client.get_creator_stats(&creator);
    assert_eq!(stats.reputation_score, 600);

    // Fast forward one half-life (30 days, matching the default
    // reputation_half_life_seconds) — exponential decay should exactly halve.
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 86400 * 30);
    let stats_after_one_half_life = client.get_creator_stats(&creator);
    assert_eq!(stats_after_one_half_life.reputation_score, 300);

    // Fast forward a second half-life on top (60 days total) — should halve again.
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 86400 * 30);
    let stats_after_two_half_lives = client.get_creator_stats(&creator);
    assert_eq!(stats_after_two_half_lives.reputation_score, 150);
}

// ── Decay application (Issue #1681) ─────────────────────────────────────────

#[test]
fn apply_reputation_decay_no_op_when_zero_score_or_elapsed() {
    assert_eq!(apply_reputation_decay(0, 1_000, 100, ReputationDecayMode::Linear), 0);
    assert_eq!(apply_reputation_decay(500, 0, 100, ReputationDecayMode::Linear), 500);
    assert_eq!(
        apply_reputation_decay(500, 0, 100, ReputationDecayMode::Exponential),
        500
    );
    assert_eq!(apply_reputation_decay(500, 1_000, 0, ReputationDecayMode::Linear), 500);
}

#[test]
fn apply_reputation_decay_linear_scales_with_elapsed_time() {
    let half = 1_000_u32;
    assert_eq!(
        apply_reputation_decay(1_000, 0, half, ReputationDecayMode::Linear),
        1_000
    );
    assert_eq!(
        apply_reputation_decay(1_000, 500, half, ReputationDecayMode::Linear),
        750
    );
    assert_eq!(
        apply_reputation_decay(1_000, 1_000, half, ReputationDecayMode::Linear),
        500
    );
    assert_eq!(
        apply_reputation_decay(1_000, 1_500, half, ReputationDecayMode::Linear),
        250
    );
    assert_eq!(
        apply_reputation_decay(1_000, 2_000, half, ReputationDecayMode::Linear),
        0
    );
    assert_eq!(
        apply_reputation_decay(1_000, 3_000, half, ReputationDecayMode::Linear),
        0
    );
}

#[test]
fn apply_reputation_decay_exponential_halves_each_half_life() {
    let half = 1_000_u32;
    assert_eq!(
        apply_reputation_decay(800, 1_000, half, ReputationDecayMode::Exponential),
        400
    );
    assert_eq!(
        apply_reputation_decay(800, 2_000, half, ReputationDecayMode::Exponential),
        200
    );
}

#[test]
fn apply_reputation_decay_never_exceeds_input_score() {
    let linear = apply_reputation_decay(600, 500, 1_000, ReputationDecayMode::Linear);
    assert!(linear <= 600);
    let exponential = apply_reputation_decay(600, 500, 1_000, ReputationDecayMode::Exponential);
    assert!(exponential <= 600);
}

#[test]
fn test_reputation_linear_decay_on_read() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    env.as_contract(&client.address, || {
        config::set_reputation_decay_config(
            &env,
            admin.clone(),
            86_400_u32 * 30,
            ReputationDecayMode::Linear,
        )
    })
    .unwrap();

    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    assert_eq!(client.get_reputation_score(&creator), 600);

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 86_400 * 30);
    assert_eq!(client.get_reputation_score(&creator), 300);

    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 86_400 * 30);
    assert_eq!(client.get_reputation_score(&creator), 0);
}

#[test]
fn test_stale_high_score_decays_below_creation_gate() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    assert_eq!(client.get_reputation_score(&creator), 600);

    client.set_min_creator_reputation(&admin, &400_u32);
    assert!(client.get_reputation_score(&creator) >= 400_u32);

    // Two half-lives of inactivity (default exponential) should drop 600 -> 150.
    // Do not create another market here — that would reset last_updated and
    // change the raw formula score (1 resolved / 2 created = 300).
    env.ledger()
        .set_timestamp(env.ledger().timestamp() + 86_400 * 60);
    assert_eq!(client.get_reputation_score(&creator), 150);
    assert!(client.try_create_market(&creator, &default_params(&env)).is_err());
}

#[test]
fn test_reputation_with_high_dispute_count() {
    // Test reputation calculation with many disputes to verify penalty cap
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    // Create and resolve multiple markets
    for _ in 0..10 {
        let id = client.create_market(&creator, &default_params(&env));
        env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
        client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    }

    // Manually verify the reputation calculation with high dispute scenario
    // In a real scenario, disputes would be triggered through the dispute mechanism
    let stats = client.get_creator_stats(&creator);

    // With 10 markets created and resolved, no disputes yet
    // Expected: 10/10 * 600 = 600, 0 participation bonus, 0 disputes = 600
    assert_eq!(stats.markets_created, 10);
    assert_eq!(stats.markets_resolved, 10);
    assert_eq!(stats.reputation_score, 600);

    // Test the formula directly with high dispute count
    let high_dispute_stats = CreatorStats {
        markets_created: 10,
        markets_resolved: 10,
        average_participant_count: 50,
        dispute_count: 20, // Very high dispute count
        reputation_score: 0,
        last_updated: 0,
    };

    let reputation = calculate_creator_reputation(&high_dispute_stats);
    // 600 + 100 (50*2 capped at 200) - 200 (20*50 capped at 200) = 500
    assert_eq!(reputation, 500);
}

#[test]
fn test_reset_creator_stats_clears_all_fields() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));

    let stats_before = client.get_creator_stats(&creator);
    assert_eq!(stats_before.markets_resolved, 1);
    assert_eq!(stats_before.markets_created, 1);

    client.reset_creator_stats(&admin, &creator);

    let stats_after = client.get_creator_stats(&creator);
    assert_eq!(stats_after.markets_created, 0);
    assert_eq!(stats_after.markets_resolved, 0);
    assert_eq!(stats_after.average_participant_count, 0);
    assert_eq!(stats_after.dispute_count, 0);
    assert_eq!(stats_after.reputation_score, 0);
}

#[test]
fn test_reset_creator_stats_unauthorized_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);
    let unauthorized = Address::generate(&env);

    let result = client.try_reset_creator_stats(&unauthorized, &creator);
    assert!(result.is_err());
}

#[test]
fn test_reset_creator_stats_reputation_becomes_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));

    let stats_before = client.get_creator_stats(&creator);
    assert!(stats_before.reputation_score > 0);

    client.reset_creator_stats(&admin, &creator);

    let stats_after = client.get_creator_stats(&creator);
    assert_eq!(stats_after.reputation_score, 0);
}

#[test]
fn test_get_top_creators_empty_before_any_markets() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, _, _) = deploy(&env);

    let top_creators = client.get_top_creators(&10);
    assert_eq!(top_creators.len(), 0);
}

#[test]
fn test_get_top_creators_returns_sorted_by_reputation() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, _) = deploy(&env);

    let creator1 = Address::generate(&env);
    let creator2 = Address::generate(&env);
    let creator3 = Address::generate(&env);

    // Creator 1: 1/1 resolved -> 600
    let id1 = client.create_market(&creator1, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id1, &symbol_short!("yes"));

    // Creator 2: 2/2 resolved -> 600 (same as creator 1 for now, but we'll add participants)
    // Actually, let's just make them different.
    // Creator 2: 2/2 resolved, 50 avg participants -> 600 + 100 = 700
    let id2 = client.create_market(&creator2, &default_params(&env));
    let id3 = client.create_market(&creator2, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id2, &symbol_short!("yes"));
    client.resolve_market(&oracle, &id3, &symbol_short!("no"));
    // Manual stats update for simplicity in testing if needed,
    // but resolving with participants would be better.
    // Wait, on_market_resolved takes participant_count.
    // In our resolve_market call, it uses market.participant_count which is 0 by default.

    // Let's just use different resolution ratios.
    // Creator 1: 1/1 = 600
    // Creator 3: 1/2 = (1/2)*600 = 300
    let id4 = client.create_market(&creator3, &default_params(&env));
    let _id5 = client.create_market(&creator3, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &id4, &symbol_short!("yes"));

    let top = client.get_top_creators(&10);
    assert_eq!(top.len(), 3);
    assert_eq!(top.get(0).unwrap().address, creator1); // 600
    assert_eq!(top.get(1).unwrap().address, creator2); // 600 (depends on order if same)
    assert_eq!(top.get(2).unwrap().address, creator3); // 300

    assert_eq!(top.get(0).unwrap().stats.reputation_score, 600);
    assert_eq!(top.get(2).unwrap().stats.reputation_score, 300);
}

#[test]
fn test_get_top_creators_respects_limit() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, _, _) = deploy(&env);

    for _ in 0..5 {
        let creator = Address::generate(&env);
        client.create_market(&creator, &default_params(&env));
    }

    let top = client.get_top_creators(&3);
    assert_eq!(top.len(), 3);

    let top_more = client.get_top_creators(&10);
    assert_eq!(top_more.len(), 5);
}

// ── Dispute-related reputation tests ──────────────────────────────────────────

#[test]
fn test_dispute_count_increments_on_raise() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, xlm_token) = deploy(&env);
    let creator = Address::generate(&env);
    let disputer = Address::generate(&env);

    // Create and resolve a market
    let market_id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &market_id, &symbol_short!("yes"));

    // Check initial stats
    let stats_before = client.get_creator_stats(&creator);
    assert_eq!(stats_before.dispute_count, 0);
    let initial_reputation = stats_before.reputation_score;

    // Fund the disputer and approve spending
    let bond = 1_000_000_i128;
    StellarAssetClient::new(&env, &xlm_token).mint(&disputer, &bond);
    TokenClient::new(&env, &xlm_token).approve(&disputer, &client.address, &bond, &9999);

    // Raise a dispute
    client.raise_dispute(&disputer, &market_id, &bond);

    // Check that dispute count incremented
    let stats_after = client.get_creator_stats(&creator);
    assert_eq!(stats_after.dispute_count, 1);
    assert!(stats_after.reputation_score < initial_reputation);
}

#[test]
fn test_reputation_decreases_with_disputes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, xlm_token) = deploy(&env);
    let creator = Address::generate(&env);
    let disputer = Address::generate(&env);

    // Create and resolve multiple markets to build reputation
    for _ in 0..3 {
        let market_id = client.create_market(&creator, &default_params(&env));
        env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
        client.resolve_market(&oracle, &market_id, &symbol_short!("yes"));
    }

    let stats_no_disputes = client.get_creator_stats(&creator);
    let reputation_no_disputes = stats_no_disputes.reputation_score;

    // Raise disputes on the first two markets
    let market_id_1 = client.create_market(&creator, &default_params(&env));
    let market_id_2 = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &market_id_1, &symbol_short!("yes"));
    client.resolve_market(&oracle, &market_id_2, &symbol_short!("no"));

    // Fund disputer for first dispute
    let bond1 = 1_000_000_i128;
    StellarAssetClient::new(&env, &xlm_token).mint(&disputer, &bond1);
    TokenClient::new(&env, &xlm_token).approve(&disputer, &client.address, &bond1, &9999);
    client.raise_dispute(&disputer, &market_id_1, &bond1);
    let stats_one_dispute = client.get_creator_stats(&creator);

    // Fund disputer for second dispute
    let bond2 = 1_000_000_i128;
    StellarAssetClient::new(&env, &xlm_token).mint(&disputer, &bond2);
    TokenClient::new(&env, &xlm_token).approve(&disputer, &client.address, &bond2, &9999);
    client.raise_dispute(&disputer, &market_id_2, &bond2);
    let stats_two_disputes = client.get_creator_stats(&creator);

    // Verify reputation decreases with each dispute
    assert!(stats_one_dispute.reputation_score < reputation_no_disputes);
    assert!(stats_two_disputes.reputation_score < stats_one_dispute.reputation_score);
    assert_eq!(stats_two_disputes.dispute_count, 2);
}

#[test]
fn test_reputation_capped_at_zero_with_many_disputes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _, oracle, xlm_token) = deploy(&env);
    let creator = Address::generate(&env);
    let disputer = Address::generate(&env);

    // Create a single market to have minimal reputation
    let market_id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &market_id, &symbol_short!("yes"));

    let initial_stats = client.get_creator_stats(&creator);
    // Should be 600 (1/1 resolved * 600)
    assert_eq!(initial_stats.reputation_score, 600);

    // Create many markets and raise disputes to exceed penalty cap
    for i in 0..15 {
        let market_id = client.create_market(&creator, &default_params(&env));
        env.ledger()
            .set_timestamp(env.ledger().timestamp() + 2000 + i * 100);
        client.resolve_market(&oracle, &market_id, &symbol_short!("yes"));

        // Fund disputer for each dispute
        let bond = 1_000_000_i128;
        StellarAssetClient::new(&env, &xlm_token).mint(&disputer, &bond);
        TokenClient::new(&env, &xlm_token).approve(&disputer, &client.address, &bond, &9999);
        client.raise_dispute(&disputer, &market_id, &bond);
    }

    let final_stats = client.get_creator_stats(&creator);

    // With 15 disputes: penalty = min(15 * 50, 200) = 200
    // With 16 markets (1 initial + 15): resolution_ratio = 16/16 * 600 = 600
    // Final score = 600 + 0 - 200 = 400
    assert_eq!(final_stats.reputation_score, 400);
    assert_eq!(final_stats.dispute_count, 15);

    // Test the formula directly with extreme dispute count
    let extreme_stats = CreatorStats {
        markets_created: 1,
        markets_resolved: 0, // No resolved markets
        average_participant_count: 0,
        dispute_count: 100, // Extreme dispute count
        reputation_score: 0,
        last_updated: 0,
    };

    let extreme_reputation = calculate_creator_reputation(&extreme_stats);
    assert_eq!(extreme_reputation, 0); // Should be capped at 0, not underflow
}

// ── Reputation gate on market creation (#1339) ────────────────────────────

#[test]
fn gate_disabled_by_default_new_creator_can_create() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    // Default min_creator_reputation is 0, so a brand-new creator (score 0)
    // must still be able to create a market.
    let result = client.try_create_market(&creator, &default_params(&env));
    assert!(result.is_ok());
}

#[test]
fn create_market_rejects_below_threshold_creator() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.set_min_creator_reputation(&admin, &1_u32);

    // New creator has score 0, threshold is 1 — must be rejected.
    let result = client.try_create_market(&creator, &default_params(&env));
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::InsufficientReputation))
    ));
}

#[test]
fn create_market_succeeds_at_exact_threshold() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    // Build up a reputation score of 600 (1/1 resolved, no participants, no disputes).
    let market_id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &market_id, &symbol_short!("yes"));
    assert_eq!(client.get_reputation_score(&creator), 600);

    // Threshold set to exactly the creator's current score — "at or above"
    // must pass.
    client.set_min_creator_reputation(&admin, &600_u32);

    let mut params = default_params(&env);
    params.end_time += 10_000;
    params.resolution_time += 10_000;
    let result = client.try_create_market(&creator, &params);
    assert!(result.is_ok());
}

#[test]
fn create_market_rejects_just_below_threshold() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, _) = deploy(&env);
    let creator = Address::generate(&env);

    let market_id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(env.ledger().timestamp() + 2000);
    client.resolve_market(&oracle, &market_id, &symbol_short!("yes"));
    assert_eq!(client.get_reputation_score(&creator), 600);

    // Threshold one point above the creator's current score must reject.
    client.set_min_creator_reputation(&admin, &601_u32);

    let mut params = default_params(&env);
    params.end_time += 10_000;
    params.resolution_time += 10_000;
    let result = client.try_create_market(&creator, &params);
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::InsufficientReputation))
    ));
}

#[test]
fn allowlisted_creator_bypasses_threshold() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.set_min_creator_reputation(&admin, &1_000_u32);
    client.add_trusted_creator(&admin, &creator);
    assert!(client.is_trusted_creator(&creator));

    // Score is 0, threshold is 1000, but the allowlist exempts this creator.
    let result = client.try_create_market(&creator, &default_params(&env));
    assert!(result.is_ok());
}

#[test]
fn removing_trusted_creator_re_applies_the_gate() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.set_min_creator_reputation(&admin, &1_000_u32);
    client.add_trusted_creator(&admin, &creator);
    client.remove_trusted_creator(&admin, &creator);
    assert!(!client.is_trusted_creator(&creator));

    let result = client.try_create_market(&creator, &default_params(&env));
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::InsufficientReputation))
    ));
}

#[test]
fn set_min_creator_reputation_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, _, _) = deploy(&env);
    let not_admin = Address::generate(&env);

    let result = client.try_set_min_creator_reputation(&not_admin, &500_u32);
    assert!(matches!(result, Err(Ok(InsightArenaError::Unauthorized))));
}

#[test]
fn add_trusted_creator_rejects_non_admin() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, _, _) = deploy(&env);
    let not_admin = Address::generate(&env);
    let creator = Address::generate(&env);

    let result = client.try_add_trusted_creator(&not_admin, &creator);
    assert!(matches!(result, Err(Ok(InsightArenaError::Unauthorized))));
}

#[test]
fn set_min_creator_reputation_rejects_out_of_range_threshold() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);

    let result = client.try_set_min_creator_reputation(&admin, &1_001_u32);
    assert!(matches!(result, Err(Ok(InsightArenaError::InvalidInput))));
}

#[test]
fn denial_emits_event_with_attempted_creator() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.set_min_creator_reputation(&admin, &1_u32);

    let _ = client.try_create_market(&creator, &default_params(&env));

    let events = env.events().all();
    let denial_event = events.iter().find(|(contract_id, topics, _)| {
        if *contract_id != client.address || topics.len() != 2 {
            return false;
        }
        let topic0 = Symbol::try_from_val(&env, &topics.get_unchecked(0)).unwrap();
        let topic1 = Symbol::try_from_val(&env, &topics.get_unchecked(1)).unwrap();
        topic0 == symbol_short!("mkt") && topic1 == symbol_short!("rep_den")
    });

    assert!(
        denial_event.is_some(),
        "expected a MarketCreationDenied event to be published"
    );

    let (_, _, data) = denial_event.unwrap();
    let denied_creator = Address::try_from_val(&env, &data).unwrap();
    assert_eq!(denied_creator, creator);
}

// ── Emergency pause coverage ──────────────────────────────────────────────────

#[test]
fn add_trusted_creator_fails_when_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.set_paused(&true, &1u32);

    let result = client.try_add_trusted_creator(&admin, &creator);
    assert!(matches!(result, Err(Ok(InsightArenaError::Paused))));
}

#[test]
fn remove_trusted_creator_fails_when_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);
    client.add_trusted_creator(&admin, &creator);

    client.set_paused(&true, &1u32);

    let result = client.try_remove_trusted_creator(&admin, &creator);
    assert!(matches!(result, Err(Ok(InsightArenaError::Paused))));
}

#[test]
fn reset_creator_stats_fails_when_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);
    let creator = Address::generate(&env);

    client.set_paused(&true, &1u32);

    let result = client.try_reset_creator_stats(&admin, &creator);
    assert!(matches!(result, Err(Ok(InsightArenaError::Paused))));
}

// ── Season-inactivity decay (Issue #1513) ────────────────────────────────────

#[test]
fn apply_season_inactivity_decay_no_decay_within_grace() {
    // Exactly at the grace boundary: no decay yet.
    assert_eq!(apply_season_inactivity_decay(800, 1, 1, 1000), 800);
    // Fewer inactive seasons than the grace period: no decay.
    assert_eq!(apply_season_inactivity_decay(800, 0, 1, 1000), 800);
}

#[test]
fn apply_season_inactivity_decay_compounds_per_season() {
    // 1 season beyond a grace of 0, 10% (1000 bps) per season: 800 * 0.9 = 720.
    assert_eq!(apply_season_inactivity_decay(800, 1, 0, 1000), 720);
    // 2 seasons beyond grace: 800 * 0.9 * 0.9 = 648.
    assert_eq!(apply_season_inactivity_decay(800, 2, 0, 1000), 648);
    // 3 seasons beyond grace: 648 * 0.9 = 583 (integer truncation each step).
    assert_eq!(apply_season_inactivity_decay(800, 3, 0, 1000), 583);
}

#[test]
fn apply_season_inactivity_decay_zero_bps_disables_decay() {
    assert_eq!(apply_season_inactivity_decay(800, 10, 0, 0), 800);
}

#[test]
fn apply_season_inactivity_decay_never_exceeds_input_score() {
    let decayed = apply_season_inactivity_decay(500, 5, 0, 1000);
    assert!(decayed <= 500);
}

#[test]
fn apply_season_inactivity_decay_floors_at_zero_never_negative() {
    // Many inactive seasons should drive the score to 0, never below.
    let decayed = apply_season_inactivity_decay(1000, 50, 0, 5000);
    assert_eq!(decayed, 0);
}

#[test]
fn apply_season_inactivity_decay_100_percent_zeroes_after_grace() {
    assert_eq!(apply_season_inactivity_decay(800, 1, 0, 10_000), 0);
}

fn fund(env: &Env, token: &Address, recipient: &Address, amount: i128) {
    StellarAssetClient::new(env, token).mint(recipient, &amount);
}

#[test]
fn test_reputation_decays_over_n_inactive_seasons() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, xlm_token) = deploy(&env);
    let creator = Address::generate(&env);
    fund(&env, &xlm_token, &admin, 1_000_000_000);

    // Disable time-based decay so only season-inactivity decay is observed.
    env.as_contract(&client.address, || {
        config::set_reputation_decay_config(&env, admin.clone(), u32::MAX, ReputationDecayMode::Linear)
    })
    .unwrap();
    env.as_contract(&client.address, || {
        config::set_season_decay_config(&env, admin.clone(), 0, 1000)
    })
    .unwrap();

    // Season 1 is active; creator resolves a market, becoming active in it.
    client.create_season(&admin, &0, &3000, &10_000_000);
    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    let baseline = client.get_reputation_score(&creator);
    assert_eq!(baseline, 600);

    // Advance through seasons 2 and 3 without the creator doing anything —
    // two fully-elapsed inactive seasons relative to season 3.
    env.ledger().set_timestamp(3000);
    client.create_season(&admin, &3000, &4000, &10_000_000);
    env.ledger().set_timestamp(4000);
    client.create_season(&admin, &4000, &5000, &10_000_000);

    // The near-infinite half-life still applies a negligible sliver of
    // time-based decay over the 2000s elapsed since the market resolved;
    // season-inactivity decay (2 seasons beyond a grace of 0, 10% each) then
    // compounds on top of that, exactly as `reputation::decayed_score` does.
    let time_decayed = apply_reputation_decay(600, 2000, u32::MAX, ReputationDecayMode::Linear);
    let expected = apply_season_inactivity_decay(time_decayed, 2, 0, 1000);
    assert_eq!(client.get_reputation_score(&creator), expected);
    // Season-inactivity decay is still the dominant effect: materially below
    // the undecayed baseline of 600.
    assert!(expected < 550);
}

#[test]
fn test_reputation_season_decay_active_users_unaffected() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, xlm_token) = deploy(&env);
    let creator = Address::generate(&env);
    fund(&env, &xlm_token, &admin, 1_000_000_000);

    env.as_contract(&client.address, || {
        config::set_reputation_decay_config(&env, admin.clone(), u32::MAX, ReputationDecayMode::Linear)
    })
    .unwrap();
    env.as_contract(&client.address, || {
        config::set_season_decay_config(&env, admin.clone(), 0, 1000)
    })
    .unwrap();

    client.create_season(&admin, &0, &3000, &10_000_000);
    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    assert_eq!(client.get_reputation_score(&creator), 600);

    // Creator stays active in every season, including the currently active
    // one, by resolving another market in each successive season.
    env.ledger().set_timestamp(3000);
    client.create_season(&admin, &3000, &6000, &10_000_000);
    let id2 = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(5000);
    client.resolve_market(&oracle, &id2, &symbol_short!("yes"));

    // No season-inactivity decay: the creator was active in the currently
    // active season (season 2), so `inactive_seasons` is 0 — never exceeding
    // the grace period. Only the negligible time-based sliver applies
    // (elapsed=0, since this read happens at the same timestamp as the
    // resolve that reset `last_updated`).
    assert_eq!(client.get_reputation_score(&creator), 600);
}

#[test]
fn test_reputation_season_decay_never_below_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle, xlm_token) = deploy(&env);
    let creator = Address::generate(&env);
    fund(&env, &xlm_token, &admin, 1_000_000_000);

    env.as_contract(&client.address, || {
        config::set_reputation_decay_config(&env, admin.clone(), u32::MAX, ReputationDecayMode::Linear)
    })
    .unwrap();
    env.as_contract(&client.address, || {
        config::set_season_decay_config(&env, admin.clone(), 0, 10_000)
    })
    .unwrap();

    client.create_season(&admin, &0, &3000, &10_000_000);
    let id = client.create_market(&creator, &default_params(&env));
    env.ledger().set_timestamp(2000);
    client.resolve_market(&oracle, &id, &symbol_short!("yes"));
    assert!(client.get_reputation_score(&creator) > 0);

    env.ledger().set_timestamp(3000);
    client.create_season(&admin, &3000, &4000, &10_000_000);

    // 100% decay per inactive season zeroes the score immediately, and it
    // must never underflow below 0 (u32 floor).
    assert_eq!(client.get_reputation_score(&creator), 0);
}

#[test]
fn set_season_decay_config_rejects_bps_above_10000() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _, _) = deploy(&env);

    let result = env.as_contract(&client.address, || {
        config::set_season_decay_config(&env, admin, 0, 10_001)
    });
    assert!(matches!(result, Err(InsightArenaError::InvalidInput)));
}

// ── Season-inactivity decay monotonicity (#2377) ─────────────────────────────

/// Decay is deterministic and monotonic: each additional inactive season
/// beyond the grace period never increases the score, accounts within the
/// grace period are unaffected, and the result stays within `[0, score]`.
#[test]
fn apply_season_inactivity_decay_is_monotonic_and_bounded() {
    let score = 1000_u32;
    let grace = 2_u32;
    let decay_bps = 1500_u32;

    // Active / within-grace accounts are untouched.
    for inactive in 0..=grace {
        assert_eq!(apply_season_inactivity_decay(score, inactive, grace, decay_bps), score);
    }

    let mut previous = score;
    for inactive in (grace + 1)..=(grace + 40) {
        let decayed = apply_season_inactivity_decay(score, inactive, grace, decay_bps);
        // Deterministic: same inputs, same output.
        assert_eq!(decayed, apply_season_inactivity_decay(score, inactive, grace, decay_bps));
        // Monotonic non-increasing and bounded.
        assert!(decayed <= previous);
        assert!(decayed <= score);
        previous = decayed;
    }
    // First decaying season strictly reduces a non-zero score.
    assert!(apply_season_inactivity_decay(score, grace + 1, grace, decay_bps) < score);
}
