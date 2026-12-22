use soroban_sdk::xdr::ToXdr;
use soroban_sdk::{symbol_short, token, Address, BytesN, Env, IntoVal, Map, Symbol, Vec};

use crate::config::{self, PERSISTENT_BUMP, PERSISTENT_THRESHOLD};
use crate::errors::InsightArenaError;
use crate::escrow;
use crate::invite;
use crate::market;
use crate::season;
use crate::storage_types::{DataKey, Market, Prediction, UserProfile, BatchPredictionRequest, CommitmentPrediction};

// ── TTL helpers ───────────────────────────────────────────────────────────────

fn bump_prediction(env: &Env, market_id: u64, predictor: &Address) {
    config::extend_prediction_ttl(env, market_id, predictor);
}

fn bump_market(env: &Env, market_id: u64) {
    // Bump the full hot-key set (market + escrow pool + price accumulator) on
    // every prediction write so active-market state stays alive together. #1516.
    config::extend_active_market_ttl(env, market_id);
}

fn bump_predictor_list(env: &Env, market_id: u64) {
    env.storage().persistent().extend_ttl(
        &DataKey::PredictorList(market_id),
        PERSISTENT_THRESHOLD,
        PERSISTENT_BUMP,
    );
}

fn bump_user_markets(env: &Env, user: &Address) {
    env.storage().persistent().extend_ttl(
        &DataKey::UserMarkets(user.clone()),
        PERSISTENT_THRESHOLD,
        PERSISTENT_BUMP,
    );
}

fn bump_user(env: &Env, address: &Address) {
    config::extend_user_ttl(env, address);
}

// ── PredictorList / UserMarkets index helpers (used by transfer_prediction) ───

fn add_predictor_to_list(env: &Env, market_id: u64, predictor: &Address) {
    let list_key = DataKey::PredictorList(market_id);
    let mut predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&list_key)
        .unwrap_or_else(|| Vec::new(env));
    predictors.push_back(predictor.clone());
    env.storage().persistent().set(&list_key, &predictors);
    bump_predictor_list(env, market_id);
}

fn remove_predictor_from_list(env: &Env, market_id: u64, predictor: &Address) {
    let list_key = DataKey::PredictorList(market_id);
    let mut predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&list_key)
        .unwrap_or_else(|| Vec::new(env));

    let mut index: u32 = 0;
    while index < predictors.len() {
        if predictors.get(index) == Some(predictor.clone()) {
            predictors.remove(index);
            break;
        }
        index += 1;
    }

    env.storage().persistent().set(&list_key, &predictors);
    bump_predictor_list(env, market_id);
}

fn add_user_market(env: &Env, user: &Address, market_id: u64) {
    let key = DataKey::UserMarkets(user.clone());
    let mut markets: Vec<u64> = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| Vec::new(env));
    if !markets.contains(market_id) {
        markets.push_back(market_id);
        env.storage().persistent().set(&key, &markets);
    }
    bump_user_markets(env, user);
}

fn remove_user_market(env: &Env, user: &Address, market_id: u64) {
    let key = DataKey::UserMarkets(user.clone());
    let mut markets: Vec<u64> = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or_else(|| Vec::new(env));

    let mut index: u32 = 0;
    while index < markets.len() {
        if markets.get(index) == Some(market_id) {
            markets.remove(index);
            break;
        }
        index += 1;
    }

    env.storage().persistent().set(&key, &markets);
    bump_user_markets(env, user);
}

fn decrease_user_stake(env: &Env, user: &Address, amount: i128) -> Result<(), InsightArenaError> {
    let user_key = DataKey::User(user.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(user.clone(), env.ledger().timestamp()));

    profile.total_staked = profile
        .total_staked
        .checked_sub(amount)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, user);
    Ok(())
}

fn increase_user_stake(env: &Env, user: &Address, amount: i128) -> Result<(), InsightArenaError> {
    let user_key = DataKey::User(user.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(user.clone(), env.ledger().timestamp()));

    profile.total_staked = profile
        .total_staked
        .checked_add(amount)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, user);
    season::track_user_profile(env, user);
    Ok(())
}

// ── Event emission ────────────────────────────────────────────────────────────

fn emit_prediction_submitted(
    env: &Env,
    market_id: u64,
    predictor: &Address,
    outcome: &Symbol,
    amount: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("submitd")),
        (market_id, predictor.clone(), outcome.clone(), amount),
    );
}

fn emit_prediction_submitted_via_allowance(
    env: &Env,
    market_id: u64,
    predictor: &Address,
    outcome: &Symbol,
    amount: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("submtdal")),
        (market_id, predictor.clone(), outcome.clone(), amount),
    );
}

fn emit_commit_prediction(env: &Env, market_id: u64, predictor: &Address, hash: &BytesN<32>) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("commit")),
        (market_id, predictor.clone(), hash.clone()),
    );
}

fn emit_reveal_prediction(
    env: &Env,
    market_id: u64,
    predictor: &Address,
    outcome: &Symbol,
    amount: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("reveal")),
        (market_id, predictor.clone(), outcome.clone(), amount),
    );
}

fn emit_payout_claimed(
    env: &Env,
    market_id: u64,
    predictor: &Address,
    net_payout: i128,
    protocol_fee: i128,
    creator_fee: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("payclmd")),
        (
            market_id,
            predictor.clone(),
            net_payout,
            protocol_fee,
            creator_fee,
        ),
    );
}

fn emit_prediction_transferred(
    env: &Env,
    market_id: u64,
    from: &Address,
    to: &Address,
    shares: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("transfr")),
        (market_id, from.clone(), to.clone(), shares),
    );
}

fn emit_batch_payout_complete(env: &Env, market_id: u64, caller: &Address, processed: u32) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("batchpay")),
        (market_id, caller.clone(), processed),
    );
}

/// Calculate payout breakdown for a single winner ensuring value conservation.
///
/// This function computes the payout components using checked arithmetic
/// throughout to prevent overflow and ensure that the sum of all payouts  
/// plus fees equals the pool within rounding tolerance.
///
/// # Arguments
/// * `stake_amount` - The winner's original stake
/// * `winning_pool` - Total stakes on the winning outcome
/// * `loser_pool` - Total stakes on losing outcomes
/// * `protocol_fee_bps` - Protocol fee in basis points (1/10000)
/// * `creator_fee_bps` - Creator fee in basis points (1/10000)
///
/// # Returns
/// `(net_payout, protocol_fee, creator_fee)` - All amounts in stroops
///
/// # Value Conservation
/// Due to integer division rounding, individual payouts may differ by ±1 stroop
/// from the theoretical proportional share. However, the sum of all net_payouts
/// plus all fees across all winners will equal `loser_pool` within a tolerance
/// of ±N stroops where N is the number of winners (one rounding error per winner).
fn compute_payout_breakdown(
    stake_amount: i128,
    winning_pool: i128,
    loser_pool: i128,
    protocol_fee_bps: u32,
    creator_fee_bps: u32,
) -> Result<(i128, i128, i128), InsightArenaError> {
    let winner_share = stake_amount
        .checked_mul(loser_pool)
        .ok_or(InsightArenaError::Overflow)?
        .checked_div(winning_pool)
        .ok_or(InsightArenaError::Overflow)?;

    let gross_payout = stake_amount
        .checked_add(winner_share)
        .ok_or(InsightArenaError::Overflow)?;

    let protocol_fee = gross_payout
        .checked_mul(protocol_fee_bps as i128)
        .ok_or(InsightArenaError::Overflow)?
        .checked_div(10_000)
        .ok_or(InsightArenaError::Overflow)?;

    let creator_fee = gross_payout
        .checked_mul(creator_fee_bps as i128)
        .ok_or(InsightArenaError::Overflow)?
        .checked_div(10_000)
        .ok_or(InsightArenaError::Overflow)?;

    let net_payout = gross_payout
        .checked_sub(protocol_fee)
        .ok_or(InsightArenaError::Overflow)?
        .checked_sub(creator_fee)
        .ok_or(InsightArenaError::Overflow)?;

    Ok((net_payout, protocol_fee, creator_fee))
}

