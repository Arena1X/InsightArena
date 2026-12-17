use soroban_sdk::{Address, Env, Map, Symbol, Vec};

use crate::admin;
use crate::leaderboard;
use crate::storage::{self, StorageError};
use crate::storage_types::{
    Event, Match, MatchResult, MatchResultSubmission, OracleSubmission, PendingMatchResult,
    DEFAULT_ORACLE_WEIGHT, MAX_ORACLE_WEIGHT, MIN_ORACLE_CONSENSUS_THRESHOLD,
};

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum OracleError {
    /// Contract is paused; no operations allowed.
    Paused = 1,
    /// No event found for the given event_id.
    EventNotFound = 2,
    /// Event has been cancelled and cannot be processed.
    #[allow(dead_code)]
    EventCancelled = 3,
    /// Not all matches in the event have been resolved yet.
    #[allow(dead_code)]
    MatchesNotComplete = 4,
    /// No creation fee has been set (should not happen after init).
    #[allow(dead_code)]
    CreationFeeNotSet = 5,
    /// Arithmetic overflow occurred during calculation.
    Overflow = 6,
    /// Caller is not the authorized AI agent. (#810)
    Unauthorized = 7,
    /// No match found for the given match_id. (#810)
    MatchNotFound = 8,
    /// A result has already been submitted for this match. (#810)
    ResultAlreadySubmitted = 9,
    /// The match has not started yet (current time < match_time). (#810)
    MatchNotStarted = 10,
    /// Caller is not a configured oracle source. (#1347)
    NotAnOracleSource = 11,
    /// This source has already submitted a value for this match. (#1347)
    DuplicateOracleSubmission = 12,
    /// Fewer sources have reported than the configured minimum. (#1347)
    InsufficientOracleSources = 13,
    /// The oracle-source configuration is invalid: zero sources, a threshold
    /// of zero or greater than the source count, or a duplicate source
    /// address. (#1347)
    InvalidOracleConfig = 14,
    /// This source has already proposed a scoreline for this match's
    /// consensus round (#1698).
    DuplicateResultProposal = 15,
    /// A result is already staged for this match, awaiting M-of-N verifier
    /// sign-off (#1515). A match can have at most one pending result at a
    /// time; wait for it to be verified (or admin-corrected) before
    /// resubmitting.
    ResultPendingVerification = 16,
    /// The event's submission deadline has passed (current time > deadline). (#2010)
    SubmissionDeadlinePassed = 17,
    /// The requested per-event consensus threshold is outside the allowed
    /// range `MIN_ORACLE_CONSENSUS_THRESHOLD..=total_weight`. (#2202,
    /// #weighted-oracle)
    InvalidConsensusThreshold = 18,
    /// The oracle stake-weight configuration is invalid: the `sources` and
    /// `weights` lists differ in length, a weight is `0` or exceeds
    /// [`MAX_ORACLE_WEIGHT`], or `sources` contains a duplicate address.
    /// (#weighted-oracle)
    InvalidOracleWeight = 19,
}

impl From<StorageError> for OracleError {
    fn from(_: StorageError) -> Self {
        OracleError::EventNotFound
    }
}

// ---------------------------------------------------------------------------
// Event emission
// ---------------------------------------------------------------------------

fn emit_match_result_submitted(
    env: &Env,
    match_id: u64,
    winning_team: &Symbol,
    submitted_by: &Address,
) {
    env.events().publish(
        (
            Symbol::new(env, "match"),
            Symbol::new(env, "result_submitted"),
        ),
        (match_id, winning_team.clone(), submitted_by.clone()),
    );
}

fn emit_match_result_pending(env: &Env, match_id: u64, submitted_by: &Address) {
    env.events().publish(
        (
            Symbol::new(env, "match"),
            Symbol::new(env, "result_pending"),
        ),
        (match_id, submitted_by.clone()),
    );
}

