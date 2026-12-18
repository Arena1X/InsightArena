#![cfg(test)]

use insightarena_contract::market::CreateMarketParams;
use insightarena_contract::storage_types::{ConditionalMarket, DataKey, Market};
use insightarena_contract::{InsightArenaContract, InsightArenaContractClient, InsightArenaError};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{symbol_short, vec, Address, Env, String, Symbol, BytesN};

fn register_token(env: &Env) -> Address {
    let token_admin = Address::generate(env);
    env.register_stellar_asset_contract_v2(token_admin)
        .address()
}

fn deploy(env: &Env) -> InsightArenaContractClient<'_> {
    let id = env.register(InsightArenaContract, ());
    let client = InsightArenaContractClient::new(env, &id);
    let admin = Address::generate(env);
    let oracle = Address::generate(env);
    let xlm_token = register_token(env);
    env.mock_all_auths();
    client.initialize(&admin, &oracle, &200_u32, &xlm_token);
    client
}

fn deploy_with_admin_and_oracle(env: &Env) -> (InsightArenaContractClient<'_>, Address, Address) {
    let id = env.register(InsightArenaContract, ());
    let client = InsightArenaContractClient::new(env, &id);
    let admin = Address::generate(env);
    let oracle = Address::generate(env);
    let xlm_token = register_token(env);
    env.mock_all_auths();
    client.initialize(&admin, &oracle, &200_u32, &xlm_token);
    (client, admin, oracle)
}

fn read_market(env: &Env, client: &InsightArenaContractClient<'_>, market_id: u64) -> Market {
    let contract_id = client.address.clone();
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Market(market_id))
            .unwrap()
    })
}

fn read_conditional(
    env: &Env,
    client: &InsightArenaContractClient<'_>,
    market_id: u64,
) -> ConditionalMarket {
    let contract_id = client.address.clone();
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::ConditionalMarket(market_id))
            .unwrap()
    })
}

fn set_timestamp(env: &Env, timestamp: u64) {
    env.ledger().with_mut(|l| l.timestamp = timestamp);
}

fn deploy_with_oracle(env: &Env) -> (InsightArenaContractClient<'_>, Address) {
    let id = env.register(InsightArenaContract, ());
    let client = InsightArenaContractClient::new(env, &id);
    let admin = Address::generate(env);
    let oracle = Address::generate(env);
    let xlm_token = register_token(env);
    env.mock_all_auths();
    client.initialize(&admin, &oracle, &200_u32, &xlm_token);
    (client, oracle)
}

fn default_params(env: &Env) -> CreateMarketParams {
    let now = env.ledger().timestamp();
    CreateMarketParams {
        title: String::from_str(env, "Will it rain?"),
        description: String::from_str(env, "Daily weather market"),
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

fn conditional_params(
    env: &Env,
    client: &InsightArenaContractClient<'_>,
    parent_market_id: u64,
) -> CreateMarketParams {
    let parent = read_market(env, client, parent_market_id);
    CreateMarketParams {
        title: String::from_str(env, "Conditional market"),
        description: String::from_str(env, "Child market"),
        category: Symbol::new(env, "Sports"),
        outcomes: vec![env, symbol_short!("yes"), symbol_short!("no")],
        end_time: parent.resolution_time + 1000,
        resolution_time: parent.resolution_time + 2000,
        dispute_window: 86_400,
        creator_fee_bps: 100,
        min_stake: 10_000_000,
        max_stake: 100_000_000,
        is_public: true,
        metadata_hash: BytesN::from_array(env, &[0u8; 32]),
    }
}

#[test]
fn test_create_conditional_market_fails_when_paused() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));

    client.set_paused(&true, &1u32);

    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );
    assert!(matches!(result, Err(Ok(InsightArenaError::Paused))));
}

#[test]
fn test_create_conditional_market_invalid_parent_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let required_outcome = symbol_short!("yes");

    let result = client.try_create_conditional_market(
        &creator,
        &999_u64, // Invalid parent
        &required_outcome,
        &default_params(&env),
    );

    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

#[test]
fn test_create_conditional_market_resolved_parent_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Create parent market
    let parent_id = client.create_market(&creator, &default_params(&env));

    // Force parent market to be resolved
    let contract_id = client.address.clone();
    let mut market: Market = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::Market(parent_id))
            .unwrap()
    });
    market.is_resolved = true;
    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::Market(parent_id), &market);
    });

    let required_outcome = symbol_short!("yes");

    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &required_outcome,
        &conditional_params(&env, &client, parent_id),
    );

    assert!(matches!(result, Err(Ok(InsightArenaError::MarketExpired))));
}

#[test]
fn test_create_conditional_market_invalid_outcome_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Create parent market (outcomes are yes, no)
    let parent_id = client.create_market(&creator, &default_params(&env));

    // invalid outcome
    let required_outcome = symbol_short!("maybe");

    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &required_outcome,
        &conditional_params(&env, &client, parent_id),
    );

    assert!(matches!(result, Err(Ok(InsightArenaError::InvalidOutcome))));
}

#[test]
fn test_validate_conditional_params_invalid_outcome_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("maybe"),
        &conditional_params(&env, &client, parent_id),
    );

    assert!(matches!(result, Err(Ok(InsightArenaError::InvalidOutcome))));
}

#[test]
fn test_validate_conditional_params_resolved_parent_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    set_timestamp(&env, 3000);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    assert!(matches!(result, Err(Ok(InsightArenaError::MarketExpired))));
}

#[test]
fn test_validate_conditional_params_valid_passes() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    assert!(child_id > parent_id);
}

#[test]
fn test_no_circular_dependency_direct_loop_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let new_market_id = client.get_market_count() + 1;
    let contract_id = client.address.clone();

    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::ConditionalParent(parent_id), &new_market_id);
    });

    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::ConditionalDepthExceeded))
    ));
}

#[test]
fn test_no_circular_dependency_indirect_loop_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let mid_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );

    let new_market_id = client.get_market_count() + 1;
    let contract_id = client.address.clone();

    env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .set(&DataKey::ConditionalParent(root_id), &mid_id);
        env.storage()
            .persistent()
            .set(&DataKey::ConditionalParent(mid_id), &new_market_id);
    });

    let result = client.try_create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );

    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::ConditionalDepthExceeded))
    ));
}