fn apply_winner_payout(
    env: &Env,
    predictor: &Address,
    net_payout: i128,
    stake_amount: i128,
) -> Result<(), InsightArenaError> {
    let user_key = DataKey::User(predictor.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(predictor.clone(), env.ledger().timestamp()));

    profile.total_winnings = profile
        .total_winnings
        .checked_add(net_payout)
        .ok_or(InsightArenaError::Overflow)?;

    profile.correct_predictions = profile
        .correct_predictions
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;

    let points = season::calculate_points(
        stake_amount,
        profile.correct_predictions,
        profile.total_predictions,
    );
    profile.season_points = profile
        .season_points
        .checked_add(points)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, predictor);
    season::track_user_profile(env, predictor);
    Ok(())
}

// ── Entry-point logic ─────────────────────────────────────────────────────────

pub const MAX_PREDICTION_BATCH_SIZE: u32 = 10;

/// Submit a batch of predictions atomically.
/// Enforces a maximum batch size and reverts the entire transaction if any prediction fails.
pub fn submit_predictions_batch(
    env: &Env,
    predictor: Address,
    requests: Vec<BatchPredictionRequest>,
) -> Result<Vec<()>, InsightArenaError> {
    if requests.len() > MAX_PREDICTION_BATCH_SIZE {
        return Err(InsightArenaError::BatchSizeExceeded);
    }

    let mut total_stake: i128 = 0;
    for request in requests.iter() {
        total_stake = total_stake
            .checked_add(request.stake_amount)
            .ok_or(InsightArenaError::Overflow)?;
    }

    if total_stake > 0 {
        escrow::lock_stake(env, &predictor, total_stake)?;
    }

    let mut results = Vec::new(env);
    for request in requests.iter() {
        do_submit_prediction(
            env,
            predictor.clone(),
            request.market_id,
            request.chosen_outcome,
            request.stake_amount,
            true,
        )?;
        results.push_back(());
    }

    Ok(results)
}

/// Submit a prediction for an open market by staking XLM on a chosen outcome.
///
/// Validation order:
/// 1. Platform not paused
/// 2. Market exists (else `MarketNotFound`)
/// 3. `current_time < market.end_time` (else `MarketExpired`)
/// 4. `chosen_outcome` is present in `market.outcome_options` (else `InvalidOutcome`)
/// 5. `stake_amount` within the effective `[min, max]` window (market override
///    if set, otherwise global Config bounds) — else `StakeTooLow` / `StakeTooHigh`
///
/// On success:
/// - XLM is locked in escrow via `escrow::lock_stake`.
/// - A `Prediction` record is written to `DataKey::Prediction(market_id, predictor)`.
/// - `PredictorList(market_id)` is appended with the predictor address.
/// - `market.total_pool` and `market.participant_count` are updated atomically.
/// - The predictor's `UserProfile` stats are updated (or created on first prediction).
/// - A `PredictionSubmitted` event is emitted.
pub fn submit_prediction(
    env: &Env,
    predictor: Address,
    market_id: u64,
    chosen_outcome: Symbol,
    stake_amount: i128,
) -> Result<(), InsightArenaError> {
    do_submit_prediction(env, predictor, market_id, chosen_outcome, stake_amount, false)
}

/// Submit a prediction using a pre-approved token allowance.
pub fn submit_prediction_via_allowance(
    env: &Env,
    predictor: Address,
    market_id: u64,
    chosen_outcome: Symbol,
    stake_amount: i128,
) -> Result<(), InsightArenaError> {
    do_submit_prediction_via_allowance(env, predictor, market_id, chosen_outcome, stake_amount)
}

fn do_submit_prediction(
    env: &Env,
    predictor: Address,
    market_id: u64,
    chosen_outcome: Symbol,
    stake_amount: i128,
    skip_lock: bool,
) -> Result<(), InsightArenaError> {
    // ── Guard 1: platform not paused ─────────────────────────────────────────
    config::ensure_not_paused(env)?;

    // ── Guard 2: market must exist ────────────────────────────────────────────
    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    // ── Guard 3a: market must not be cancelled ────────────────────────────────
    if market.is_cancelled {
        return Err(InsightArenaError::MarketAlreadyCancelled);
    }

    // ── Guard 3b: market must not be expired ─────────────────────────────────
    let now = env.ledger().timestamp();
    if now >= market.end_time {
        return Err(InsightArenaError::MarketExpired);
    }

    // ── Guard 4: chosen_outcome must be in outcome_options ───────────────────
    let outcome_valid = market.outcome_options.iter().any(|o| o == chosen_outcome);
    if !outcome_valid {
        return Err(InsightArenaError::InvalidOutcome);
    }

    invite::validate_market_access(env, &market, &predictor)?;

    // ── Guard 5 & 6: stake_amount must be within effective [min, max] ─────────
    // Per-market non-zero bounds override the global Config bounds.
    let (min_stake, max_stake) =
        config::resolve_stake_bounds(env, market.min_stake, market.max_stake)?;
    if stake_amount < min_stake {
        return Err(InsightArenaError::StakeTooLow);
    }
    if stake_amount > max_stake {
        return Err(InsightArenaError::StakeTooHigh);
    }

    // ── Guard 7: user has not already predicted on this market ────────────────
    let prediction_key = DataKey::Prediction(market_id, predictor.clone());
    if env.storage().persistent().has(&prediction_key) {
        return Err(InsightArenaError::AlreadyPredicted);
    }

    // ── Lock stake in escrow (transfer XLM from predictor to contract) ────────
    if !skip_lock {
        escrow::lock_stake(env, &predictor, stake_amount)?;
    }

    // ── Track cumulative platform volume ──────────────────────────────────────
    market::add_volume(env, stake_amount);

    // ── Store Prediction record ───────────────────────────────────────────────
    let prediction = Prediction::new(
        market_id,
        predictor.clone(),
        chosen_outcome.clone(),
        stake_amount,
        now,
    );
    env.storage().persistent().set(&prediction_key, &prediction);
    bump_prediction(env, market_id, &predictor);

    // ── Append predictor to PredictorList ────────────────────────────────────
    let list_key = DataKey::PredictorList(market_id);
    let mut predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&list_key)
        .unwrap_or_else(|| Vec::new(env));
    predictors.push_back(predictor.clone());
    env.storage().persistent().set(&list_key, &predictors);
    bump_predictor_list(env, market_id);

    // ── Append market to reverse user index ──────────────────────────────────
    let user_markets_key = DataKey::UserMarkets(predictor.clone());
    let mut user_markets: Vec<u64> = env
        .storage()
        .persistent()
        .get(&user_markets_key)
        .unwrap_or_else(|| Vec::new(env));
    if !user_markets.contains(market_id) {
        user_markets.push_back(market_id);
        env.storage()
            .persistent()
            .set(&user_markets_key, &user_markets);
    }
    bump_user_markets(env, &predictor);

    // ── Update market total_pool and participant_count atomically ─────────────
    market.total_pool = market
        .total_pool
        .checked_add(stake_amount)
        .ok_or(InsightArenaError::Overflow)?;
    market.participant_count = market
        .participant_count
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;
    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    // ── Update UserProfile stats (create profile on first prediction) ─────────
    let user_key = DataKey::User(predictor.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(predictor.clone(), now));

    profile.total_predictions = profile
        .total_predictions
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;
    profile.total_staked = profile
        .total_staked
        .checked_add(stake_amount)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, &predictor);
    season::track_user_profile(env, &predictor);

    // ── Emit PredictionSubmitted event ────────────────────────────────────────
    emit_prediction_submitted(env, market_id, &predictor, &chosen_outcome, stake_amount);

    Ok(())
}