fn emit_oracle_sources_configured(env: &Env, source_count: u32, min_sources: u32) {
    env.events().publish(
        (Symbol::new(env, "oracle"), Symbol::new(env, "sources_set")),
        (source_count, min_sources),
    );
}

fn emit_oracle_weights_configured(env: &Env, source_count: u32) {
    env.events().publish(
        (Symbol::new(env, "oracle"), Symbol::new(env, "weights_set")),
        source_count,
    );
}

fn emit_consensus_threshold_set(env: &Env, event_id: u64, threshold: u32) {
    env.events().publish(
        (
            Symbol::new(env, "oracle"),
            Symbol::new(env, "threshold_set"),
        ),
        (event_id, threshold),
    );
}

fn emit_oracle_value_submitted(env: &Env, match_id: u64, source: &Address, value: i128) {
    env.events().publish(
        (
            Symbol::new(env, "oracle"),
            Symbol::new(env, "value_submitted"),
        ),
        (match_id, source.clone(), value),
    );
}

// ---------------------------------------------------------------------------
// submit_match_result (#810, #966)
// ---------------------------------------------------------------------------

/// Submit a match result as the authorized AI oracle agent (#810, #966).
///
/// This is the core oracle function that resolves a match and grades every
/// prediction made for it. Accepts a final scoreline and derives the 1X2 result.
///
/// # M-of-N verifier threshold (#1515)
/// When `admin::get_verifier_threshold` is `0` (never configured — the
/// default), this call finalizes the result immediately, exactly as before:
/// legacy behaviour is fully preserved for events that never opt into
/// multi-sig verification.
///
/// When a threshold is configured (`> 0`), the submitted scoreline is instead
/// **staged** as a [`crate::storage_types::PendingMatchResult`] and does
/// *not* finalize here — `result_submitted` stays `false`, no predictions are
/// graded. It only becomes final once `threshold` distinct configured
/// verifier signers have called `verification::submit_match_verification`
/// for this match.
///
/// # Flow
/// 1. Require caller authorization.
/// 2. Reject if the contract is paused.
/// 3. Reject if the caller is not the stored AI agent address.
/// 4. Retrieve the match and verify it exists.
/// 5. Verify a result has not already been submitted.
/// 6. Verify the match has started (`now >= match_time`).
/// 7. Verify the event submission deadline has not passed (`now <= event.end_time`).
///    Submissions at `now == deadline` are accepted (inclusive boundary rule).
/// 8. If no verifier threshold is configured, finalize immediately (record
///    the result, grade predictions, recompute standings, emit). Otherwise,
///    stage the scoreline pending verifier sign-off and emit a
///    `("match", "result_pending")` event.
///
/// # Errors
/// * [`OracleError::Paused`] — the contract is paused.
/// * [`OracleError::Unauthorized`] — caller is not the AI agent.
/// * [`OracleError::MatchNotFound`] — no match with the given id.
/// * [`OracleError::EventNotFound`] — event associated with the match was not found.
/// * [`OracleError::ResultAlreadySubmitted`] — result already recorded.
/// * [`OracleError::MatchNotStarted`] — match has not started yet.
/// * [`OracleError::SubmissionDeadlinePassed`] — current ledger timestamp is past
///   the event's submission deadline (`now > event.end_time`).
/// * [`OracleError::ResultPendingVerification`] — a result is already staged
///   for this match awaiting verifier sign-off.
pub fn submit_match_result(
    env: &Env,
    caller: Address,
    match_id: u64,
    home_score: u32,
    away_score: u32,
) -> Result<(), OracleError> {
    caller.require_auth();

    // 1. Contract must not be paused.
    if admin::is_paused(env) {
        return Err(OracleError::Paused);
    }

    // 2. Caller must be the authorized AI agent.
    let ai_agent = admin::get_ai_agent(env).ok_or(OracleError::Unauthorized)?;
    if caller != ai_agent {
        return Err(OracleError::Unauthorized);
    }

    // 3. Match must exist.
    let match_record: Match =
        storage::get_match(env, match_id).map_err(|_| OracleError::MatchNotFound)?;

    // 4. Result must not already be submitted.
    if match_record.result_submitted {
        return Err(OracleError::ResultAlreadySubmitted);
    }

    // 5. Match must have started.
    let now = env.ledger().timestamp();
    if now < match_record.match_time {
        return Err(OracleError::MatchNotStarted);
    }

    // 6. Enforce event submission deadline (#2010).
    // Submissions made after the event's submission deadline (`event.end_time`)
    // are rejected. A submission exactly at the boundary (`now == deadline`)
    // is accepted (inclusive: `now <= deadline`).
    let event: Event = storage::get_event(env, match_record.event_id)
        .map_err(|_| OracleError::EventNotFound)?;
    if now > event.submission_deadline() {
        return Err(OracleError::SubmissionDeadlinePassed);
    }

    // 7. No verifier threshold configured: legacy single-oracle finalization.
    let threshold = admin::get_verifier_threshold(env);
    if threshold == 0 {
        return finalize_match_result(
            env,
            match_record,
            match_id,
            caller,
            home_score,
            away_score,
            now,
        );
    }

    // 7. Threshold configured: stage the result pending M-of-N verifier
    // sign-off rather than finalizing here.
    if storage::get_pending_match_result(env, match_id).is_some() {
        return Err(OracleError::ResultPendingVerification);
    }

    storage::set_pending_match_result(
        env,
        &PendingMatchResult {
            match_id,
            home_score,
            away_score,
            submitted_by: caller.clone(),
            submitted_at: now,
        },
    );
    emit_match_result_pending(env, match_id, &caller);

    Ok(())
}

