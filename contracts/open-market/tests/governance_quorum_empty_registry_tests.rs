//! Issue #2380: governance quorum enforcement when no users are registered.
//!
//! `execute_proposal` measures turnout against the size of `DataKey::UserList`.
//! When that list is empty there is no meaningful turnout ratio, so the
//! contract only treats quorum as met if `governance_quorum_bps == 0`. This
//! file pins down the other side of that branch: with the default (non-zero)
//! quorum, a proposal must not pass on an empty registry, even when every
//! vote cast is in favour.

use insightarena_contract::governance::ProposalType;
use insightarena_contract::storage_types::DataKey;
use insightarena_contract::{InsightArenaContract, InsightArenaContractClient, InsightArenaError};
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::{Address, Env, Vec};

fn deploy(env: &Env) -> InsightArenaContractClient<'_> {
    let id = env.register(InsightArenaContract, ());
    let client = InsightArenaContractClient::new(env, &id);
    let admin = Address::generate(env);
    let oracle = Address::generate(env);
    let token_admin = Address::generate(env);
    let xlm_token = env
        .register_stellar_asset_contract_v2(token_admin)
        .address();
    env.mock_all_auths();
    client.initialize(&admin, &oracle, &200_u32, &xlm_token);
    client
}

#[test]
fn test_nonzero_quorum_with_empty_user_registry_rejects_proposal() {
    let env = Env::default();
    env.mock_all_auths();
    let client = deploy(&env);

    // Precondition: default quorum is non-zero and no users are registered.
    assert!(client.get_config().governance_quorum_bps > 0);
    let registered: Vec<Address> = env.as_contract(&client.address, || {
        env.storage()
            .persistent()
            .get(&DataKey::UserList)
            .unwrap_or_else(|| Vec::new(&env))
    });
    assert_eq!(registered.len(), 0, "UserList must be empty for this test");

    let duration = 3_600_u64;
    let proposer = Address::generate(&env);
    let id = client.create_proposal(&proposer, &ProposalType::UpdateProtocolFee(400), &duration);

    // Unanimous "yes" votes from addresses that are not in UserList.
    for _ in 0..3 {
        let voter = Address::generate(&env);
        client.vote(&voter, &id, &true);
    }

    env.ledger().with_mut(|l| l.timestamp += duration + 1);

    let executor = Address::generate(&env);
    let result = client.try_execute_proposal(&executor, &id);
    assert!(
        matches!(result, Err(Ok(InsightArenaError::InvalidInput))),
        "non-zero quorum with no registered users must fail as a quorum failure, got {:?}",
        result
    );

    // The failed call must not have queued or executed the proposal.
    let proposal = client.get_proposal(&id);
    assert!(proposal.ready_at.is_none(), "proposal must not be queued");
    assert!(!proposal.executed, "proposal must not be executed");
}