pub fn commit_prediction(
    env: &Env,
    predictor: Address,
    market_id: u64,
    commitment_hash: BytesN<32>,
    _reveal_delay_seconds: u64,
) -> Result<(), InsightArenaError> {
    config::ensure_not_paused(env)?;

    let market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    if market.is_cancelled {
        return Err(InsightArenaError::MarketAlreadyCancelled);
    }

    let now = env.ledger().timestamp();
    if now >= market.end_time {
        return Err(InsightArenaError::MarketExpired);
    }

    invite::validate_market_access(env, &market, &predictor)?;

    let commitment_key = DataKey::CommitmentPrediction(market_id, predictor.clone());
    if env.storage().persistent().has(&commitment_key) {
        return Err(InsightArenaError::AlreadyPredicted);
    }

    predictor.require_auth();

    let commitment = CommitmentPrediction::new(commitment_hash.clone(), now);
    env.storage()
        .persistent()
        .set(&commitment_key, &commitment);
    env.storage().persistent().extend_ttl(
        &commitment_key,
        PERSISTENT_THRESHOLD,
        PERSISTENT_BUMP,
    );

    emit_commit_prediction(env, market_id, &predictor, &commitment_hash);

    Ok(())
}

/// Reveal a committed prediction by providing outcome, amount, and salt.
/// Validates the hash, locks the funds, and creates the actual Prediction record.
/// Enforces that the reveal window has opened (minimum time has passed since commit).
pub fn reveal_prediction(
    env: &Env,
    predictor: Address,
    market_id: u64,
    chosen_outcome: Symbol,
    stake_amount: i128,
    salt: soroban_sdk::Vec<soroban_sdk::Val>,
) -> Result<(), InsightArenaError> {
    config::ensure_not_paused(env)?;

    // NOTE: no explicit `predictor.require_auth()` here — authorization is
    // enforced by the token transfer inside `escrow::lock_stake` below, the
    // same pattern as `do_submit_prediction`. An explicit top-level auth
    // would produce a duplicate authorization frame for the predictor
    // (one here, one in the token transfer), which the host rejects.

    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    if market.is_cancelled {
        return Err(InsightArenaError::MarketAlreadyCancelled);
    }

    let now = env.ledger().timestamp();
    if now >= market.end_time {
        return Err(InsightArenaError::MarketExpired);
    }

    let outcome_valid = market.outcome_options.iter().any(|o| o == chosen_outcome);
    if !outcome_valid {
        return Err(InsightArenaError::InvalidOutcome);
    }

    invite::validate_market_access(env, &market, &predictor)?;

    // Stake bounds must be resolved the same way as every other submission
    // path: per-market non-zero bounds override, zero inherits the global
    // Config window.
    let (min_stake, max_stake) =
        config::resolve_stake_bounds(env, market.min_stake, market.max_stake)?;
    if stake_amount < min_stake {
        return Err(InsightArenaError::StakeTooLow);
    }
    if stake_amount > max_stake {
        return Err(InsightArenaError::StakeTooHigh);
    }

    let commitment_key = DataKey::CommitmentPrediction(market_id, predictor.clone());
    let mut commitment: CommitmentPrediction = env
        .storage()
        .persistent()
        .get(&commitment_key)
        // No commitment exists for this (market, predictor). Reuses
        // PredictionNotFound since the error enum is at its 50-case cap.
        .ok_or(InsightArenaError::PredictionNotFound)?;

    if commitment.revealed {
        return Err(InsightArenaError::AlreadyPredicted);
    }

    // Check reveal window (1 minute minimum for safety)
    if now < commitment.committed_at + 60 {
        // Reveal window has not opened yet. Reuses TimelockNotElapsed since
        // the error enum is at its 50-case cap.
        return Err(InsightArenaError::TimelockNotElapsed);
    }

    // Compute hash of (outcome, amount, salt)
    let mut preimage: soroban_sdk::Vec<soroban_sdk::Val> = soroban_sdk::vec![env];
    preimage.push_back(chosen_outcome.clone().into_val(env));
    preimage.push_back(stake_amount.into_val(env));
    for s in salt.iter() {
        preimage.push_back(s);
    }

    let computed_hash = env.crypto().sha256(&preimage.to_xdr(env)).to_bytes();
    if computed_hash != commitment.commitment_hash {
        // Revealed values do not hash to the stored commitment. Reuses
        // InvalidSignature since the error enum is at its 50-case cap.
        return Err(InsightArenaError::InvalidSignature);
    }

    escrow::lock_stake(env, &predictor, stake_amount)?;

    commitment.revealed = true;
    env.storage()
        .persistent()
        .set(&commitment_key, &commitment);

    market::add_volume(env, stake_amount);

    let prediction = Prediction::new(
        market_id,
        predictor.clone(),
        chosen_outcome.clone(),
        stake_amount,
        now,
    );
    let prediction_key = DataKey::Prediction(market_id, predictor.clone());
    env.storage().persistent().set(&prediction_key, &prediction);
    bump_prediction(env, market_id, &predictor);

    let list_key = DataKey::PredictorList(market_id);
    let mut predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&list_key)
        .unwrap_or_else(|| Vec::new(env));
    predictors.push_back(predictor.clone());
    env.storage().persistent().set(&list_key, &predictors);
    bump_predictor_list(env, market_id);

    let user_markets_key = DataKey::UserMarkets(predictor.clone());
    let mut user_markets: Vec<u64> = env
        .storage()
        .persistent()
        .get(&user_markets_key)
        .unwrap_or_else(|| Vec::new(env));
    if !user_markets.contains(market_id) {
        user_markets.push_back(market_id);
        env.storage()
            .persistent()
            .set(&user_markets_key, &user_markets);
    }
    bump_user_markets(env, &predictor);

    market.total_pool = market
        .total_pool
        .checked_add(stake_amount)
        .ok_or(InsightArenaError::Overflow)?;
    market.participant_count = market
        .participant_count
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;
    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    let user_key = DataKey::User(predictor.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(predictor.clone(), now));

    profile.total_predictions = profile
        .total_predictions
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;
    profile.total_staked = profile
        .total_staked
        .checked_add(stake_amount)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, &predictor);
    season::track_user_profile(env, &predictor);

    emit_reveal_prediction(env, market_id, &predictor, &chosen_outcome, stake_amount);

    Ok(())
}