/// Shared finalization path for a match's winning result: records the
/// scoreline, grades every prediction for the match, recomputes the event's
/// weighted standings, and emits the result event.
///
/// Used by [`submit_match_result`] (single AI-agent oracle, threshold == 0),
/// [`propose_match_result`]'s consensus path (#1698), and
/// `verification::submit_match_verification` (#1515) once a result is ready
/// to be locked in — the three paths differ only in *how* the result was
/// authorized, not in what happens once it is. `pub(crate)` so the
/// verification module can call it once the configured M-of-N signer
/// threshold is reached for a staged [`crate::storage_types::PendingMatchResult`].
pub(crate) fn finalize_match_result(
    env: &Env,
    mut match_record: Match,
    match_id: u64,
    submitted_by: Address,
    home_score: u32,
    away_score: u32,
    now: u64,
) -> Result<(), OracleError> {
    let result = MatchResult::from_scores(home_score, away_score);
    match_record
        .submit_result(result.clone(), submitted_by.clone(), now)
        .map_err(|_| OracleError::ResultAlreadySubmitted)?;

    match_record.home_score = Some(home_score);
    match_record.away_score = Some(away_score);
    storage::set_match(env, match_id, &match_record);

    // Grade every prediction submitted for this match.
    let prediction_ids = storage::get_match_predictions(env, match_id);
    for prediction_id in prediction_ids.iter() {
        if let Ok(mut prediction) = storage::get_prediction(env, prediction_id) {
            prediction.grade(home_score, away_score, match_record.points_multiplier);
            storage::set_prediction(env, prediction_id, &prediction);
        }
    }

    // Recompute and persist the event's weighted standings (#1311).
    leaderboard::recompute_standings(env, match_record.event_id).map_err(|e| match e {
        leaderboard::LeaderboardError::Overflow => OracleError::Overflow,
        _ => OracleError::EventNotFound,
    })?;

    let outcome_symbol = match result {
        MatchResult::TeamA => Symbol::new(env, crate::storage_types::OUTCOME_TEAM_A),
        MatchResult::TeamB => Symbol::new(env, crate::storage_types::OUTCOME_TEAM_B),
        MatchResult::Draw => Symbol::new(env, crate::storage_types::OUTCOME_DRAW),
    };
    emit_match_result_submitted(env, match_id, &outcome_symbol, &submitted_by);

    Ok(())
}