#[test]
fn test_no_circular_dependency_valid_chain_passes() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );

    let result = client.try_create_conditional_market(
        &creator,
        &child_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child_id),
    );

    assert!(result.is_ok());
}

#[test]
fn test_create_conditional_market_exceeds_depth_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let required_outcome = symbol_short!("yes");

    // Create root parent
    let mut parent_id = client.create_market(&creator, &default_params(&env));

    // Depth limits MAX_CONDITIONAL_DEPTH = 5
    // creating 5 nested conditionals should be okay (depths 2, 3, 4, 5, wait, MAX=5, so 4 creations from root)
    // Root is depth 0. The first conditional is depth 1.
    // Wait, the logic sets conditional to `depth = parent_cond.conditional_depth + 1`. If no parent_cond, depth = 1.
    // So root is not a conditional market. The first conditional is depth 1.
    // So 5 nested:
    for _ in 0..5 {
        parent_id = client.create_conditional_market(
            &creator,
            &parent_id,
            &required_outcome,
            &conditional_params(&env, &client, parent_id),
        );
    }

    // Now depth is 5. Another creation should fail with ConditionalDepthExceeded
    let result = client.try_create_conditional_market(
        &creator,
        &parent_id,
        &required_outcome,
        &conditional_params(&env, &client, parent_id),
    );

    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::ConditionalDepthExceeded))
    ));
}

#[test]
fn test_get_conditional_markets_returns_empty_for_no_children() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Create a parent market with no children
    let parent_id = client.create_market(&creator, &default_params(&env));

    // Query for children - should return empty vector
    let children = client.get_conditional_markets(&parent_id);

    assert_eq!(children.len(), 0);
}

#[test]
fn test_get_conditional_markets_returns_all_children() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Create a parent market
    let parent_id = client.create_market(&creator, &default_params(&env));

    // Create multiple conditional markets as children
    let child1_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let child2_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent_id),
    );

    let child3_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    // Query for children
    let children = client.get_conditional_markets(&parent_id);

    // Should return all 3 children
    assert_eq!(children.len(), 3);

    // Verify the market IDs are correct
    let child_ids: Vec<u64> = children.iter().map(|c| c.market_id).collect();
    assert!(child_ids.contains(&child1_id));
    assert!(child_ids.contains(&child2_id));
    assert!(child_ids.contains(&child3_id));

    // Verify all have the correct parent
    for child in children.iter() {
        assert_eq!(child.parent_market_id, parent_id);
    }
}

#[test]
fn test_get_conditional_markets_returns_correct_required_outcome() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Create a parent market
    let parent_id = client.create_market(&creator, &default_params(&env));

    // Create conditional markets with different required outcomes
    let _child1_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let _child2_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent_id),
    );

    // Query for children
    let children = client.get_conditional_markets(&parent_id);

    assert_eq!(children.len(), 2);

    // Find the child with "yes" outcome
    let yes_child = children
        .iter()
        .find(|c| c.required_outcome == symbol_short!("yes"))
        .expect("Should find child with 'yes' outcome");
    assert_eq!(yes_child.required_outcome, symbol_short!("yes"));
    assert_eq!(yes_child.parent_market_id, parent_id);

    // Find the child with "no" outcome
    let no_child = children
        .iter()
        .find(|c| c.required_outcome == symbol_short!("no"))
        .expect("Should find child with 'no' outcome");
    assert_eq!(no_child.required_outcome, symbol_short!("no"));
    assert_eq!(no_child.parent_market_id, parent_id);
}

// ── Issue #552: Conditional Activation Tests ──────────────────────────────────

#[test]
fn test_conditional_market_activates_on_parent_resolution() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    // Advance past resolution_time (now + 2000)
    env.ledger().with_mut(|l| l.timestamp = 3000);

    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    let contract_id = client.address.clone();
    let conditional: ConditionalMarket = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::ConditionalMarket(child_id))
            .unwrap()
    });

    assert!(conditional.is_activated);
}

#[test]
fn test_conditional_market_does_not_activate_on_wrong_outcome() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    // Advance past resolution_time
    env.ledger().with_mut(|l| l.timestamp = 3000);

    // Resolve parent with "no" — child requires "yes", so it should NOT activate
    client.resolve_market(&oracle, &parent_id, &symbol_short!("no"));

    let contract_id = client.address.clone();
    let conditional: ConditionalMarket = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::ConditionalMarket(child_id))
            .unwrap()
    });

    assert!(!conditional.is_activated);
}

#[test]
fn test_conditional_market_activation_time_is_set() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let resolve_time: u64 = 3000;
    env.ledger().with_mut(|l| l.timestamp = resolve_time);

    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    let contract_id = client.address.clone();
    let conditional: ConditionalMarket = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::ConditionalMarket(child_id))
            .unwrap()
    });

    assert!(conditional.is_activated);
    assert_eq!(conditional.activation_time, Some(resolve_time));
}

// ── Issue #555: get_parent_market ───────────────────────────────────────────

#[test]
fn test_get_parent_market_returns_correct_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let parent = client.get_parent_market(&child_id);
    assert_eq!(parent.market_id, parent_id);
}

#[test]
fn test_get_parent_market_fails_for_non_conditional_market() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let result = client.try_get_parent_market(&root_id);

    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

#[test]
fn test_get_parent_market_fails_for_unknown_market() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    let result = client.try_get_parent_market(&404_u64);
    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

// ── Issue #556: get_conditional_chain ───────────────────────────────────────

#[test]
fn test_get_conditional_chain_depth_1() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );

    let chain = client.get_conditional_chain(&child_id);

    assert_eq!(chain.depth, 2);
    assert_eq!(chain.market_ids.len(), 2);
    assert_eq!(chain.market_ids.get(0), Some(child_id));
    assert_eq!(chain.market_ids.get(1), Some(root_id));
}