/// Submit a prediction using transfer_from with a pre-approved allowance.
fn do_submit_prediction_via_allowance(
    env: &Env,
    predictor: Address,
    market_id: u64,
    chosen_outcome: Symbol,
    stake_amount: i128,
) -> Result<(), InsightArenaError> {
    config::ensure_not_paused(env)?;

    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    if market.is_cancelled {
        return Err(InsightArenaError::MarketAlreadyCancelled);
    }

    let now = env.ledger().timestamp();
    if now >= market.end_time {
        return Err(InsightArenaError::MarketExpired);
    }

    let outcome_valid = market.outcome_options.iter().any(|o| o == chosen_outcome);
    if !outcome_valid {
        return Err(InsightArenaError::InvalidOutcome);
    }

    invite::validate_market_access(env, &market, &predictor)?;

    // ── Guard 5 & 6: stake_amount must be within effective [min, max] ─────────
    // Per-market non-zero bounds override the global Config bounds, matching
    // do_submit_prediction.
    let (min_stake, max_stake) =
        config::resolve_stake_bounds(env, market.min_stake, market.max_stake)?;
    if stake_amount < min_stake {
        return Err(InsightArenaError::StakeTooLow);
    }
    if stake_amount > max_stake {
        return Err(InsightArenaError::StakeTooHigh);
    }

    let prediction_key = DataKey::Prediction(market_id, predictor.clone());
    if env.storage().persistent().has(&prediction_key) {
        return Err(InsightArenaError::AlreadyPredicted);
    }

    // ── Guard 7: allowance must cover the full stake before any state is written ──
    // Read the current allowance the predictor has granted to this contract and
    // fail fast with InsufficientFunds if it is smaller than the requested stake.
    // This must come before every state mutation (Prediction record, pool totals,
    // participant count, UserProfile) so that a reverted call leaves no partial
    // state behind. The error enum is at its 50-case XDR cap; InsufficientFunds
    // is the canonical reuse for insufficient-balance/allowance situations (see
    // errors.rs). escrow::lock_stake_via_allowance carries the same check as
    // defense-in-depth, but having it here makes the contract's intent explicit.
    {
        let cfg = config::get_config(env)?;
        let contract = env.current_contract_address();
        let token_client = token::Client::new(env, &cfg.xlm_token);
        if token_client.allowance(&predictor, &contract) < stake_amount {
            return Err(InsightArenaError::InsufficientFunds);
        }
    }

    escrow::lock_stake_via_allowance(env, &predictor, stake_amount)?;

    market::add_volume(env, stake_amount);

    let prediction = Prediction::new_via_allowance(
        market_id,
        predictor.clone(),
        chosen_outcome.clone(),
        stake_amount,
        now,
    );
    env.storage().persistent().set(&prediction_key, &prediction);
    bump_prediction(env, market_id, &predictor);

    let list_key = DataKey::PredictorList(market_id);
    let mut predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&list_key)
        .unwrap_or_else(|| Vec::new(env));
    predictors.push_back(predictor.clone());
    env.storage().persistent().set(&list_key, &predictors);
    bump_predictor_list(env, market_id);

    let user_markets_key = DataKey::UserMarkets(predictor.clone());
    let mut user_markets: Vec<u64> = env
        .storage()
        .persistent()
        .get(&user_markets_key)
        .unwrap_or_else(|| Vec::new(env));
    if !user_markets.contains(market_id) {
        user_markets.push_back(market_id);
        env.storage()
            .persistent()
            .set(&user_markets_key, &user_markets);
    }
    bump_user_markets(env, &predictor);

    market.total_pool = market
        .total_pool
        .checked_add(stake_amount)
        .ok_or(InsightArenaError::Overflow)?;
    market.participant_count = market
        .participant_count
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;
    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    let user_key = DataKey::User(predictor.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(predictor.clone(), now));

    profile.total_predictions = profile
        .total_predictions
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;
    profile.total_staked = profile
        .total_staked
        .checked_add(stake_amount)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, &predictor);
    season::track_user_profile(env, &predictor);

    emit_prediction_submitted_via_allowance(env, market_id, &predictor, &chosen_outcome, stake_amount);

    Ok(())
}

pub fn transfer_prediction(
    env: &Env,
    market_id: u64,
    from: Address,
    to: Address,
    shares: i128,
) -> Result<(), InsightArenaError> {
    // ── Guard 1: platform not paused ─────────────────────────────────────────
    config::ensure_not_paused(env)?;

    // ── Guard 2: sender authorisation ────────────────────────────────────────
    from.require_auth();

    // ── Guard 3: no self-transfer ─────────────────────────────────────────────
    if from == to {
        return Err(InsightArenaError::SelfTransfer);
    }

    // ── Guard 4: shares must be strictly positive ─────────────────────────────
    if shares <= 0 {
        return Err(InsightArenaError::ZeroShareTransfer);
    }

    // ── Guard 5: market must exist ────────────────────────────────────────────
    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    // ── Guard 6: market must still be open (not resolved/cancelled/expired) ───
    if market.is_resolved {
        return Err(InsightArenaError::MarketAlreadyResolved);
    }
    if market.is_cancelled {
        return Err(InsightArenaError::MarketAlreadyCancelled);
    }
    let now = env.ledger().timestamp();
    if now >= market.end_time {
        return Err(InsightArenaError::MarketExpired);
    }

    // ── Guard 7: sender must hold a position on this market ──────────────────
    let from_key = DataKey::Prediction(market_id, from.clone());
    let mut from_prediction: Prediction = env
        .storage()
        .persistent()
        .get(&from_key)
        .ok_or(InsightArenaError::PredictionNotFound)?;

    // ── Guard 8: cannot transfer more than the sender holds ───────────────────
    if shares > from_prediction.stake_amount {
        return Err(InsightArenaError::InvalidInput);
    }

    // ── Guard 9: recipient's existing position (if any) must be compatible ────
    let to_key = DataKey::Prediction(market_id, to.clone());
    let existing_to: Option<Prediction> = env.storage().persistent().get(&to_key);
    if let Some(existing) = &existing_to {
        if existing.chosen_outcome != from_prediction.chosen_outcome {
            return Err(InsightArenaError::AlreadyPredicted);
        }
    }
    let to_is_new_participant = existing_to.is_none();

    let remaining = from_prediction
        .stake_amount
        .checked_sub(shares)
        .ok_or(InsightArenaError::Overflow)?;
    let from_fully_exited = remaining == 0;

    // ── Shrink or delete the sender's position ────────────────────────────────
    if from_fully_exited {
        env.storage().persistent().remove(&from_key);
        remove_predictor_from_list(env, market_id, &from);
        remove_user_market(env, &from, market_id);
    } else {
        from_prediction.stake_amount = remaining;
        env.storage().persistent().set(&from_key, &from_prediction);
        bump_prediction(env, market_id, &from);
    }

    // ── Grow or create the recipient's position ───────────────────────────────
    match existing_to {
        Some(mut to_prediction) => {
            to_prediction.stake_amount = to_prediction
                .stake_amount
                .checked_add(shares)
                .ok_or(InsightArenaError::Overflow)?;
            env.storage().persistent().set(&to_key, &to_prediction);
            bump_prediction(env, market_id, &to);
        }
        None => {
            let to_prediction = Prediction::new(
                market_id,
                to.clone(),
                from_prediction.chosen_outcome.clone(),
                shares,
                now,
            );
            env.storage().persistent().set(&to_key, &to_prediction);
            bump_prediction(env, market_id, &to);
            add_predictor_to_list(env, market_id, &to);
            add_user_market(env, &to, market_id);
        }
    }

    // ── Adjust market.participant_count; total_pool is unchanged ─────────────
    if to_is_new_participant {
        market.participant_count = market
            .participant_count
            .checked_add(1)
            .ok_or(InsightArenaError::Overflow)?;
    }
    if from_fully_exited {
        market.participant_count = market
            .participant_count
            .checked_sub(1)
            .ok_or(InsightArenaError::Overflow)?;
    }
    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    // ── Move the staked amount between the two UserProfiles ──────────────────
    decrease_user_stake(env, &from, shares)?;
    increase_user_stake(env, &to, shares)?;

    emit_prediction_transferred(env, market_id, &from, &to, shares);

    Ok(())
}