// ---------------------------------------------------------------------------
// get_user_score (#800)
// ---------------------------------------------------------------------------

/// Calculate a user's score (points and statistics) for an event.
///
/// # Flow
/// 1. Retrieve user's predictions for the event.
/// 2. Sum total_points earned from all predictions.
/// 3. Count predictions where the result (1X2) was correct.
/// 4. Count predictions where the exact score was correct.
/// 5. Get total match count for the event.
/// 6. Return tuple: (total_points, correct_results, exact_scores, total_matches).
///
/// # Returns
/// A tuple `(total_points, correct_results, exact_scores, total_matches)` where:
/// - `total_points`: Sum of points_earned from all predictions.
/// - `correct_results`: Number of matches with correct 1X2 result.
/// - `exact_scores`: Number of matches with exact scoreline prediction.
/// - `total_matches`: Total number of matches in the event.
pub fn get_user_score(
    env: &Env,
    user: Address,
    event_id: u64,
) -> Result<(u32, u32, u32, u32), OracleError> {
    // Retrieve event to get total match count
    let event: Event = storage::get_event(env, event_id)?;
    let total_matches = event.match_count;

    // Retrieve user's predictions for the event
    let user_predictions = storage::get_user_predictions(env, &user, event_id);

    // Calculate scores and stats
    let mut total_points: u32 = 0;
    let mut correct_results: u32 = 0;
    let mut exact_scores: u32 = 0;

    for prediction_id in user_predictions.iter() {
        if let Ok(prediction) = storage::get_prediction(env, prediction_id) {
            // Add earned points
            if let Some(points) = prediction.points_earned {
                total_points = total_points
                    .checked_add(points)
                    .ok_or(OracleError::Overflow)?;
            }
            // Count correct results
            if prediction.is_correct == Some(true) {
                correct_results = correct_results
                    .checked_add(1)
                    .ok_or(OracleError::Overflow)?;
            }
            // Count exact scores: load the match to compare actual vs predicted scores.
            // This is multiplier-agnostic — an exact score is one where both predicted
            // scores match the actual scores, regardless of the points multiplier.
            if let Ok(match_record) = storage::get_match(env, prediction.match_id) {
                if let (Some(actual_home), Some(actual_away)) =
                    (match_record.home_score, match_record.away_score)
                {
                    if prediction.predicted_home_score == actual_home
                        && prediction.predicted_away_score == actual_away
                    {
                        exact_scores = exact_scores.checked_add(1).ok_or(OracleError::Overflow)?;
                    }
                }
            }
        }
    }

    Ok((total_points, correct_results, exact_scores, total_matches))
}

// ---------------------------------------------------------------------------
// get_creation_fee (#801)
// ---------------------------------------------------------------------------

/// Retrieve the current XLM fee required to create an event.
///
/// # Flow
/// 1. Retrieve CreationFee from storage.
/// 2. Return i128 value.
/// 3. Return default if not set (should not happen after init).
///
/// # Returns
/// The creation fee in stroops (i128).
#[allow(dead_code)]
pub fn get_creation_fee(env: &Env) -> Result<i128, OracleError> {
    admin::get_creation_fee(env).ok_or(OracleError::CreationFeeNotSet)
}

// ---------------------------------------------------------------------------
// Multi-source oracle median aggregation (#1347)
// ---------------------------------------------------------------------------