#[test]
fn test_get_conditional_chain_depth_3() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let level1_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );
    let level2_id = client.create_conditional_market(
        &creator,
        &level1_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, level1_id),
    );
    let level3_id = client.create_conditional_market(
        &creator,
        &level2_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, level2_id),
    );

    let chain = client.get_conditional_chain(&level3_id);

    assert_eq!(chain.depth, 4);
    assert_eq!(chain.market_ids.len(), 4);
    assert_eq!(chain.market_ids.get(0), Some(level3_id));
    assert_eq!(chain.market_ids.get(1), Some(level2_id));
    assert_eq!(chain.market_ids.get(2), Some(level1_id));
    assert_eq!(chain.market_ids.get(3), Some(root_id));
}

#[test]
fn test_get_conditional_chain_for_root_market_returns_single() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let chain = client.get_conditional_chain(&root_id);

    assert_eq!(chain.depth, 1);
    assert_eq!(chain.market_ids.len(), 1);
    assert_eq!(chain.market_ids.get(0), Some(root_id));
}

#[test]
fn test_get_conditional_chain_caches_result() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );

    let first = client.get_conditional_chain(&child_id);
    let second = client.get_conditional_chain(&child_id);

    assert_eq!(first, second);
}

// ── Issue #512: Activation Validation Tests ─────────────────────────────────

#[test]
fn test_check_conditional_activation_invalid_market_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);

    set_timestamp(&env, 10_000);
    let result = client.try_resolve_market(&oracle, &999_u64, &symbol_short!("yes"));

    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

#[test]
fn test_check_conditional_activation_parent_cancelled() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _oracle) = deploy_with_admin_and_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    client.cancel_market(&admin, &parent_id);

    let child = read_conditional(&env, &client, child_id);
    assert!(!child.is_activated);
}

#[test]
fn test_check_conditional_activation_multiple_outcomes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let now = env.ledger().timestamp();
    let parent_params = CreateMarketParams {
        title: String::from_str(&env, "3-way"),
        description: String::from_str(&env, "three outcomes"),
        category: Symbol::new(&env, "Sports"),
        outcomes: vec![
            &env,
            symbol_short!("yes"),
            symbol_short!("no"),
            symbol_short!("draw"),
        ],
        end_time: now + 1000,
        resolution_time: now + 2000,
        dispute_window: 86_400,
        creator_fee_bps: 100,
        min_stake: 10_000_000,
        max_stake: 100_000_000,
        is_public: true,
        metadata_hash: BytesN::from_array(&env, &[0u8; 32]),
    };

    let parent_id = client.create_market(&creator, &parent_params);
    let c_yes = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );
    let c_no = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent_id),
    );
    let c_draw = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("draw"),
        &conditional_params(&env, &client, parent_id),
    );

    set_timestamp(&env, 10_000);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("draw"));

    assert!(!read_conditional(&env, &client, c_yes).is_activated);
    assert!(!read_conditional(&env, &client, c_no).is_activated);
    assert!(read_conditional(&env, &client, c_draw).is_activated);
}

#[test]
fn test_check_conditional_activation_chain() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let a = client.create_market(&creator, &default_params(&env));
    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    let c = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );

    set_timestamp(&env, 10_000);
    client.resolve_market(&oracle, &a, &symbol_short!("yes"));

    assert!(read_conditional(&env, &client, b).is_activated);
    assert!(!read_conditional(&env, &client, c).is_activated);
}

// ── Additional comprehensive coverage for Issue #520 ────────────────────────

#[test]
fn test_create_conditional_market_sets_parent_link_storage() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let contract_id = client.address.clone();
    let stored_parent: u64 = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::ConditionalParent(child_id))
            .unwrap()
    });

    assert_eq!(stored_parent, parent_id);
}

#[test]
fn test_create_conditional_market_sets_depth_to_1_for_root_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let child = read_conditional(&env, &client, child_id);
    assert_eq!(child.conditional_depth, 1);
}

#[test]
fn test_create_conditional_market_increments_depth_for_nested_children() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &c1,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c1),
    );

    assert_eq!(read_conditional(&env, &client, c1).conditional_depth, 1);
    assert_eq!(read_conditional(&env, &client, c2).conditional_depth, 2);
}

#[test]
fn test_get_conditional_markets_returns_only_direct_children() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let direct = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let _nested = client.create_conditional_market(
        &creator,
        &direct,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, direct),
    );

    let root_children = client.get_conditional_markets(&root);
    assert_eq!(root_children.len(), 1);
    assert_eq!(root_children.get(0).unwrap().market_id, direct);
}

#[test]
fn test_activation_sets_activation_timestamp_to_ledger_time() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    set_timestamp(&env, 6_000);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    let child = read_conditional(&env, &client, child_id);
    assert_eq!(child.activation_time, Some(6_000));
}

#[test]
fn test_non_matching_outcome_never_sets_activation_time() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    set_timestamp(&env, 7_000);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("no"));

    let child = read_conditional(&env, &client, child_id);
    assert_eq!(child.activation_time, None);
}

#[test]
fn test_conditional_chain_for_unknown_market_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    let result = client.try_get_conditional_chain(&808_u64);
    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

#[test]
fn test_get_parent_market_returns_immediate_parent_not_root() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let grandchild = client.create_conditional_market(
        &creator,
        &child,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child),
    );

    let parent = client.get_parent_market(&grandchild);
    assert_eq!(parent.market_id, child);
}

#[test]
fn test_chain_order_is_leaf_to_root() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let grandchild = client.create_conditional_market(
        &creator,
        &child,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child),
    );

    let chain = client.get_conditional_chain(&grandchild);
    assert_eq!(chain.market_ids.get(0), Some(grandchild));
    assert_eq!(chain.market_ids.get(1), Some(child));
    assert_eq!(chain.market_ids.get(2), Some(root));
}

#[test]
fn test_cancel_parent_sets_market_cancelled_flag() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _oracle) = deploy_with_admin_and_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    client.cancel_market(&admin, &parent);

    let market = read_market(&env, &client, parent);
    assert!(market.is_cancelled);
}

#[test]
fn test_resolving_parent_with_wrong_outcome_keeps_all_children_inactive() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    set_timestamp(&env, 9_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("no"));

    assert!(!read_conditional(&env, &client, c1).is_activated);
    assert!(!read_conditional(&env, &client, c2).is_activated);
}