/// Return the stored [`Prediction`] for a given `(market_id, predictor)` pair.
///
/// This is a read-only query — no state is mutated. The TTL of the prediction
/// record is extended on every successful read so it remains live while clients
/// are actively querying it.
///
/// # Errors
/// - `PredictionNotFound` — no prediction exists for the supplied key.
pub fn get_prediction(
    env: &Env,
    market_id: u64,
    predictor: Address,
) -> Result<Prediction, InsightArenaError> {
    let key = DataKey::Prediction(market_id, predictor.clone());

    let prediction: Prediction = env
        .storage()
        .persistent()
        .get(&key)
        .or_else(|| env.storage().temporary().get(&key))
        .ok_or(InsightArenaError::PredictionNotFound)?;

    if env.storage().persistent().has(&key) {
        // Before claim, keep full market-lifetime TTL.
        bump_prediction(env, market_id, &predictor);
    } else if env.storage().temporary().has(&key) {
        // After claim, keep short-lived cleanup TTL.
        config::shorten_prediction_ttl_after_claim(env, market_id, &predictor);
    }

    Ok(prediction)
}

/// Check whether `predictor` has already submitted a prediction on
/// `market_id`.
///
/// This is a lightweight boolean check that does **not** load the full
/// `Prediction` struct — it only tests key existence in persistent storage.
/// No state mutations occur.
///
/// # Arguments
/// * `market_id`  — The market to query.
/// * `predictor`  — The address to check.
///
/// # Returns
/// `true` if a prediction exists, `false` otherwise. Never panics.
pub fn has_predicted(env: &Env, market_id: u64, predictor: Address) -> bool {
    env.storage()
        .persistent()
        .has(&DataKey::Prediction(market_id, predictor.clone()))
        || env
            .storage()
            .temporary()
            .has(&DataKey::Prediction(market_id, predictor))
}

/// Return all [`Prediction`] records for a given market.
///
/// Loads the `PredictorList(market_id)` (a `Vec<Address>` of every address
/// that called `submit_prediction` on this market), then fetches each
/// individual `Prediction` record. TTLs are extended for the predictor
/// list and every prediction accessed.
///
/// Returns an empty `Vec` if the market has no predictions or does not
/// exist.
///
/// # Arguments
/// * `market_id` — The market whose predictions to list.
pub fn list_market_predictions(env: &Env, market_id: u64) -> Vec<Prediction> {
    let list_key = DataKey::PredictorList(market_id);

    let predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&list_key)
        .unwrap_or_else(|| Vec::new(env));

    if predictors.is_empty() {
        return Vec::new(env);
    }

    // Extend TTL for the predictor list itself.
    bump_predictor_list(env, market_id);

    let mut results: Vec<Prediction> = Vec::new(env);

    for predictor in predictors.iter() {
        let pred_key = DataKey::Prediction(market_id, predictor.clone());
        if let Some(prediction) = env
            .storage()
            .persistent()
            .get::<DataKey, Prediction>(&pred_key)
        {
            bump_prediction(env, market_id, &predictor);
            results.push_back(prediction);
        }
    }

    results
}

/// Claim the payout for a previously submitted winning prediction.
///
/// Returns the net payout amount transferred to the predictor.
///
/// # Value Conservation
/// Payouts are calculated to ensure that the sum of all payouts plus fees
/// equals the market's total pool within a rounding tolerance of ±N stroops,
/// where N is the number of winners. This tolerance arises from integer
/// division when computing proportional shares.
pub fn claim_payout(
    env: &Env,
    predictor: Address,
    market_id: u64,
) -> Result<i128, InsightArenaError> {
    config::ensure_not_paused(env)?;
    predictor.require_auth();

    let market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    if !market.is_resolved {
        return Err(InsightArenaError::MarketNotResolved);
    }

    // Payouts are paused while a dispute against the resolution is open.
    config::ensure_payouts_unlocked(env, market_id)?;

    let resolved_outcome = market
        .resolved_outcome
        .clone()
        .ok_or(InsightArenaError::MarketNotResolved)?;

    let prediction_key = DataKey::Prediction(market_id, predictor.clone());
    let mut prediction: Prediction = env
        .storage()
        .persistent()
        .get(&prediction_key)
        .or_else(|| env.storage().temporary().get(&prediction_key))
        .ok_or(InsightArenaError::PredictionNotFound)?;

    if prediction.payout_claimed {
        return Err(InsightArenaError::PayoutAlreadyClaimed);
    }

    if prediction.chosen_outcome != resolved_outcome {
        return Err(InsightArenaError::InvalidOutcome);
    }

    let predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&DataKey::PredictorList(market_id))
        .unwrap_or_else(|| Vec::new(env));

    // Calculate winning pool with checked arithmetic
    let mut winning_pool: i128 = 0;
    for address in predictors.iter() {
        let key = DataKey::Prediction(market_id, address.clone());
        if let Some(item) = env
            .storage()
            .persistent()
            .get::<DataKey, Prediction>(&key)
            .or_else(|| env.storage().temporary().get::<DataKey, Prediction>(&key))
        {
            if item.chosen_outcome == resolved_outcome {
                winning_pool = winning_pool
                    .checked_add(item.stake_amount)
                    .ok_or(InsightArenaError::Overflow)?;
            }
        }
    }

    if winning_pool <= 0 {
        return Err(InsightArenaError::EscrowEmpty);
    }

    // Calculate loser pool with checked arithmetic
    let loser_pool = market
        .total_pool
        .checked_sub(winning_pool)
        .ok_or(InsightArenaError::Overflow)?;

    let cfg = config::get_config(env)?;

    // Use the value-conserving payout breakdown function
    let (net_payout, protocol_fee, creator_fee) = compute_payout_breakdown(
        prediction.stake_amount,
        winning_pool,
        loser_pool,
        cfg.protocol_fee_bps,
        market.creator_fee_bps,
    )?;

    prediction.payout_claimed = true;
    prediction.payout_amount = net_payout;
    env.storage().persistent().remove(&prediction_key);
    env.storage().temporary().set(&prediction_key, &prediction);
    config::shorten_prediction_ttl_after_claim(env, market_id, &predictor);

    if net_payout > 0 {
        escrow::release_payout(env, &predictor, net_payout)?;
    }
    if protocol_fee > 0 {
        escrow::add_to_treasury_balance(env, protocol_fee);
    }
    if creator_fee > 0 {
        escrow::refund(env, &market.creator, creator_fee)?;
    }

    let user_key = DataKey::User(predictor.clone());
    let mut profile: UserProfile = env
        .storage()
        .persistent()
        .get(&user_key)
        .unwrap_or_else(|| UserProfile::new(predictor.clone(), env.ledger().timestamp()));

    profile.total_winnings = profile
        .total_winnings
        .checked_add(net_payout)
        .ok_or(InsightArenaError::Overflow)?;

    profile.correct_predictions = profile
        .correct_predictions
        .checked_add(1)
        .ok_or(InsightArenaError::Overflow)?;

    let points = season::calculate_points(
        prediction.stake_amount,
        profile.correct_predictions,
        profile.total_predictions,
    );
    profile.season_points = profile
        .season_points
        .checked_add(points)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage().persistent().set(&user_key, &profile);
    bump_user(env, &predictor);
    season::track_user_profile(env, &predictor);

    emit_payout_claimed(
        env,
        market_id,
        &predictor,
        net_payout,
        protocol_fee,
        creator_fee,
    );

    Ok(net_payout)
}