/// Configure the set of authorized oracle sources and the minimum number of
/// distinct sources required before their submissions can be aggregated.
///
/// Only the admin may call this. Replaces any previously configured source
/// set and threshold atomically.
///
/// # Errors
/// * [`OracleError::Unauthorized`] — caller is neither super-admin nor `OracleAdmin`.
/// * [`OracleError::InvalidOracleConfig`] — `min_sources` is `0` or exceeds
///   `sources.len()`, or `sources` contains a duplicate address.
pub fn configure_oracle_sources(
    env: &Env,
    caller: Address,
    sources: Vec<Address>,
    min_sources: u32,
) -> Result<(), OracleError> {
    admin::require_role(env, &caller, admin::AdminRole::OracleAdmin)
        .map_err(|_| OracleError::Unauthorized)?;

    let source_count = sources.len();
    if min_sources == 0 || min_sources > source_count {
        return Err(OracleError::InvalidOracleConfig);
    }

    for i in 0..sources.len() {
        for j in (i + 1)..sources.len() {
            if sources.get(i) == sources.get(j) {
                return Err(OracleError::InvalidOracleConfig);
            }
        }
    }

    storage::set_oracle_sources(env, &sources);
    storage::set_oracle_min_sources(env, min_sources);

    emit_oracle_sources_configured(env, source_count, min_sources);

    Ok(())
}

// ---------------------------------------------------------------------------
// Weighted match-result consensus (#weighted-oracle)
// ---------------------------------------------------------------------------

/// Configure the per-source stake-weights used by weighted match-result
/// consensus ([`propose_match_result`]).
///
/// Each entry of `weights` is the weight for the source at the same index in
/// `sources`; a source's proposal then contributes its weight (instead of a
/// flat one vote) toward the event's consensus threshold. Sources that are
/// never assigned a weight here contribute [`DEFAULT_ORACLE_WEIGHT`], so a
/// deployment that configures sources but never weights keeps the original
/// equal-weight (one-source-one-vote) behaviour.
///
/// Only the admin may call this. The call replaces any previously configured
/// weight map atomically.
///
/// # Bounds & validation
/// * `sources` and `weights` must have identical, non-zero lengths.
/// * every weight must lie in `1..=MAX_ORACLE_WEIGHT` — a `0` weight (a source
///   that could never contribute) and anything above the cap are rejected.
/// * `sources` must not contain a duplicate address.
///
/// # Errors
/// * [`OracleError::Unauthorized`] — caller is not the admin.
/// * [`OracleError::InvalidOracleWeight`] — any bound above is violated.
pub fn configure_oracle_weights(
    env: &Env,
    caller: Address,
    sources: Vec<Address>,
    weights: Vec<u32>,
) -> Result<(), OracleError> {
    admin::require_is_admin(env, &caller).map_err(|_| OracleError::Unauthorized)?;

    let source_count = sources.len();
    if source_count == 0 || source_count != weights.len() {
        return Err(OracleError::InvalidOracleWeight);
    }

    let mut weight_map: Map<Address, u32> = Map::new(env);
    for i in 0..source_count {
        let source = sources.get(i).unwrap();
        let weight = weights.get(i).unwrap();

        // Bound each weight to a strictly-positive, capped range.
        if weight == 0 || weight > MAX_ORACLE_WEIGHT {
            return Err(OracleError::InvalidOracleWeight);
        }
        // Reject duplicate sources — a repeated address would otherwise
        // silently overwrite its own earlier weight.
        if weight_map.contains_key(source.clone()) {
            return Err(OracleError::InvalidOracleWeight);
        }
        weight_map.set(source, weight);
    }

    storage::set_oracle_weights(env, &weight_map);
    emit_oracle_weights_configured(env, source_count);

    Ok(())
}

/// Resolve the stake-weight of a single oracle `source` from a loaded weight
/// map, falling back to [`DEFAULT_ORACLE_WEIGHT`] when the source has no
/// explicitly configured weight.
fn weight_of(weights: &Map<Address, u32>, source: &Address) -> u32 {
    weights
        .get(source.clone())
        .unwrap_or(DEFAULT_ORACLE_WEIGHT)
}

/// Sum of the stake-weights of every configured oracle source — the maximum
/// achievable weighted agreement, and therefore the upper bound for a per-event
/// consensus threshold. Equals the source count when no weights are configured
/// (each source then contributes [`DEFAULT_ORACLE_WEIGHT`]).
pub fn total_oracle_weight(env: &Env) -> u32 {
    let sources = storage::get_oracle_sources(env);
    let weights = storage::get_oracle_weights(env);
    let mut total: u32 = 0;
    for source in sources.iter() {
        total = total.saturating_add(weight_of(&weights, &source));
    }
    total
}