#[test]
fn test_creation_child_market_is_persisted() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    let market = read_market(&env, &client, child);
    assert_eq!(market.market_id, child);
}

#[test]
fn test_creation_multiple_children_have_unique_ids() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent),
    );
    assert_ne!(c1, c2);
}

#[test]
fn test_creation_children_list_length_increases() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    assert_eq!(client.get_conditional_markets(&parent).len(), 0);
    client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );
    assert_eq!(client.get_conditional_markets(&parent).len(), 1);
    client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent),
    );
    assert_eq!(client.get_conditional_markets(&parent).len(), 2);
}

#[test]
fn test_creation_required_outcome_is_persisted() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent),
    );

    let conditional = read_conditional(&env, &client, child);
    assert_eq!(conditional.required_outcome, symbol_short!("no"));
}

#[test]
fn test_creation_new_conditional_starts_inactive() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    assert!(!read_conditional(&env, &client, child).is_activated);
}

#[test]
fn test_creation_activation_time_none_initially() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    assert_eq!(read_conditional(&env, &client, child).activation_time, None);
}

#[test]
fn test_creation_nested_parent_link_points_to_immediate_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let grandchild = client.create_conditional_market(
        &creator,
        &child,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child),
    );

    let parent = client.get_parent_market(&grandchild);
    assert_eq!(parent.market_id, child);
}

#[test]
fn test_creation_child_market_can_be_fetched_with_get_market() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let loaded = client.get_market(&child);
    assert_eq!(loaded.market_id, child);
}

#[test]
fn test_creation_depth_three_levels_values() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &c1,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c1),
    );
    let c3 = client.create_conditional_market(
        &creator,
        &c2,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c2),
    );

    assert_eq!(read_conditional(&env, &client, c1).conditional_depth, 1);
    assert_eq!(read_conditional(&env, &client, c2).conditional_depth, 2);
    assert_eq!(read_conditional(&env, &client, c3).conditional_depth, 3);
}

#[test]
fn test_creation_limit_allows_depth_five() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let mut parent = client.create_market(&creator, &default_params(&env));
    for _ in 0..5 {
        parent = client.create_conditional_market(
            &creator,
            &parent,
            &symbol_short!("yes"),
            &conditional_params(&env, &client, parent),
        );
    }

    assert_eq!(read_conditional(&env, &client, parent).conditional_depth, 5);
}

#[test]
fn test_activation_only_matching_child_activates_among_many() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent),
    );
    let c3 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    set_timestamp(&env, 11_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("yes"));

    assert!(read_conditional(&env, &client, c1).is_activated);
    assert!(!read_conditional(&env, &client, c2).is_activated);
    assert!(read_conditional(&env, &client, c3).is_activated);
}

#[test]
fn test_activation_children_with_other_outcomes_remain_inactive() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent),
    );

    set_timestamp(&env, 12_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("yes"));

    assert!(!read_conditional(&env, &client, c1).is_activated);
}

#[test]
fn test_activation_with_multiple_levels_only_first_level() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &c1,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c1),
    );

    set_timestamp(&env, 13_000);
    client.resolve_market(&oracle, &root, &symbol_short!("yes"));

    assert!(read_conditional(&env, &client, c1).is_activated);
    assert!(!read_conditional(&env, &client, c2).is_activated);
}

#[test]
fn test_activation_after_parent_resolution_stores_timestamp() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    set_timestamp(&env, 14_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("yes"));
    assert_eq!(
        read_conditional(&env, &client, child).activation_time,
        Some(14_000)
    );
}

#[test]
fn test_activation_parent_resolve_wrong_outcome_keeps_timestamp_none() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    set_timestamp(&env, 15_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("no"));
    assert_eq!(read_conditional(&env, &client, child).activation_time, None);
}

#[test]
fn test_activation_resolving_parent_twice_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    set_timestamp(&env, 16_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("yes"));

    let result = client.try_resolve_market(&oracle, &parent, &symbol_short!("yes"));
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::MarketAlreadyResolved))
    ));
}

#[test]
fn test_activation_unrelated_market_resolution_does_not_affect_child() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_a = client.create_market(&creator, &default_params(&env));
    let parent_b = client.create_market(&creator, &default_params(&env));
    let child_a = client.create_conditional_market(
        &creator,
        &parent_a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_a),
    );

    set_timestamp(&env, 17_000);
    client.resolve_market(&oracle, &parent_b, &symbol_short!("yes"));

    assert!(!read_conditional(&env, &client, child_a).is_activated);
}

#[test]
fn test_activation_non_matching_in_nested_structure() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("no"),
        &conditional_params(&env, &client, root),
    );
    let grandchild = client.create_conditional_market(
        &creator,
        &child,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child),
    );

    set_timestamp(&env, 18_000);
    client.resolve_market(&oracle, &root, &symbol_short!("yes"));

    assert!(!read_conditional(&env, &client, child).is_activated);
    assert!(!read_conditional(&env, &client, grandchild).is_activated);
}

#[test]
fn test_query_get_parent_market_for_second_level() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let grandchild = client.create_conditional_market(
        &creator,
        &child,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child),
    );

    let parent = client.get_parent_market(&grandchild);
    assert_eq!(parent.market_id, child);
}

#[test]
fn test_query_chain_root_depth_is_one() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let chain = client.get_conditional_chain(&root);
    assert_eq!(chain.depth, 1);
}

#[test]
fn test_query_chain_second_level_depth_is_three() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let grandchild = client.create_conditional_market(
        &creator,
        &child,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child),
    );

    let chain = client.get_conditional_chain(&grandchild);
    assert_eq!(chain.depth, 3);
}

#[test]
fn test_query_chain_cached_after_first_call_storage_exists() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let _ = client.get_conditional_chain(&child);

    let contract_id = client.address.clone();
    let cached = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .has(&DataKey::ConditionalChain(child))
    });
    assert!(cached);
}

#[test]
fn test_query_conditional_markets_returns_struct_fields() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let items = client.get_conditional_markets(&root);
    let first = items.get(0).unwrap();

    assert_eq!(first.market_id, child);
    assert_eq!(first.parent_market_id, root);
    assert_eq!(first.required_outcome, symbol_short!("yes"));
}