/// Batch distribute payouts for all unclaimed winning predictions in a resolved
/// market. Callable only by admin or oracle.
///
/// Iterates the market's predictor list and pays every winning prediction that
/// has not been claimed yet. Losing predictions, predictions already claimed
/// (individually via `claim_payout` or by a previous batch), and duplicate
/// list entries are skipped without aborting the batch. Payout amounts are
/// identical to what `claim_payout` would pay: the winning pool is computed
/// over every winning stake — including already-claimed ones, whose records
/// live in temporary storage — so entitlements do not depend on claim order,
/// and each unique address is counted once.
///
/// At most 25 payouts are processed per invocation; call again to continue.
///
/// Returns the number of payouts processed in this invocation.
pub fn batch_distribute_payouts(
    env: &Env,
    caller: Address,
    market_id: u64,
) -> Result<u32, InsightArenaError> {
    config::ensure_not_paused(env)?;
    caller.require_auth();

    let cfg = config::get_config(env)?;
    if caller != cfg.admin && caller != cfg.oracle_address {
        return Err(InsightArenaError::Unauthorized);
    }

    let market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    if !market.is_resolved {
        return Err(InsightArenaError::MarketNotResolved);
    }

    // Payouts are paused while a dispute against the resolution is open.
    config::ensure_payouts_unlocked(env, market_id)?;

    let resolved_outcome = market
        .resolved_outcome
        .clone()
        .ok_or(InsightArenaError::MarketNotResolved)?;

    // Read the predictor list directly rather than via list_market_predictions:
    // claimed predictions move to temporary storage, and the pool math below
    // must see them (exactly as claim_payout does) or an already-claimed
    // winning stake would be miscounted as loser pool and inflate the
    // remaining winners' payouts.
    let predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&DataKey::PredictorList(market_id))
        .unwrap_or_else(|| Vec::new(env));

    if predictors.is_empty() {
        emit_batch_payout_complete(env, market_id, &caller, 0);
        return Ok(0);
    }
    bump_predictor_list(env, market_id);

    // Each unique address contributes its winning stake exactly once, no
    // matter how many times it appears in the list.
    let mut seen: Map<Address, bool> = Map::new(env);
    let mut winning_pool: i128 = 0;
    for address in predictors.iter() {
        if seen.contains_key(address.clone()) {
            continue;
        }
        seen.set(address.clone(), true);

        let key = DataKey::Prediction(market_id, address.clone());
        if let Some(item) = env
            .storage()
            .persistent()
            .get::<DataKey, Prediction>(&key)
            .or_else(|| env.storage().temporary().get::<DataKey, Prediction>(&key))
        {
            if item.chosen_outcome == resolved_outcome {
                winning_pool = winning_pool
                    .checked_add(item.stake_amount)
                    .ok_or(InsightArenaError::Overflow)?;
            }
        }
    }

    if winning_pool <= 0 {
        emit_batch_payout_complete(env, market_id, &caller, 0);
        return Ok(0);
    }

    let loser_pool = market
        .total_pool
        .checked_sub(winning_pool)
        .ok_or(InsightArenaError::Overflow)?;

    const MAX_BATCH_PAYOUTS: u32 = 25;
    let mut processed: u32 = 0;

    for address in predictors.iter() {
        if processed >= MAX_BATCH_PAYOUTS {
            break;
        }

        let prediction_key = DataKey::Prediction(market_id, address.clone());
        // Claimed predictions live in temporary storage; loading from both
        // stores lets the payout_claimed flag skip them (and any duplicate
        // list entry) instead of aborting the batch. A missing record is
        // skipped rather than treated as fatal.
        let stored: Option<Prediction> = env
            .storage()
            .persistent()
            .get(&prediction_key)
            .or_else(|| env.storage().temporary().get(&prediction_key));
        let mut stored_prediction = match stored {
            Some(prediction) => prediction,
            None => continue,
        };

        if stored_prediction.chosen_outcome != resolved_outcome || stored_prediction.payout_claimed
        {
            continue;
        }

        let (net_payout, protocol_fee, creator_fee) = compute_payout_breakdown(
            stored_prediction.stake_amount,
            winning_pool,
            loser_pool,
            cfg.protocol_fee_bps,
            market.creator_fee_bps,
        )?;

        stored_prediction.payout_claimed = true;
        stored_prediction.payout_amount = net_payout;
        env.storage().persistent().remove(&prediction_key);
        env.storage()
            .temporary()
            .set(&prediction_key, &stored_prediction);
        config::shorten_prediction_ttl_after_claim(env, market_id, &stored_prediction.predictor);

        if net_payout > 0 {
            escrow::release_payout(env, &stored_prediction.predictor, net_payout)?;
        }
        if protocol_fee > 0 {
            escrow::add_to_treasury_balance(env, protocol_fee);
        }
        if creator_fee > 0 {
            escrow::refund(env, &market.creator, creator_fee)?;
        }

        apply_winner_payout(
            env,
            &stored_prediction.predictor,
            net_payout,
            stored_prediction.stake_amount,
        )?;

        processed = processed
            .checked_add(1)
            .ok_or(InsightArenaError::Overflow)?;
    }

    escrow::assert_escrow_solvent(env)?;

    emit_batch_payout_complete(env, market_id, &caller, processed);

    Ok(processed)
}

// ── Cancellation refund (pull pattern) ───────────────────────────────────────

/// Emit one refund event per individual claim, matching the emit_* style used
/// elsewhere in this module.
fn emit_refund_claimed(env: &Env, market_id: u64, predictor: &Address, amount: i128) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("refndcld")),
        (market_id, predictor.clone(), amount),
    );
}

