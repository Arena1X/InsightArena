/// Storage helper functions for the CreatorEventManager contract.
///
/// TTL policy (issue #2201):
/// * **Writes** — every persistent entry written or updated through these
///   helpers has its TTL extended with [`extend_on_write`], using the
///   configured [`TTL_THRESHOLD`] / [`TTL_BUMP`], regardless of the parent
///   event's status. A write therefore never leaves an entry close to expiry
///   (e.g. the final `set_event` during finalization). Counter writes extend
///   the contract instance TTL the same way.
/// * **Reads** — event-scoped entries are only extended while their event is
///   active, so finalized/cancelled state is allowed to expire once it stops
///   being written. Global and claim-related entries are extended on read.
///
/// Counter helpers return the *new* value after incrementing so callers can use
/// the returned ID immediately.
use soroban_sdk::{Address, Env, Map, Symbol, Vec};

use crate::storage_types::{
    CreatorVestingSchedule, DataKey, Event, FinalizationBond, InviteCodeData, Match,
    MatchResultSubmission, OracleSubmission, ParticipantScore, PendingMatchResult, Prediction,
    PrizeAllocation, StandingEntry,
};

// ---------------------------------------------------------------------------
// TTL constant
// ---------------------------------------------------------------------------

/// Extend storage entries by approximately one year (in ledgers).
/// Soroban ledgers close roughly every 5 seconds:
///   365 days × 24 h × 3600 s / 5 s ≈ 6_307_200 ledgers.
pub const TTL_LEDGERS: u32 = 6_307_200;

/// Threshold below which storage TTL is extended.
pub const TTL_THRESHOLD: u32 = TTL_LEDGERS;

/// Number of ledgers to extend the TTL to when bumped.
pub const TTL_BUMP: u32 = TTL_LEDGERS;

/// Named alias for threshold.
pub const THRESHOLD: u32 = TTL_THRESHOLD;

/// Named alias for bump.
pub const BUMP: u32 = TTL_BUMP;

/// Extend the TTL of a persistent entry that has just been written, using the
/// configured TTL threshold and bump amount.
pub fn extend_on_write(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_BUMP);
}

/// Extend the contract instance TTL after a write to instance storage.
fn extend_instance_on_write(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_BUMP);
}

// ---------------------------------------------------------------------------
// Invite-code helpers
// ---------------------------------------------------------------------------

fn extend_invite_revoked_ttl(env: &Env, code: &Symbol) {
    let key = DataKey::InviteRevoked(code.clone());
    if env.storage().persistent().has(&key) {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
    }
}

/// Read invite-code state and extend its TTL.
pub fn get_invite_data(env: &Env, code: &Symbol) -> Option<InviteCodeData> {
    let key = DataKey::InviteCode(code.clone());
    match env.storage().persistent().get::<DataKey, InviteCodeData>(&key) {
        Some(data) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            extend_invite_revoked_ttl(env, code);
            Some(data)
        }
        None => None,
    }
}

/// Persist invite-code state and set its TTL.
pub fn set_invite_data(env: &Env, code: &Symbol, data: &InviteCodeData) {
    let key = DataKey::InviteCode(code.clone());
    env.storage().persistent().set(&key, data);
    extend_on_write(env, &key);
    extend_invite_revoked_ttl(env, code);
}

/// Read an invite-code revocation marker, extending its TTL when set.
pub fn is_invite_revoked(env: &Env, code: &Symbol) -> bool {
    let key = DataKey::InviteRevoked(code.clone());
    match env.storage().persistent().get::<DataKey, bool>(&key) {
        Some(revoked) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            revoked
        }
        None => false,
    }
}