#[test]
fn test_query_conditional_markets_empty_for_unknown_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    let items = client.get_conditional_markets(&1_000_000_u64);
    assert_eq!(items.len(), 0);
}

#[test]
fn test_integration_market_lifecycle_parent_then_child_resolution() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    let child = client.create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );

    set_timestamp(&env, 20_000);
    client.resolve_market(&oracle, &parent, &symbol_short!("yes"));
    client.resolve_market(&oracle, &child, &symbol_short!("yes"));

    assert!(read_market(&env, &client, parent).is_resolved);
    assert!(read_market(&env, &client, child).is_resolved);
}

#[test]
fn test_integration_resolution_chain_progression_requires_each_parent_resolution() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let a = client.create_market(&creator, &default_params(&env));
    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    let c = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );

    set_timestamp(&env, 21_000);
    client.resolve_market(&oracle, &a, &symbol_short!("yes"));
    assert!(read_conditional(&env, &client, b).is_activated);
    assert!(!read_conditional(&env, &client, c).is_activated);

    client.resolve_market(&oracle, &b, &symbol_short!("yes"));
    assert!(read_conditional(&env, &client, c).is_activated);
}

#[test]
fn test_edge_invalid_parent_id_large_value() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let result = client.try_create_conditional_market(
        &creator,
        &u64::MAX,
        &symbol_short!("yes"),
        &default_params(&env),
    );
    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

#[test]
fn test_edge_max_depth_boundary() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let mut parent = client.create_market(&creator, &default_params(&env));
    for _ in 0..5 {
        parent = client.create_conditional_market(
            &creator,
            &parent,
            &symbol_short!("yes"),
            &conditional_params(&env, &client, parent),
        );
    }

    let fail = client.try_create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );
    assert!(matches!(
        fail,
        Err(Ok(InsightArenaError::ConditionalDepthExceeded))
    ));
}

#[test]
fn test_security_unauthorized_resolve_parent_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);
    let attacker_oracle = Address::generate(&env);

    let parent = client.create_market(&creator, &default_params(&env));
    set_timestamp(&env, 30_000);
    let res = client.try_resolve_market(&attacker_oracle, &parent, &symbol_short!("yes"));
    assert!(matches!(res, Err(Ok(InsightArenaError::Unauthorized))));
}

#[test]
fn test_security_get_parent_unknown_id_not_found() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    let res = client.try_get_parent_market(&77_777_u64);
    assert!(matches!(res, Err(Ok(InsightArenaError::MarketNotFound))));
}

#[test]
fn test_security_conditional_chain_unknown_id_not_found() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    let res = client.try_get_conditional_chain(&88_888_u64);
    assert!(matches!(res, Err(Ok(InsightArenaError::MarketNotFound))));
}

// ── Deactivation tests ────────────────────────────────────────────────────────

#[test]
fn test_conditional_market_deactivates_on_parent_cancel() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _oracle) = deploy_with_admin_and_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_params = conditional_params(&env, &client, parent_id);
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &child_params,
    );

    // Sanity: child not yet activated before cancel.
    let before = read_conditional(&env, &client, child_id);
    assert!(!before.is_activated);

    // Cancel the parent — should deactivate the child.
    client.cancel_market(&admin, &parent_id);

    let conditional = read_conditional(&env, &client, child_id);
    assert!(!conditional.is_activated, "child should be deactivated");

    let child_market = read_market(&env, &client, child_id);
    assert!(
        child_market.is_cancelled,
        "child market should be cancelled"
    );
}

#[test]
fn test_conditional_market_deactivates_on_wrong_outcome() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _admin, oracle) = deploy_with_admin_and_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));

    // Two children: one waiting for "yes", one for "no".
    let yes_child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );
    let no_child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("no"),
        &conditional_params(&env, &client, parent_id),
    );

    // Advance past resolution_time and resolve to "yes".
    let parent = read_market(&env, &client, parent_id);
    set_timestamp(&env, parent.resolution_time + 1);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    // The "yes" child should be activated.
    let yes_cond = read_conditional(&env, &client, yes_child_id);
    assert!(yes_cond.is_activated, "yes child should be activated");

    // The "no" child should be deactivated and its market cancelled.
    let no_cond = read_conditional(&env, &client, no_child_id);
    assert!(!no_cond.is_activated, "no child should be deactivated");
    let no_market = read_market(&env, &client, no_child_id);
    assert!(
        no_market.is_cancelled,
        "no child market should be cancelled"
    );
}

#[test]
fn test_deactivated_market_rejects_new_predictions() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, _oracle) = deploy_with_admin_and_oracle(&env);
    let creator = Address::generate(&env);
    let predictor = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_params = conditional_params(&env, &client, parent_id);
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &child_params,
    );

    // Cancel parent — deactivates child (sets market.is_cancelled = true).
    client.cancel_market(&admin, &parent_id);

    // Attempt to predict on the cancelled child market.
    let result = client.try_submit_prediction(
        &predictor,
        &child_id,
        &symbol_short!("yes"),
        &10_000_000_i128,
    );
    assert!(
        matches!(result, Err(Ok(InsightArenaError::MarketAlreadyCancelled))),
        "prediction on deactivated market should fail with MarketAlreadyCancelled"
    );
}

// ── Issue #557: calculate_conditional_depth tests ────────────────────────────

#[test]
fn test_calculate_depth_root_market_is_zero() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    assert_eq!(client.calculate_conditional_depth(&root_id), 0);
}

#[test]
fn test_calculate_depth_first_level_is_one() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );

    assert_eq!(client.calculate_conditional_depth(&child_id), 1);
}

// ── Issue #581: three named creation tests ────────────────────────────────────

#[test]
fn test_create_conditional_market_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    // Market is accessible via get_market.
    let child_market = client.get_market(&child_id);
    assert_eq!(child_market.market_id, child_id);

    // ConditionalMarket metadata is stored correctly.
    let cond = read_conditional(&env, &client, child_id);
    assert_eq!(cond.parent_market_id, parent_id);
    assert_eq!(cond.required_outcome, symbol_short!("yes"));
    assert!(!cond.is_activated);
    assert_eq!(cond.activation_time, None);
}