// ---------------------------------------------------------------------------
// Per-event consensus threshold (#2202)
// ---------------------------------------------------------------------------

/// Configure how many distinct oracle sources must agree on a scoreline
/// before a match in `event_id` is finalized by [`propose_match_result`].
///
/// Only the admin may call this. The threshold must lie within
/// `MIN_ORACLE_CONSENSUS_THRESHOLD..=sources.len()` — at least one source,
/// and never more than the number of configured sources (which would make
/// consensus unreachable). Events without an override use the global
/// `min_sources` from [`configure_oracle_sources`].
///
/// # Errors
/// * [`OracleError::Unauthorized`] — caller is not the admin.
/// * [`OracleError::EventNotFound`] — no event with the given id.
/// * [`OracleError::InvalidConsensusThreshold`] — `threshold` is out of range.
pub fn set_event_consensus_threshold(
    env: &Env,
    caller: Address,
    event_id: u64,
    threshold: u32,
) -> Result<(), OracleError> {
    admin::require_role(env, &caller, admin::AdminRole::OracleAdmin)
        .map_err(|_| OracleError::Unauthorized)?;

    if storage::get_event_raw(env, event_id).is_none() {
        return Err(OracleError::EventNotFound);
    }

    // The threshold is expressed in weighted-agreement units, so it may range
    // up to the total configured stake-weight (which equals the source count
    // when no per-source weights are configured).
    let max_threshold = total_oracle_weight(env);
    if threshold < MIN_ORACLE_CONSENSUS_THRESHOLD || threshold > max_threshold {
        return Err(OracleError::InvalidConsensusThreshold);
    }

    storage::set_event_consensus_threshold(env, event_id, threshold);
    emit_consensus_threshold_set(env, event_id, threshold);

    Ok(())
}

/// Return the consensus threshold that applies to `event_id`: its configured
/// override, or the global `min_sources` when none has been set.
pub fn get_event_consensus_threshold(env: &Env, event_id: u64) -> u32 {
    storage::get_event_consensus_threshold(env, event_id)
        .unwrap_or_else(|| storage::get_oracle_min_sources(env))
}

// ---------------------------------------------------------------------------
// Multi-submitter match result consensus (#1698)
// ---------------------------------------------------------------------------