/// Mark an invite code revoked and set the marker TTL.
pub fn set_invite_revoked(env: &Env, code: &Symbol) {
    let key = DataKey::InviteRevoked(code.clone());
    env.storage().persistent().set(&key, &true);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Active event status helpers
// ---------------------------------------------------------------------------

/// Returns true if an event struct is active (not finalized and not cancelled).
pub fn is_event_active_record(event: &Event) -> bool {
    event.is_active && !event.is_finalized && !event.is_cancelled
}

/// Read an `Event` from persistent storage without extending its TTL.
pub fn get_event_raw(env: &Env, event_id: u64) -> Option<Event> {
    env.storage()
        .persistent()
        .get::<DataKey, Event>(&DataKey::Event(event_id))
}

/// Returns true if the event exists and is currently active (not finalized, not cancelled).
pub fn is_event_active(env: &Env, event_id: u64) -> bool {
    match get_event_raw(env, event_id) {
        Some(event) => is_event_active_record(&event),
        None => false,
    }
}

/// Read a `Match` from persistent storage without extending its TTL.
pub fn get_match_raw(env: &Env, match_id: u64) -> Option<Match> {
    env.storage()
        .persistent()
        .get::<DataKey, Match>(&DataKey::Match(match_id))
}

/// Extend TTL for all core storage keys belonging to an active event.
pub fn extend_event_ttl(env: &Env, event_id: u64) {
    if !is_event_active(env, event_id) {
        return;
    }
    let event_key = DataKey::Event(event_id);
    if env.storage().persistent().has(&event_key) {
        env.storage()
            .persistent()
            .extend_ttl(&event_key, TTL_THRESHOLD, TTL_BUMP);
    }
    let matches_key = DataKey::EventMatches(event_id);
    if env.storage().persistent().has(&matches_key) {
        env.storage()
            .persistent()
            .extend_ttl(&matches_key, TTL_THRESHOLD, TTL_BUMP);
    }
    let participants_key = DataKey::EventParticipants(event_id);
    if env.storage().persistent().has(&participants_key) {
        env.storage()
            .persistent()
            .extend_ttl(&participants_key, TTL_THRESHOLD, TTL_BUMP);
    }
    let standings_key = DataKey::EventStandings(event_id);
    if env.storage().persistent().has(&standings_key) {
        env.storage()
            .persistent()
            .extend_ttl(&standings_key, TTL_THRESHOLD, TTL_BUMP);
    }
}

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

/// Errors returned by storage helpers.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StorageError {
    /// The requested key does not exist in storage.
    NotFound,
}

// ---------------------------------------------------------------------------
// Event helpers
// ---------------------------------------------------------------------------

/// Read an `Event` from persistent storage. Extends the TTL on success if active.
pub fn get_event(env: &Env, event_id: u64) -> Result<Event, StorageError> {
    let key = DataKey::Event(event_id);
    match env.storage().persistent().get::<DataKey, Event>(&key) {
        Some(event) => {
            if is_event_active_record(&event) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            Ok(event)
        }
        None => Err(StorageError::NotFound),
    }
}