#[test]
fn test_create_conditional_market_depth_limit_enforced() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Build a chain at maximum depth (5 levels deep from root).
    let mut parent = client.create_market(&creator, &default_params(&env));
    for _ in 0..5 {
        parent = client.create_conditional_market(
            &creator,
            &parent,
            &symbol_short!("yes"),
            &conditional_params(&env, &client, parent),
        );
    }

    // Depth is now 5; any further nesting must be rejected.
    let result = client.try_create_conditional_market(
        &creator,
        &parent,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent),
    );
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::ConditionalDepthExceeded))
    ));
}

#[test]
fn test_create_conditional_market_stores_parent_reference() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    // The ConditionalParent storage key must point back to the parent.
    let contract_id = client.address.clone();
    let stored_parent: u64 = env.as_contract(&contract_id, || {
        env.storage()
            .persistent()
            .get(&DataKey::ConditionalParent(child_id))
            .unwrap()
    });
    assert_eq!(stored_parent, parent_id);
}

#[test]
fn test_calculate_depth_nested_three_levels() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &c1,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c1),
    );
    let c3 = client.create_conditional_market(
        &creator,
        &c2,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c2),
    );

    assert_eq!(client.calculate_conditional_depth(&root), 0);
    assert_eq!(client.calculate_conditional_depth(&c1), 1);
    assert_eq!(client.calculate_conditional_depth(&c2), 2);
    assert_eq!(client.calculate_conditional_depth(&c3), 3);
}

// ── Issue #xxx: Cascading Activation Through Conditional Chain ─────────────────

#[test]
fn test_cascading_activation_through_full_chain_on_matching_outcomes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    // Build a 4-level deep chain: root -> c1 -> c2 -> c3
    let root = client.create_market(&creator, &default_params(&env));
    let c1 = client.create_conditional_market(
        &creator,
        &root,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root),
    );
    let c2 = client.create_conditional_market(
        &creator,
        &c1,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c1),
    );
    let c3 = client.create_conditional_market(
        &creator,
        &c2,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c2),
    );

    // All should start inactive with no activation time
    assert!(!read_conditional(&env, &client, c1).is_activated);
    assert!(!read_conditional(&env, &client, c2).is_activated);
    assert!(!read_conditional(&env, &client, c3).is_activated);
    assert_eq!(read_conditional(&env, &client, c1).activation_time, None);
    assert_eq!(read_conditional(&env, &client, c2).activation_time, None);
    assert_eq!(read_conditional(&env, &client, c3).activation_time, None);

    // Resolve root with "yes" — should activate c1 only
    set_timestamp(&env, 25_000);
    client.resolve_market(&oracle, &root, &symbol_short!("yes"));

    assert!(read_conditional(&env, &client, c1).is_activated);
    assert_eq!(
        read_conditional(&env, &client, c1).activation_time,
        Some(25_000)
    );
    assert!(!read_conditional(&env, &client, c2).is_activated);
    assert!(!read_conditional(&env, &client, c3).is_activated);
    assert_eq!(read_conditional(&env, &client, c2).activation_time, None);
    assert_eq!(read_conditional(&env, &client, c3).activation_time, None);

    // Resolve c1 with "yes" — should activate c2 only
    set_timestamp(&env, 26_000);
    client.resolve_market(&oracle, &c1, &symbol_short!("yes"));

    assert!(read_conditional(&env, &client, c2).is_activated);
    assert_eq!(
        read_conditional(&env, &client, c2).activation_time,
        Some(26_000)
    );
    assert!(!read_conditional(&env, &client, c3).is_activated);
    assert_eq!(read_conditional(&env, &client, c3).activation_time, None);

    // Resolve c2 with "yes" — should activate c3 only
    set_timestamp(&env, 27_000);
    client.resolve_market(&oracle, &c2, &symbol_short!("yes"));

    assert!(read_conditional(&env, &client, c3).is_activated);
    assert_eq!(
        read_conditional(&env, &client, c3).activation_time,
        Some(27_000)
    );

    // Verify parent markets are resolved
    assert!(read_market(&env, &client, root).is_resolved);
    assert!(read_market(&env, &client, c1).is_resolved);
    assert!(read_market(&env, &client, c2).is_resolved);

    // Verify the chain is correct
    let chain = client.get_conditional_chain(&c3);
    assert_eq!(chain.depth, 4);
    assert_eq!(chain.market_ids.len(), 4);
    assert_eq!(chain.market_ids.get(0), Some(c3));
    assert_eq!(chain.market_ids.get(1), Some(c2));
    assert_eq!(chain.market_ids.get(2), Some(c1));
    assert_eq!(chain.market_ids.get(3), Some(root));
}

// ── Issue #1357: resolution ordering (child before parent) ──────────────────

#[test]
fn test_resolve_child_before_parent_resolves_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let child = read_market(&env, &client, child_id);
    set_timestamp(&env, child.resolution_time);

    let result = client.try_resolve_market(&oracle, &child_id, &symbol_short!("yes"));
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::ParentNotResolved))
    ));
}

#[test]
fn test_resolve_child_after_parent_resolves_succeeds() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let parent = read_market(&env, &client, parent_id);
    set_timestamp(&env, parent.resolution_time);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    let child = read_market(&env, &client, child_id);
    set_timestamp(&env, child.resolution_time);
    client.resolve_market(&oracle, &child_id, &symbol_short!("yes"));

    assert!(read_market(&env, &client, child_id).is_resolved);
}

#[test]
fn test_resolve_grandchild_before_immediate_parent_fails_even_if_root_resolved() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &root_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, root_id),
    );
    let grandchild_id = client.create_conditional_market(
        &creator,
        &child_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, child_id),
    );

    let root = read_market(&env, &client, root_id);
    set_timestamp(&env, root.resolution_time);
    client.resolve_market(&oracle, &root_id, &symbol_short!("yes"));

    // child (grandchild's immediate parent) is still unresolved.
    let grandchild = read_market(&env, &client, grandchild_id);
    set_timestamp(&env, grandchild.resolution_time);

    let result = client.try_resolve_market(&oracle, &grandchild_id, &symbol_short!("yes"));
    assert!(matches!(
        result,
        Err(Ok(InsightArenaError::ParentNotResolved))
    ));
}