/// Propose a match's final scoreline as an authorized oracle source, toward
/// the multi-submitter consensus that finalizes match results.
///
/// Each configured source (`oracle::configure_oracle_sources`) may submit one
/// proposal per match. Once distinct sources have proposed the **same**
/// scoreline as many times as the event's consensus threshold
/// ([`get_event_consensus_threshold`]: the per-event override, or the global
/// `min_sources` by default — #2202), the match is finalized exactly as `submit_match_result` would: the winning
/// outcome is recorded, every prediction for the match is graded, and the
/// event's weighted standings are recomputed.
///
/// Submissions made after the match is already finalized — whether they
/// agree with the recorded result or conflict with it — are rejected, since
/// a finalized result is immutable outside `match::overturn_match_result`
/// (#1701).
///
/// # Errors
/// * [`OracleError::Paused`] — the contract is paused.
/// * [`OracleError::MatchNotFound`] — no match with the given id.
/// * [`OracleError::EventNotFound`] — event associated with the match was not found.
/// * [`OracleError::NotAnOracleSource`] — `source` is not in the configured
///   oracle source set.
/// * [`OracleError::ResultAlreadySubmitted`] — the match already has a
///   finalized result; no further proposals are accepted.
/// * [`OracleError::SubmissionDeadlinePassed`] — current ledger timestamp is past
///   the event's submission deadline (`now > event.end_time`). Submissions
///   at `now == deadline` are accepted (inclusive boundary rule).
/// * [`OracleError::DuplicateResultProposal`] — `source` has already
///   proposed a scoreline for this match's consensus round.
///
/// # Returns
/// `true` if this submission reached the agreement threshold and finalized
/// the match; `false` if the match is still awaiting consensus.
pub fn propose_match_result(
    env: &Env,
    source: Address,
    match_id: u64,
    home_score: u32,
    away_score: u32,
) -> Result<bool, OracleError> {
    source.require_auth();

    if admin::is_paused(env) {
        return Err(OracleError::Paused);
    }

    let sources = storage::get_oracle_sources(env);
    if !sources.contains(source.clone()) {
        return Err(OracleError::NotAnOracleSource);
    }

    let match_record: Match =
        storage::get_match(env, match_id).map_err(|_| OracleError::MatchNotFound)?;

    // A finalized result is immutable outside the overturn path (#1701) —
    // reject any further proposal, matching or conflicting.
    if match_record.result_submitted {
        return Err(OracleError::ResultAlreadySubmitted);
    }

    // Enforce event submission deadline (#2010).
    // Submissions made after the event's submission deadline (`event.end_time`)
    // are rejected. A submission exactly at the boundary (`now == deadline`)
    // is accepted (inclusive: `now <= deadline`).
    let now = env.ledger().timestamp();
    let event: Event = storage::get_event(env, match_record.event_id)
        .map_err(|_| OracleError::EventNotFound)?;
    if now > event.submission_deadline() {
        return Err(OracleError::SubmissionDeadlinePassed);
    }

    let existing = storage::get_match_result_proposals(env, match_id);
    for submission in existing.iter() {
        if submission.source == source {
            return Err(OracleError::DuplicateResultProposal);
        }
    }

    let submission = MatchResultSubmission {
        source: source.clone(),
        match_id,
        home_score,
        away_score,
        submitted_at: now,
    };
    storage::add_match_result_proposal(env, match_id, &submission);

    emit_match_result_proposed(env, match_id, &source, home_score, away_score);

    // Sum the stake-weights of the distinct sources that agree with this
    // submission's scoreline. Each source contributes its configured weight
    // (or `DEFAULT_ORACLE_WEIGHT` when unweighted), so a high-stake oracle
    // moves consensus further than a low-stake one.
    let weights = storage::get_oracle_weights(env);
    let mut agreement_weight: u32 = 0;
    let proposals = storage::get_match_result_proposals(env, match_id);
    for proposal in proposals.iter() {
        if proposal.home_score == home_score && proposal.away_score == away_score {
            agreement_weight = agreement_weight.saturating_add(weight_of(&weights, &proposal.source));
        }
    }

    let threshold = get_event_consensus_threshold(env, match_record.event_id);
    if threshold == 0 || agreement_weight < threshold {
        return Ok(false);
    }

    // Threshold reached: finalize using the agreed-upon scoreline.
    finalize_match_result(
        env,
        match_record,
        match_id,
        source,
        home_score,
        away_score,
        now,
    )?;

    Ok(true)
}

fn emit_match_result_proposed(
    env: &Env,
    match_id: u64,
    source: &Address,
    home_score: u32,
    away_score: u32,
) {
    env.events().publish(
        (
            Symbol::new(env, "oracle"),
            Symbol::new(env, "result_proposed"),
        ),
        (match_id, source.clone(), home_score, away_score),
    );
}