/// Claim a cancellation refund for a staked prediction on a cancelled market.
///
/// This implements a **pull** pattern: each participant calls this function
/// independently to withdraw their own stake. The function is O(1) — it
/// touches only the caller's records and does not iterate any participant list.
///
/// Accounting guarantee: because no fees are deducted before resolution, the
/// full `stake_amount` is still held in escrow at cancellation time. Each
/// participant therefore receives exactly what they deposited, and the sum of
/// all individual refunds equals `market.total_pool` — the total held in
/// escrow for that market.
///
/// # Validation order
/// 1. Platform not paused
/// 2. Market exists
/// 3. Market is cancelled (`is_cancelled == true`)
/// 4. Caller has an unclaimed prediction for this market (`NotAParticipant`)
/// 5. Refund has not already been claimed (`RefundAlreadyClaimed`)
///
/// # On success
/// - `stake_amount` is transferred from escrow to `predictor` via
///   `escrow::refund`.
/// - The prediction record is moved from persistent to temporary storage,
///   preventing any second claim (same tombstone pattern as `claim_payout`).
/// - A `RefundClaimed` event is emitted carrying
///   `(market_id, predictor, amount)`.
///
/// # Returns
/// The refund amount in stroops (equal to the original `stake_amount`).
pub fn claim_cancel_refund(
    env: &Env,
    predictor: Address,
    market_id: u64,
) -> Result<i128, InsightArenaError> {
    // ── Guard 1: platform not paused ─────────────────────────────────────────
    config::ensure_not_paused(env)?;

    // Require the caller's authorisation before reading any state so the
    // auth check can never be bypassed by an early error return.
    predictor.require_auth();

    // ── Guard 2: market must exist ────────────────────────────────────────────
    let market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    // ── Guard 3: market must be cancelled ─────────────────────────────────────
    if !market.is_cancelled {
        return Err(InsightArenaError::MarketNotCancelled);
    }

    // ── Guard 4: caller must have a prediction record ─────────────────────────
    // Presence in persistent storage means the refund has not yet been claimed.
    // After a successful claim the record is moved to temporary storage (tombstone),
    // exactly mirroring what claim_payout does — so the same "is it in persistent?"
    // check doubles as the double-claim guard with no new storage keys required.
    let prediction_key = DataKey::Prediction(market_id, predictor.clone());

    // Check temporary storage first: if the record is there it was already processed.
    if env.storage().temporary().has(&prediction_key) {
        return Err(InsightArenaError::RefundAlreadyClaimed);
    }

    let prediction: Prediction = env
        .storage()
        .persistent()
        .get(&prediction_key)
        .ok_or(InsightArenaError::NotAParticipant)?;

    if prediction.payout_claimed {
        return Err(InsightArenaError::RefundAlreadyClaimed);
    }

    if prediction.stake_amount <= 0 {
        return Err(InsightArenaError::NotAParticipant);
    }

    let refund_amount = prediction.stake_amount;

    // ── Checks-Effects-Interactions: move record to temporary before transfer ─
    // Removing from persistent and writing a tombstone to temporary makes the
    // double-claim guard above fire on any subsequent call, even if the transfer
    // below were somehow to revert (it cannot in Soroban, but the pattern is
    // correct regardless).
    let mut tombstone = prediction.clone();
    tombstone.payout_claimed = true; // reuse flag to signal "refund claimed"
    env.storage().persistent().remove(&prediction_key);
    env.storage().temporary().set(&prediction_key, &tombstone);
    config::shorten_prediction_ttl_after_claim(env, market_id, &predictor);

    // ── Transfer stake from escrow back to predictor ──────────────────────────
    escrow::refund(env, &predictor, refund_amount)?;

    // ── Emit one RefundClaimed event for this individual claim ────────────────
    emit_refund_claimed(env, market_id, &predictor, refund_amount);

    Ok(refund_amount)
}

/// Withdraw part of an open position before market lock time.
///
/// # Validation
/// - Platform must not be paused
/// - Market must exist and be open (not resolved/cancelled/expired)
/// - Current time must be before market.end_time (lock time)
/// - Predictor must have an active stake in this market
/// - Withdrawal amount must be strictly positive and not exceed the stake
///
/// # Effects
/// 1. Calculate early-exit fee (bps from Config)
/// 2. Deduct fee from withdrawal (refunded = withdrawal - fee)
/// 3. Reduce predictor's stake and market's total_pool by exact withdrawn amount
/// 4. Distribute fee to remaining participants pro-rata
/// 5. Release refunded amount to predictor via escrow
/// 6. Remove predictor from market if stake reaches zero
/// 7. Update UserProfile stats
///
/// # Returns
/// - `withdrawal_amount`: amount to be released to predictor (fee already deducted)
/// - `fee_amount`: fee retained and distributed to other participants
pub fn withdraw_position(
    env: &Env,
    predictor: Address,
    market_id: u64,
    withdrawal_amount: i128,
) -> Result<(i128, i128), InsightArenaError> {
    // ── Guard 1: platform not paused ─────────────────────────────────────────
    config::ensure_not_paused(env)?;

    // ── Guard 2: predictor authorisation ─────────────────────────────────────
    predictor.require_auth();

    // ── Guard 3: withdrawal amount must be strictly positive ───────────────────
    if withdrawal_amount <= 0 {
        return Err(InsightArenaError::ZeroShareTransfer); // Reused: amount must be positive
    }

    // ── Guard 4: market must exist ────────────────────────────────────────────
    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    // ── Guard 5: market must still be open (not resolved/cancelled/expired) ───
    if market.is_resolved {
        return Err(InsightArenaError::MarketAlreadyResolved);
    }
    if market.is_cancelled {
        return Err(InsightArenaError::MarketAlreadyCancelled);
    }
    let now = env.ledger().timestamp();
    if now >= market.end_time {
        // Market is locked; no more early withdrawals allowed
        return Err(InsightArenaError::MarketExpired); // Reused: lock time passed
    }

    // ── Guard 6: predictor must hold a position on this market ────────────────
    let prediction_key = DataKey::Prediction(market_id, predictor.clone());
    let mut prediction: Prediction = env
        .storage()
        .persistent()
        .get(&prediction_key)
        .ok_or(InsightArenaError::PredictionNotFound)?;

    // ── Guard 7: cannot withdraw more than the predictor holds ────────────────
    if withdrawal_amount > prediction.stake_amount {
        return Err(InsightArenaError::InvalidInput); // Reused: withdrawal exceeds stake
    }

    // ── Calculate early-exit fee ──────────────────────────────────────────────
    let cfg = config::get_config(env)?;
    let fee_amount = withdrawal_amount
        .checked_mul(cfg.early_exit_fee_bps as i128)
        .ok_or(InsightArenaError::Overflow)?
        .checked_div(10_000)
        .ok_or(InsightArenaError::Overflow)?;

    let refund_amount = withdrawal_amount
        .checked_sub(fee_amount)
        .ok_or(InsightArenaError::Overflow)?;

    // ── Update market state: reduce total_pool by exactly the withdrawn amount –
    market.total_pool = market
        .total_pool
        .checked_sub(withdrawal_amount)
        .ok_or(InsightArenaError::Overflow)?;

    // ── Reduce the predictor's stake ──────────────────────────────────────────
    let remaining_stake = prediction
        .stake_amount
        .checked_sub(withdrawal_amount)
        .ok_or(InsightArenaError::Overflow)?;

    let is_full_exit = remaining_stake == 0;

    if is_full_exit {
        // Predictor is exiting completely; remove from tracking
        market.participant_count = market
            .participant_count
            .checked_sub(1)
            .ok_or(InsightArenaError::Overflow)?;
        env.storage().persistent().remove(&prediction_key);
        remove_predictor_from_list(env, market_id, &predictor);
        remove_user_market(env, &predictor, market_id);
    } else {
        // Partial withdrawal; update and persist
        prediction.stake_amount = remaining_stake;
        env.storage().persistent().set(&prediction_key, &prediction);
        bump_prediction(env, market_id, &predictor);
    }

    // ── Persist updated market ────────────────────────────────────────────────
    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    // ── Distribute fee to remaining participants pro-rata ────────────────────
    // Fee is conserved: distributed = deducted. The withdrawing predictor's own
    // (already-reduced) stake must be excluded from both the recipient set and
    // the pro-rata denominator — otherwise a partial withdrawal would credit
    // part of the fee straight back to the payer, inflating their tracked
    // stake_amount above their true remaining balance.
    let pool_excluding_withdrawer = market
        .total_pool
        .checked_sub(if is_full_exit { 0 } else { remaining_stake })
        .ok_or(InsightArenaError::Overflow)?;
    if fee_amount > 0 && pool_excluding_withdrawer > 0 {
        distribute_early_exit_fee_to_participants(
            env,
            market_id,
            &predictor,
            fee_amount,
            pool_excluding_withdrawer,
        )?;
    }

    // ── Release refund to predictor via escrow ───────────────────────────────
    if refund_amount > 0 {
        escrow::release_payout(env, &predictor, refund_amount)?;
    }

    // ── Update user profile stats ────────────────────────────────────────────
    decrease_user_stake(env, &predictor, withdrawal_amount)?;

    // ── Emit withdrawal event ────────────────────────────────────────────────
    emit_partial_withdrawal(env, market_id, &predictor, withdrawal_amount, fee_amount, refund_amount);

    Ok((refund_amount, fee_amount))
}