#[test]
fn test_resolve_root_market_has_no_parent_dependency() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let root = read_market(&env, &client, root_id);
    set_timestamp(&env, root.resolution_time);

    client.resolve_market(&oracle, &root_id, &symbol_short!("yes"));
    assert!(read_market(&env, &client, root_id).is_resolved);
}

// ── Issue #1357: get_dependency_status ───────────────────────────────────────

#[test]
fn test_dependency_status_root_market_has_no_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let root_id = client.create_market(&creator, &default_params(&env));
    let status = client.get_dependency_status(&root_id);

    assert_eq!(status.market_id, root_id);
    assert!(!status.is_conditional);
    assert_eq!(status.parent_market_id, None);
    assert!(status.parent_resolved);
}

#[test]
fn test_dependency_status_child_reflects_unresolved_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let status = client.get_dependency_status(&child_id);
    assert_eq!(status.market_id, child_id);
    assert!(status.is_conditional);
    assert_eq!(status.parent_market_id, Some(parent_id));
    assert!(!status.parent_resolved);
}

#[test]
fn test_dependency_status_child_reflects_resolved_parent() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, oracle) = deploy_with_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    let parent = read_market(&env, &client, parent_id);
    set_timestamp(&env, parent.resolution_time);
    client.resolve_market(&oracle, &parent_id, &symbol_short!("yes"));

    let status = client.get_dependency_status(&child_id);
    assert!(status.parent_resolved);
}

#[test]
fn test_dependency_status_unknown_market_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    let result = client.try_get_dependency_status(&999_u64);
    assert!(matches!(result, Err(Ok(InsightArenaError::MarketNotFound))));
}

// ── Issue #1267: Conditional Market Chain Depth ──────────────────────────────
//
// The tests below exercise deep chains (A→B→C→D→E), depth calculation at every
// node, full ancestry traversal via get_conditional_chain, root-market error
// handling, the MAX_CONDITIONAL_DEPTH enforcement, and direct-children
// isolation (grandchildren must not appear in get_conditional_markets).

/// Build a complete 5-level chain A→B→C→D→E and verify that
/// `calculate_conditional_depth` returns the correct value at every node:
///   A (root) = 0, B = 1, C = 2, D = 3, E = 4.
///
/// Note: `conditional_depth` stored on `ConditionalMarket` equals the
/// *1-based* depth from the root (depth field in the struct), while
/// `calculate_conditional_depth` counts *hops* up the ConditionalParent chain
/// (0-based from root).  The two are identical in value; the 5th node has
/// `conditional_depth == 4` and `calculate_conditional_depth == 4` because it
/// is 4 hops from the root.
#[test]
fn test_five_level_chain_depth_values() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // A is the root (non-conditional) market.
    let a = client.create_market(&creator, &default_params(&env));

    // B is conditioned on A.
    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    // C is conditioned on B.
    let c = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );
    // D is conditioned on C.
    let d = client.create_conditional_market(
        &creator,
        &c,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c),
    );
    // E is conditioned on D (depth == 4, the deepest allowed).
    let e = client.create_conditional_market(
        &creator,
        &d,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, d),
    );

    // Depth via calculate_conditional_depth (hops from root).
    assert_eq!(client.calculate_conditional_depth(&a), 0, "A must be depth 0 (root)");
    assert_eq!(client.calculate_conditional_depth(&b), 1, "B must be depth 1");
    assert_eq!(client.calculate_conditional_depth(&c), 2, "C must be depth 2");
    assert_eq!(client.calculate_conditional_depth(&d), 3, "D must be depth 3");
    assert_eq!(client.calculate_conditional_depth(&e), 4, "E must be depth 4");

    // The stored conditional_depth field must agree.
    assert_eq!(read_conditional(&env, &client, b).conditional_depth, 1);
    assert_eq!(read_conditional(&env, &client, c).conditional_depth, 2);
    assert_eq!(read_conditional(&env, &client, d).conditional_depth, 3);
    assert_eq!(read_conditional(&env, &client, e).conditional_depth, 4);
}

/// Call `get_conditional_chain(E)` on the 5-level chain built above.
/// The chain must:
///   - contain exactly 5 market IDs,
///   - be ordered leaf → root (E, D, C, B, A),
///   - report `depth == 5`.
#[test]
fn test_five_level_chain_get_conditional_chain() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let a = client.create_market(&creator, &default_params(&env));
    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    let c = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );
    let d = client.create_conditional_market(
        &creator,
        &c,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c),
    );
    let e = client.create_conditional_market(
        &creator,
        &d,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, d),
    );

    let chain = client.get_conditional_chain(&e);

    // Depth equals the number of markets in the ancestry (including E itself).
    assert_eq!(chain.depth, 5, "chain depth must be 5 for a 5-level chain");
    assert_eq!(chain.market_ids.len(), 5, "chain must list all 5 markets");

    // Order is deterministic: leaf first, root last.
    assert_eq!(chain.market_ids.get(0), Some(e), "index 0 must be E (leaf)");
    assert_eq!(chain.market_ids.get(1), Some(d), "index 1 must be D");
    assert_eq!(chain.market_ids.get(2), Some(c), "index 2 must be C");
    assert_eq!(chain.market_ids.get(3), Some(b), "index 3 must be B");
    assert_eq!(chain.market_ids.get(4), Some(a), "index 4 must be A (root)");
}

/// Calling `get_parent_market` on the root A of a 5-level chain must return
/// `MarketNotFound` — roots have no parent and must not panic.
///
/// This also acts as the edge-case test for root markets inside a deep chain
/// (as opposed to an isolated root, which is tested by
/// `test_get_parent_market_fails_for_non_conditional_market`).
#[test]
fn test_five_level_chain_get_parent_market_on_root_returns_not_found() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let a = client.create_market(&creator, &default_params(&env));
    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    let c = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );
    let d = client.create_conditional_market(
        &creator,
        &c,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c),
    );
    let _e = client.create_conditional_market(
        &creator,
        &d,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, d),
    );

    // A is the root; it has no ConditionalParent entry.
    let result = client.try_get_parent_market(&a);
    assert!(
        matches!(result, Err(Ok(InsightArenaError::MarketNotFound))),
        "get_parent_market on the root of a deep chain must return MarketNotFound"
    );
}