/// Submit a numeric resolution value for a match as an authorized oracle
/// source.
///
/// # Errors
/// * [`OracleError::Paused`] — the contract is paused.
/// * [`OracleError::MatchNotFound`] — no match with the given id.
/// * [`OracleError::EventNotFound`] — event associated with the match was not found.
/// * [`OracleError::NotAnOracleSource`] — `source` is not in the configured
///   oracle source set.
/// * [`OracleError::SubmissionDeadlinePassed`] — current ledger timestamp is past
///   the event's submission deadline (`now > event.end_time`). Submissions
///   at `now == deadline` are accepted (inclusive boundary rule).
/// * [`OracleError::DuplicateOracleSubmission`] — `source` has already
///   submitted a value for this match.
pub fn submit_oracle_value(
    env: &Env,
    source: Address,
    match_id: u64,
    value: i128,
) -> Result<(), OracleError> {
    source.require_auth();

    if admin::is_paused(env) {
        return Err(OracleError::Paused);
    }

    let sources = storage::get_oracle_sources(env);
    if !sources.contains(source.clone()) {
        return Err(OracleError::NotAnOracleSource);
    }

    // Match must exist.
    let match_record: Match =
        storage::get_match(env, match_id).map_err(|_| OracleError::MatchNotFound)?;

    // Enforce event submission deadline (#2010).
    // Submissions made after the event's submission deadline (`event.end_time`)
    // are rejected. A submission exactly at the boundary (`now == deadline`)
    // is accepted (inclusive: `now <= deadline`).
    let now = env.ledger().timestamp();
    let event: Event = storage::get_event(env, match_record.event_id)
        .map_err(|_| OracleError::EventNotFound)?;
    if now > event.submission_deadline() {
        return Err(OracleError::SubmissionDeadlinePassed);
    }

    let existing = storage::get_oracle_submissions(env, match_id);
    for submission in existing.iter() {
        if submission.source == source {
            return Err(OracleError::DuplicateOracleSubmission);
        }
    }

    let submission = OracleSubmission {
        source: source.clone(),
        match_id,
        value,
        submitted_at: now,
    };
    storage::add_oracle_submission(env, match_id, &submission);

    emit_oracle_value_submitted(env, match_id, &source, value);

    Ok(())
}

/// Return every oracle submission recorded for a match, for auditability.
///
/// Returns an empty `Vec` when no source has submitted a value yet.
pub fn get_oracle_submissions(env: &Env, match_id: u64) -> Vec<OracleSubmission> {
    storage::get_oracle_submissions(env, match_id)
}

/// Compute the median of the numeric values submitted for a match by
/// authorized oracle sources.
///
/// # Errors
/// * [`OracleError::InsufficientOracleSources`] — fewer sources have
///   reported than the configured minimum.
/// * [`OracleError::Overflow`] — averaging the two middle values (even
///   submission count) overflowed i128.
pub fn compute_oracle_median(env: &Env, match_id: u64) -> Result<i128, OracleError> {
    let submissions = storage::get_oracle_submissions(env, match_id);
    let min_sources = storage::get_oracle_min_sources(env);

    if submissions.len() < min_sources {
        return Err(OracleError::InsufficientOracleSources);
    }

    let mut values: Vec<i128> = Vec::new(env);
    for submission in submissions.iter() {
        values.push_back(submission.value);
    }

    // Simple insertion sort — submission counts are small, bounded by the
    // configured oracle source set.
    let n = values.len();
    for i in 1..n {
        let mut j = i;
        while j > 0 {
            let a = values.get(j).unwrap();
            let b = values.get(j - 1).unwrap();
            if a < b {
                values.set(j, b);
                values.set(j - 1, a);
                j -= 1;
            } else {
                break;
            }
        }
    }

    let mid = n / 2;
    let median = if n % 2 == 1 {
        values.get(mid).unwrap()
    } else {
        let a = values.get(mid - 1).unwrap();
        let b = values.get(mid).unwrap();
        a.checked_add(b).ok_or(OracleError::Overflow)? / 2
    };

    Ok(median)
}

// ---------------------------------------------------------------------------
// Helper functions
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    #[allow(unused_imports)]
    use super::*;

    // Note: Unit tests for oracle functions require Soroban contract context.
    // Integration tests are provided in tests/ directory.
    // To run integration tests: cargo test --test oracle_integration_tests
    //
    // Unit tests would require wrapping all storage access with env.as_contract(),
    // which is better handled in integration tests with proper contract setup.
}