/// Write an `Event` to persistent storage and extend its TTL.
pub fn set_event(env: &Env, event_id: u64, event: &Event) {
    let key = DataKey::Event(event_id);
    env.storage().persistent().set(&key, event);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Match helpers
// ---------------------------------------------------------------------------

/// Read a `Match` from persistent storage. Extends the TTL on success if parent event is active.
pub fn get_match(env: &Env, match_id: u64) -> Result<Match, StorageError> {
    let key = DataKey::Match(match_id);
    match env.storage().persistent().get::<DataKey, Match>(&key) {
        Some(m) => {
            if is_event_active(env, m.event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            Ok(m)
        }
        None => Err(StorageError::NotFound),
    }
}

/// Write a `Match` to persistent storage and extend its TTL.
pub fn set_match(env: &Env, match_id: u64, m: &Match) {
    let key = DataKey::Match(match_id);
    env.storage().persistent().set(&key, m);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Prediction helpers
// ---------------------------------------------------------------------------

/// Read a `Prediction` from persistent storage. Extends the TTL on success if parent event is active.
pub fn get_prediction(env: &Env, prediction_id: u64) -> Result<Prediction, StorageError> {
    let key = DataKey::Prediction(prediction_id);
    match env.storage().persistent().get::<DataKey, Prediction>(&key) {
        Some(pred) => {
            if is_event_active(env, pred.event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            Ok(pred)
        }
        None => Err(StorageError::NotFound),
    }
}

/// Write a `Prediction` to persistent storage and extend its TTL.
pub fn set_prediction(env: &Env, prediction_id: u64, prediction: &Prediction) {
    let key = DataKey::Prediction(prediction_id);
    env.storage().persistent().set(&key, prediction);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Counter helpers
// ---------------------------------------------------------------------------

/// Increment the global event counter and return the new value (starts at 1).
pub fn next_event_id(env: &Env) -> u64 {
    let key = DataKey::EventCounter(0);
    let current: u64 = env
        .storage()
        .instance()
        .get::<DataKey, u64>(&key)
        .unwrap_or(0);
    let next = current + 1;
    env.storage().instance().set(&key, &next);
    extend_instance_on_write(env);
    next
}

/// Increment the global match counter and return the new value (starts at 1).
pub fn next_match_id(env: &Env) -> u64 {
    let key = DataKey::MatchCounter(0);
    let current: u64 = env
        .storage()
        .instance()
        .get::<DataKey, u64>(&key)
        .unwrap_or(0);
    let next = current + 1;
    env.storage().instance().set(&key, &next);
    extend_instance_on_write(env);
    next
}

/// Increment the global prediction counter and return the new value (starts at 1).
pub fn next_prediction_id(env: &Env) -> u64 {
    let key = DataKey::PredictionCounter(0);
    let current: u64 = env
        .storage()
        .instance()
        .get::<DataKey, u64>(&key)
        .unwrap_or(0);
    let next = current + 1;
    env.storage().instance().set(&key, &next);
    extend_instance_on_write(env);
    next
}

// ---------------------------------------------------------------------------
// Batch / list helpers
// ---------------------------------------------------------------------------

/// Return the list of match IDs for an event, or an empty Vec if none exist.
pub fn get_event_matches(env: &Env, event_id: u64) -> Vec<u64> {
    let key = DataKey::EventMatches(event_id);
    match env.storage().persistent().get::<DataKey, Vec<u64>>(&key) {
        Some(list) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a match ID to the event's match list.
pub fn add_event_match(env: &Env, event_id: u64, match_id: u64) {
    let key = DataKey::EventMatches(event_id);
    let mut list = get_event_matches(env, event_id);
    list.push_back(match_id);
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

/// Return the list of prediction IDs for a match, or an empty Vec if none exist.
pub fn get_match_predictions(env: &Env, match_id: u64) -> Vec<u64> {
    let key = DataKey::MatchPredictions(match_id);
    match env.storage().persistent().get::<DataKey, Vec<u64>>(&key) {
        Some(list) => {
            if let Some(m) = get_match_raw(env, match_id) {
                if is_event_active(env, m.event_id) {
                    env.storage()
                        .persistent()
                        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
                }
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a prediction ID to the match's prediction list.
pub fn add_match_prediction(env: &Env, match_id: u64, prediction_id: u64) {
    let key = DataKey::MatchPredictions(match_id);
    let mut list = get_match_predictions(env, match_id);
    list.push_back(prediction_id);
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

/// Return the list of prediction IDs a user has placed in an event.
pub fn get_user_predictions(env: &Env, user: &Address, event_id: u64) -> Vec<u64> {
    let key = DataKey::UserPredictions(user.clone(), event_id);
    match env.storage().persistent().get::<DataKey, Vec<u64>>(&key) {
        Some(list) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a prediction ID to the user's prediction list for an event.
pub fn add_user_prediction(env: &Env, user: &Address, event_id: u64, prediction_id: u64) {
    let key = DataKey::UserPredictions(user.clone(), event_id);
    let mut list = get_user_predictions(env, user, event_id);
    list.push_back(prediction_id);
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

/// Return the list of participant addresses for an event.
pub fn get_event_participants(env: &Env, event_id: u64) -> Vec<Address> {
    let key = DataKey::EventParticipants(event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<Address>>(&key)
    {
        Some(list) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a participant address to the event's participant list.
pub fn add_event_participant(env: &Env, event_id: u64, participant: &Address) {
    let key = DataKey::EventParticipants(event_id);
    let mut list = get_event_participants(env, event_id);
    list.push_back(participant.clone());
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Weighted standings helpers (#1311)
// ---------------------------------------------------------------------------

/// Read a participant's stored weighted score components, or `None` if the
/// participant has never been scored for this event.
pub fn get_participant_score(env: &Env, event_id: u64, user: &Address) -> Option<ParticipantScore> {
    let key = DataKey::ParticipantScore(user.clone(), event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, ParticipantScore>(&key)
    {
        Some(score) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            Some(score)
        }
        None => None,
    }
}

/// Write a participant's weighted score components and set the TTL.
pub fn set_participant_score(env: &Env, score: &ParticipantScore) {
    let key = DataKey::ParticipantScore(score.user.clone(), score.event_id);
    env.storage().persistent().set(&key, score);
    extend_on_write(env, &key);
}

/// Read the stored weighted standings snapshot for an event, or an empty Vec
/// if standings have never been computed.
pub fn get_event_standings(env: &Env, event_id: u64) -> Vec<StandingEntry> {
    let key = DataKey::EventStandings(event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<StandingEntry>>(&key)
    {
        Some(list) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Write the weighted standings snapshot for an event and set the TTL.
pub fn set_event_standings(env: &Env, event_id: u64, standings: &Vec<StandingEntry>) {
    let key = DataKey::EventStandings(event_id);
    env.storage().persistent().set(&key, standings);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Staged prize claims & clawback helpers (#1312)
// ---------------------------------------------------------------------------

/// Read a winner's staged prize allocation for an event, or `None` if this
/// winner was never allocated a prize for the event.
pub fn get_prize_allocation(env: &Env, event_id: u64, winner: &Address) -> Option<PrizeAllocation> {
    let key = DataKey::PrizeAllocation(winner.clone(), event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, PrizeAllocation>(&key)
    {
        Some(allocation) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            Some(allocation)
        }
        None => None,
    }
}

/// Write a winner's prize allocation and set its TTL.
///
/// The `claimed` flag is **sticky**: once an allocation has been settled
/// (claimed or clawed back) it can never be written back to unclaimed, so no
/// call ordering can re-open an already-paid allocation for a second claim.
pub fn set_prize_allocation(env: &Env, allocation: &PrizeAllocation) {
    let key = DataKey::PrizeAllocation(allocation.winner.clone(), allocation.event_id);
    env.storage().persistent().set(&key, allocation);
    extend_on_write(env, &key);
}

/// Atomically settle a winner's prize allocation.
///
/// Reads the allocation and, only if it exists, is unclaimed and has a
/// positive amount, persists it with `claimed = true` and returns the settled
/// record. Returns `None` (and writes nothing) otherwise. Callers must invoke
/// this **before** transferring funds (Checks-Effects-Interactions) so the
/// claimed state is committed together with the payout in one invocation —
/// if the transfer fails the whole invocation reverts, including this write.
pub fn mark_prize_allocation_claimed(
    env: &Env,
    event_id: u64,
    winner: &Address,
) -> Option<PrizeAllocation> {
    let mut allocation = get_prize_allocation(env, event_id, winner)?;
    if allocation.claimed || allocation.amount <= 0 {
        return None;
    }
    allocation.claimed = true;
    set_prize_allocation(env, &allocation);
    Some(allocation)
}

/// Read an event's claim deadline, or `None` if the event has not been
/// finalized yet (no deadline has been recorded).
pub fn get_claim_deadline(env: &Env, event_id: u64) -> Option<u64> {
    let key = DataKey::ClaimDeadline(event_id);
    match env.storage().persistent().get::<DataKey, u64>(&key) {
        Some(deadline) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            Some(deadline)
        }
        None => None,
    }
}

/// Write an event's claim deadline and set its TTL.
pub fn set_claim_deadline(env: &Env, event_id: u64, deadline: u64) {
    let key = DataKey::ClaimDeadline(event_id);
    env.storage().persistent().set(&key, &deadline);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Match-result finality helpers
// ---------------------------------------------------------------------------

/// Return the timestamp at which a match's result became final, or `None`
/// if the result is still inside its overturn window (or not submitted).
pub fn get_match_result_finalized_at(env: &Env, match_id: u64) -> Option<u64> {
    let key = DataKey::MatchResultFinalizedAt(match_id);
    match env.storage().persistent().get::<DataKey, u64>(&key) {
        Some(finalized_at) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            Some(finalized_at)
        }
        None => None,
    }
}

/// Record that a match's result became final at `finalized_at`.
pub fn set_match_result_finalized_at(env: &Env, match_id: u64, finalized_at: u64) {
    let key = DataKey::MatchResultFinalizedAt(match_id);
    env.storage().persistent().set(&key, &finalized_at);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
}

// ---------------------------------------------------------------------------
// M-of-N event verification helpers (#1358)
// ---------------------------------------------------------------------------

/// Return the list of distinct verifier signers who have submitted
/// verification for an event, or an empty Vec if none have yet.
pub fn get_event_verification_signers(env: &Env, event_id: u64) -> Vec<Address> {
    let key = DataKey::EventVerificationSigners(event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<Address>>(&key)
    {
        Some(list) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a verifier signer to an event's verification list and set the TTL.
pub fn add_event_verification_signer(env: &Env, event_id: u64, signer: &Address) {
    let key = DataKey::EventVerificationSigners(event_id);
    let mut list = get_event_verification_signers(env, event_id);
    list.push_back(signer.clone());
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Multi-source oracle aggregation helpers (#1347)
// ---------------------------------------------------------------------------

/// Return the configured set of authorized oracle sources, or an empty Vec
/// if `oracle::configure_oracle_sources` has never been called.
pub fn get_oracle_sources(env: &Env) -> Vec<Address> {
    let key = DataKey::OracleSources;
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<Address>>(&key)
    {
        Some(list) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            list
        }
        None => Vec::new(env),
    }
}

/// Write the configured set of authorized oracle sources and set its TTL.
pub fn set_oracle_sources(env: &Env, sources: &Vec<Address>) {
    let key = DataKey::OracleSources;
    env.storage().persistent().set(&key, sources);
    extend_on_write(env, &key);
}

/// Return the configured minimum oracle source count, or `0` if
/// `oracle::configure_oracle_sources` has never been called.
pub fn get_oracle_min_sources(env: &Env) -> u32 {
    let key = DataKey::OracleMinSources;
    match env.storage().persistent().get::<DataKey, u32>(&key) {
        Some(min_sources) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            min_sources
        }
        None => 0,
    }
}

/// Write the configured minimum oracle source count and set its TTL.
pub fn set_oracle_min_sources(env: &Env, min_sources: u32) {
    let key = DataKey::OracleMinSources;
    env.storage().persistent().set(&key, &min_sources);
    extend_on_write(env, &key);
}

/// Return the configured per-source oracle stake-weights, or an empty `Map`
/// when `oracle::configure_oracle_weights` has never been called (every source
/// then contributes [`crate::storage_types::DEFAULT_ORACLE_WEIGHT`]).
pub fn get_oracle_weights(env: &Env) -> Map<Address, u32> {
    let key = DataKey::OracleWeights;
    match env
        .storage()
        .persistent()
        .get::<DataKey, Map<Address, u32>>(&key)
    {
        Some(weights) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            weights
        }
        None => Map::new(env),
    }
}

/// Write the configured per-source oracle stake-weights and set its TTL.
pub fn set_oracle_weights(env: &Env, weights: &Map<Address, u32>) {
    let key = DataKey::OracleWeights;
    env.storage().persistent().set(&key, weights);
    extend_on_write(env, &key);
}

/// Return an event's configured oracle consensus threshold, or `None` when it
/// has never been set (the global minimum then applies) (#2202).
pub fn get_event_consensus_threshold(env: &Env, event_id: u64) -> Option<u32> {
    let key = DataKey::EventConsensusThreshold(event_id);
    match env.storage().persistent().get::<DataKey, u32>(&key) {
        Some(threshold) => {
            if is_event_active(env, event_id) {
                env.storage()
                    .persistent()
                    .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            }
            Some(threshold)
        }
        None => None,
    }
}

/// Write an event's oracle consensus threshold and extend its TTL (#2202).
pub fn set_event_consensus_threshold(env: &Env, event_id: u64, threshold: u32) {
    let key = DataKey::EventConsensusThreshold(event_id);
    env.storage().persistent().set(&key, &threshold);
    extend_on_write(env, &key);
}

/// Return every oracle submission recorded for a match, or an empty Vec if
/// none have been submitted yet. Extends the TTL on success.
pub fn get_oracle_submissions(env: &Env, match_id: u64) -> Vec<OracleSubmission> {
    let key = DataKey::OracleSubmissions(match_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<OracleSubmission>>(&key)
    {
        Some(list) => {
            if let Some(m) = get_match_raw(env, match_id) {
                if is_event_active(env, m.event_id) {
                    env.storage()
                        .persistent()
                        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
                }
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append an oracle submission to a match's submission list and set the TTL.
pub fn add_oracle_submission(env: &Env, match_id: u64, submission: &OracleSubmission) {
    let key = DataKey::OracleSubmissions(match_id);
    let mut list = get_oracle_submissions(env, match_id);
    list.push_back(submission.clone());
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Oracle consensus result proposals (#1698)
// ---------------------------------------------------------------------------

/// Return every scoreline proposal recorded for a match's consensus round, or
/// an empty Vec if none have been submitted yet. Extends the TTL on success.
pub fn get_match_result_proposals(env: &Env, match_id: u64) -> Vec<MatchResultSubmission> {
    let key = DataKey::MatchResultProposals(match_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<MatchResultSubmission>>(&key)
    {
        Some(list) => {
            if let Some(m) = get_match_raw(env, match_id) {
                if is_event_active(env, m.event_id) {
                    env.storage()
                        .persistent()
                        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
                }
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a scoreline proposal to a match's consensus round and set the TTL.
pub fn add_match_result_proposal(env: &Env, match_id: u64, submission: &MatchResultSubmission) {
    let key = DataKey::MatchResultProposals(match_id);
    let mut list = get_match_result_proposals(env, match_id);
    list.push_back(submission.clone());
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Per-match M-of-N verifier threshold helpers (#1515)
// ---------------------------------------------------------------------------

/// Read a match's staged pending result, or `None` if no result is currently
/// awaiting verifier sign-off for it.
pub fn get_pending_match_result(env: &Env, match_id: u64) -> Option<PendingMatchResult> {
    let key = DataKey::PendingMatchResult(match_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, PendingMatchResult>(&key)
    {
        Some(pending) => {
            if let Some(m) = get_match_raw(env, match_id) {
                if is_event_active(env, m.event_id) {
                    env.storage()
                        .persistent()
                        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
                }
            }
            Some(pending)
        }
        None => None,
    }
}

/// Write a match's staged pending result and set its TTL.
pub fn set_pending_match_result(env: &Env, pending: &PendingMatchResult) {
    let key = DataKey::PendingMatchResult(pending.match_id);
    env.storage().persistent().set(&key, pending);
    extend_on_write(env, &key);
}

/// Remove a match's staged pending result once it has been finalized.
pub fn remove_pending_match_result(env: &Env, match_id: u64) {
    env.storage()
        .persistent()
        .remove(&DataKey::PendingMatchResult(match_id));
}

/// Return the list of distinct verifier signers who have submitted
/// verification for a match's pending result, or an empty Vec if none have
/// yet.
pub fn get_match_verification_signers(env: &Env, match_id: u64) -> Vec<Address> {
    let key = DataKey::MatchVerificationSigners(match_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, Vec<Address>>(&key)
    {
        Some(list) => {
            if let Some(m) = get_match_raw(env, match_id) {
                if is_event_active(env, m.event_id) {
                    env.storage()
                        .persistent()
                        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
                }
            }
            list
        }
        None => Vec::new(env),
    }
}

/// Append a verifier signer to a match's verification list and set the TTL.
pub fn add_match_verification_signer(env: &Env, match_id: u64, signer: &Address) {
    let key = DataKey::MatchVerificationSigners(match_id);
    let mut list = get_match_verification_signers(env, match_id);
    list.push_back(signer.clone());
    env.storage().persistent().set(&key, &list);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Finalization bond helpers (#1344)
// ---------------------------------------------------------------------------

/// Read the finalization bond record for an event, if any.
pub fn get_finalization_bond(env: &Env, event_id: u64) -> Option<FinalizationBond> {
    let key = DataKey::FinalizationBond(event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, FinalizationBond>(&key)
    {
        Some(bond) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            Some(bond)
        }
        None => None,
    }
}

/// Persist a finalization bond record and set its TTL.
pub fn set_finalization_bond(env: &Env, bond: &FinalizationBond) {
    let key = DataKey::FinalizationBond(bond.event_id);
    env.storage().persistent().set(&key, bond);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Creator revenue share vesting helpers
// ---------------------------------------------------------------------------

/// Read a creator's staged vesting schedule for an event, or `None` if none
/// was ever staged (e.g. the event had no leftover revenue, or vesting was
/// not configured at finalization time).
pub fn get_creator_vesting(
    env: &Env,
    creator: &Address,
    event_id: u64,
) -> Option<CreatorVestingSchedule> {
    let key = DataKey::CreatorVesting(creator.clone(), event_id);
    match env
        .storage()
        .persistent()
        .get::<DataKey, CreatorVestingSchedule>(&key)
    {
        Some(schedule) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            Some(schedule)
        }
        None => None,
    }
}

/// Write a creator's vesting schedule and set its TTL.
pub fn set_creator_vesting(env: &Env, schedule: &CreatorVestingSchedule) {
    let key = DataKey::CreatorVesting(schedule.creator.clone(), schedule.event_id);
    env.storage().persistent().set(&key, schedule);
    extend_on_write(env, &key);
}

// ---------------------------------------------------------------------------
// Per-event verification badge helpers (#2399)
// ---------------------------------------------------------------------------

/// Build the persistent-storage key for an event's verification badge.
///
/// Uses a two-element `Vec<Val>` — `[Symbol("ev_badge"), event_id as u64]` —
/// as the composite key. This avoids adding a new `DataKey` variant while the
/// upstream `DataKey` macro expansion is blocked by a pre-existing error.
fn event_badge_key(env: &Env, event_id: u64) -> soroban_sdk::Vec<soroban_sdk::Val> {
    use soroban_sdk::{IntoVal, Val};
    let ns: soroban_sdk::Val = soroban_sdk::Symbol::new(env, "ev_badge").into_val(env);
    let id: Val = event_id.into_val(env);
    let mut key: soroban_sdk::Vec<Val> = soroban_sdk::Vec::new(env);
    key.push_back(ns);
    key.push_back(id);
    key
}

/// Read the verification badge for an event.
///
/// Returns `false` when the key is absent (badge was never set).
pub fn get_event_verification_badge(env: &Env, event_id: u64) -> bool {
    use soroban_sdk::Val;
    let key = event_badge_key(env, event_id);
    match env
        .storage()
        .persistent()
        .get::<soroban_sdk::Vec<Val>, bool>(&key)
    {
        Some(badge) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
            badge
        }
        None => false,
    }
}

/// Write the verification badge for an event and set its TTL.
pub fn set_event_verification_badge(env: &Env, event_id: u64, badge: bool) {
    use soroban_sdk::Val;
    let key = event_badge_key(env, event_id);
    env.storage().persistent().set(&key, &badge);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_BUMP);
}