/// Build a full chain to the maximum allowed depth and then attempt one more
/// level beyond the limit.
///
/// `MAX_CONDITIONAL_DEPTH = 5`, enforced as `if depth > MAX_CONDITIONAL_DEPTH`
/// where `depth = parent_depth + 1`.  This means the deepest *allowed* node
/// sits at `conditional_depth == 5` (5 hops from root).  Any attempt to
/// create a child whose depth would be 6 must be rejected.
///
/// Chain built here:
///   A (root, depth 0)
///   └─ B (depth 1)
///      └─ C (depth 2)
///         └─ D (depth 3)
///            └─ E (depth 4)
///               └─ F (depth 5, still allowed — at the limit)
///                  └─ G (depth 6, REJECTED — over the limit)
///
/// We assert the exact depth at every node and confirm only G is rejected.
#[test]
fn test_five_level_chain_max_depth_boundary_rejects_sixth_level() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    let a = client.create_market(&creator, &default_params(&env));
    assert_eq!(client.calculate_conditional_depth(&a), 0, "A must be depth 0 (root)");

    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    assert_eq!(client.calculate_conditional_depth(&b), 1);

    let c = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );
    assert_eq!(client.calculate_conditional_depth(&c), 2);

    let d = client.create_conditional_market(
        &creator,
        &c,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, c),
    );
    assert_eq!(client.calculate_conditional_depth(&d), 3);

    let e = client.create_conditional_market(
        &creator,
        &d,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, d),
    );
    assert_eq!(client.calculate_conditional_depth(&e), 4);

    // F is at depth 5 — exactly at MAX_CONDITIONAL_DEPTH; creation must succeed.
    let f = client.create_conditional_market(
        &creator,
        &e,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, e),
    );
    assert_eq!(client.calculate_conditional_depth(&f), 5);
    assert_eq!(read_conditional(&env, &client, f).conditional_depth, 5);

    // G would be at depth 6 — one beyond the limit; creation must be rejected.
    let result = client.try_create_conditional_market(
        &creator,
        &f,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, f),
    );
    assert!(
        matches!(result, Err(Ok(InsightArenaError::ConditionalDepthExceeded))),
        "creating a market at depth 6 must fail with ConditionalDepthExceeded"
    );
}

/// Verify that `get_conditional_markets` returns *only* direct children and
/// never leaks grandchildren.
///
/// Setup:
///   A (root)
///   ├── B (direct child of A — required_outcome "yes")
///   │   └── D (grandchild of A, child of B)
///   └── C (direct child of A — required_outcome "no")
///
/// `get_conditional_markets(A)` must return exactly {B, C} — D must be absent.
#[test]
fn test_get_conditional_markets_two_direct_children_excludes_grandchild() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);
    let creator = Address::generate(&env);

    // Root
    let a = client.create_market(&creator, &default_params(&env));

    // Two direct children of A.
    let b = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, a),
    );
    let c = client.create_conditional_market(
        &creator,
        &a,
        &symbol_short!("no"),
        &conditional_params(&env, &client, a),
    );

    // D is B's child — a grandchild of A.
    let d = client.create_conditional_market(
        &creator,
        &b,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, b),
    );

    // Query A's direct children.
    let children = client.get_conditional_markets(&a);

    // Exactly two direct children expected.
    assert_eq!(
        children.len(),
        2,
        "A must have exactly 2 direct children (B and C)"
    );

    // Collect returned market IDs for easy membership checks.
    let child_ids: std::vec::Vec<u64> = children.iter().map(|ch| ch.market_id).collect();

    assert!(child_ids.contains(&b), "B must be among A's direct children");
    assert!(child_ids.contains(&c), "C must be among A's direct children");
    assert!(
        !child_ids.contains(&d),
        "D (grandchild) must NOT appear in A's direct children"
    );

    // Verify parent links are correct for returned children.
    for child in children.iter() {
        assert_eq!(
            child.parent_market_id, a,
            "every returned child must report A as its parent"
        );
    }

    // Sanity: D must appear as a direct child of B, not A.
    let b_children = client.get_conditional_markets(&b);
    assert_eq!(b_children.len(), 1);
    assert_eq!(b_children.get(0).unwrap().market_id, d);
}

// ── Issue #2382: cancelled dependency is handled explicitly ─────────────────

/// When the parent market is cancelled, it never becomes resolved, so its
/// conditional child can never satisfy the dependency check in
/// `resolve_market`. Even once the child's own resolution time has passed,
/// resolving the child must revert with `ParentNotResolved` and leave the
/// child cancelled (via `deactivate_conditional_market`) and unresolved.
#[test]
fn test_resolve_child_after_parent_cancelled_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, admin, oracle) = deploy_with_admin_and_oracle(&env);
    let creator = Address::generate(&env);

    let parent_id = client.create_market(&creator, &default_params(&env));
    let child_id = client.create_conditional_market(
        &creator,
        &parent_id,
        &symbol_short!("yes"),
        &conditional_params(&env, &client, parent_id),
    );

    client.cancel_market(&admin, &parent_id);

    // Move past the child's resolution time so only the dependency blocks it.
    let child = read_market(&env, &client, child_id);
    set_timestamp(&env, child.resolution_time);

    let result = client.try_resolve_market(&oracle, &child_id, &symbol_short!("yes"));
    assert!(
        matches!(result, Err(Ok(InsightArenaError::ParentNotResolved))),
        "child of a cancelled parent must not resolve, got {:?}",
        result
    );

    let parent_after = read_market(&env, &client, parent_id);
    assert!(parent_after.is_cancelled);
    assert!(!parent_after.is_resolved);

    let child_after = read_market(&env, &client, child_id);
    assert!(child_after.is_cancelled, "child must be cancelled with its parent");
    assert!(!child_after.is_resolved, "child must remain unresolved");
    assert!(child_after.resolved_outcome.is_none());
    assert!(!read_conditional(&env, &client, child_id).is_activated);
}