/// Distribute early-exit fee to remaining participants pro-rata by stake.
///
/// For each remaining predictor in the market *other than the one who just
/// withdrew*, award fee_share = fee * (their_stake / total_remaining_pool).
/// This is done by iterating through all predictors and accumulating their
/// shares. `withdrawing_predictor` is always skipped: they are the one paying
/// the fee, so `total_remaining_pool` must already exclude their stake (see
/// caller) or the fee would be partially refunded to the payer.
fn distribute_early_exit_fee_to_participants(
    env: &Env,
    market_id: u64,
    withdrawing_predictor: &Address,
    total_fee: i128,
    total_remaining_pool: i128,
) -> Result<(), InsightArenaError> {
    if total_remaining_pool <= 0 {
        return Ok(()); // No remaining participants or pool is empty
    }

    let predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&DataKey::PredictorList(market_id))
        .unwrap_or_else(|| Vec::new(env));

    let mut accumulated_fees: i128 = 0;
    let mut index: u32 = 0;

    while index < predictors.len() {
        if let Some(addr) = predictors.get(index) {
            if &addr == withdrawing_predictor {
                index += 1;
                continue;
            }
            let pred_key = DataKey::Prediction(market_id, addr.clone());
            if let Some(pred) = env.storage().persistent().get::<DataKey, Prediction>(&pred_key) {
                // Calculate this participant's share of the fee
                let fee_share = total_fee
                    .checked_mul(pred.stake_amount)
                    .ok_or(InsightArenaError::Overflow)?
                    .checked_div(total_remaining_pool)
                    .ok_or(InsightArenaError::Overflow)?;

                if fee_share > 0 {
                    accumulated_fees = accumulated_fees
                        .checked_add(fee_share)
                        .ok_or(InsightArenaError::Overflow)?;

                    // Award the fee as additional stake (credited to their position)
                    let mut updated_pred = pred.clone();
                    updated_pred.stake_amount = updated_pred
                        .stake_amount
                        .checked_add(fee_share)
                        .ok_or(InsightArenaError::Overflow)?;
                    env.storage().persistent().set(&pred_key, &updated_pred);
                    bump_prediction(env, market_id, &addr);
                }
            }
        }
        index += 1;
    }

    // Update market total_pool to reflect the fee redistribution
    // (fees enter the pool from remaining participants' perspective)
    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    market.total_pool = market
        .total_pool
        .checked_add(accumulated_fees)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    Ok(())
}

fn emit_partial_withdrawal(
    env: &Env,
    market_id: u64,
    predictor: &Address,
    withdrawal_amount: i128,
    fee_amount: i128,
    refund_amount: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("exit")),
        (
            market_id,
            predictor.clone(),
            withdrawal_amount,
            fee_amount,
            refund_amount,
        ),
    );
}

/// View the early-exit fee that would apply to a given withdrawal amount.
pub fn get_early_exit_fee_estimate(
    env: &Env,
    withdrawal_amount: i128,
) -> Result<(i128, i128), InsightArenaError> {
    if withdrawal_amount <= 0 {
        return Err(InsightArenaError::ZeroShareTransfer); // Reused: amount must be positive
    }

    let fee_bps = config::get_early_exit_fee_bps(env)?;
    let fee_amount = withdrawal_amount
        .checked_mul(fee_bps as i128)
        .ok_or(InsightArenaError::Overflow)?
        .checked_div(10_000)
        .ok_or(InsightArenaError::Overflow)?;

    let refund_amount = withdrawal_amount
        .checked_sub(fee_amount)
        .ok_or(InsightArenaError::Overflow)?;

    Ok((refund_amount, fee_amount))
}


/// caller) or the fee would be partially refunded to the payer.
fn distribute_early_exit_fee_to_participants(
    env: &Env,
    market_id: u64,
    withdrawing_predictor: &Address,
    total_fee: i128,
    total_remaining_pool: i128,
) -> Result<(), InsightArenaError> {
    if total_remaining_pool <= 0 {
        return Ok(()); // No remaining participants or pool is empty
    }

    let predictors: Vec<Address> = env
        .storage()
        .persistent()
        .get(&DataKey::PredictorList(market_id))
        .unwrap_or_else(|| Vec::new(env));

    let mut accumulated_fees: i128 = 0;
    let mut index: u32 = 0;

    while index < predictors.len() {
        if let Some(addr) = predictors.get(index) {
            if &addr == withdrawing_predictor {
                index += 1;
                continue;
            }
            let pred_key = DataKey::Prediction(market_id, addr.clone());
            if let Some(pred) = env.storage().persistent().get::<DataKey, Prediction>(&pred_key) {
                // Calculate this participant's share of the fee
                let fee_share = total_fee
                    .checked_mul(pred.stake_amount)
                    .ok_or(InsightArenaError::Overflow)?
                    .checked_div(total_remaining_pool)
                    .ok_or(InsightArenaError::Overflow)?;

                if fee_share > 0 {
                    accumulated_fees = accumulated_fees
                        .checked_add(fee_share)
                        .ok_or(InsightArenaError::Overflow)?;

                    // Award the fee as additional stake (credited to their position)
                    let mut updated_pred = pred.clone();
                    updated_pred.stake_amount = updated_pred
                        .stake_amount
                        .checked_add(fee_share)
                        .ok_or(InsightArenaError::Overflow)?;
                    env.storage().persistent().set(&pred_key, &updated_pred);
                    bump_prediction(env, market_id, &addr);
                }
            }
        }
        index += 1;
    }

    // Update market total_pool to reflect the fee redistribution
    // (fees enter the pool from remaining participants' perspective)
    let mut market: Market = env
        .storage()
        .persistent()
        .get(&DataKey::Market(market_id))
        .ok_or(InsightArenaError::MarketNotFound)?;

    market.total_pool = market
        .total_pool
        .checked_add(accumulated_fees)
        .ok_or(InsightArenaError::Overflow)?;

    env.storage()
        .persistent()
        .set(&DataKey::Market(market_id), &market);
    bump_market(env, market_id);

    Ok(())
}

fn emit_partial_withdrawal(
    env: &Env,
    market_id: u64,
    predictor: &Address,
    withdrawal_amount: i128,
    fee_amount: i128,
    refund_amount: i128,
) {
    env.events().publish(
        (symbol_short!("pred"), symbol_short!("exit")),
        (
            market_id,
            predictor.clone(),
            withdrawal_amount,
            fee_amount,
            refund_amount,
        ),
    );
}

/// View the early-exit fee that would apply to a given withdrawal amount.
pub fn get_early_exit_fee_estimate(
    env: &Env,
    withdrawal_amount: i128,
) -> Result<(i128, i128), InsightArenaError> {
    if withdrawal_amount <= 0 {
        return Err(InsightArenaError::ZeroShareTransfer); // Reused: amount must be positive
    }

    let fee_bps = config::get_early_exit_fee_bps(env)?;
    let fee_amount = withdrawal_amount
        .checked_mul(fee_bps as i128)
        .ok_or(InsightArenaError::Overflow)?
        .checked_div(10_000)
        .ok_or(InsightArenaError::Overflow)?;

    let refund_amount = withdrawal_amount
        .checked_sub(fee_amount)
        .ok_or(InsightArenaError::Overflow)?;

    Ok((refund_amount, fee_amount))
}
