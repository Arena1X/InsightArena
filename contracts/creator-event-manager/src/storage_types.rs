use soroban_sdk::{contracttype, Address, String, Symbol, Vec};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/// Maximum number of leaderboard ranks that can receive a prize pool payout.
pub const MAX_REWARD_RANKS: u32 = 5;
/// The reward distribution percentages must sum to exactly this value.
pub const REWARD_PERCENT_TOTAL: u32 = 100;

/// Upper bound (basis points, 0-10000) on any creator/platform fee share
/// configured on this contract — e.g. `fee::set_creator_vesting_config`'s
/// `vest_share_bps`. `10_000` bps = 100%, so this simply forbids configuring
/// a share greater than the whole pool.
pub const MAX_FEE_BPS: u32 = 10_000;

/// Maximum length for event title (characters)
pub const MAX_TITLE_LEN: u32 = 200;
/// Maximum length for event description (characters)
pub const MAX_DESCRIPTION_LEN: u32 = 1000;
/// Maximum length for team names (characters)
pub const MAX_TEAM_NAME_LEN: u32 = 100;
/// Maximum event duration in seconds (90 days)
pub const MAX_EVENT_DURATION_SECONDS: u64 = 7_776_000;
/// Duration after `finalize_event` during which a winner may `claim_prize`
/// their allocation before it becomes eligible for `clawback_unclaimed` to
/// treasury (#1312).
pub const CLAIM_PERIOD_SECONDS: u64 = 2_592_000; // 30 days
/// Smallest per-event oracle consensus threshold that may be configured
/// (#2202). The upper bound is the number of configured oracle sources.
pub const MIN_ORACLE_CONSENSUS_THRESHOLD: u32 = 1;
/// XLM bond (in stroops) that must be locked to call `finalize_event` (#1344).
/// Held during the challenge window; returned if unchallenged, or fully
/// slashed to treasury if a challenge succeeds.
pub const FINALIZATION_BOND_STROOPS: i128 = 10_000_000; // 1 XLM
/// Challenge window (seconds) after finalization during which the result may
/// be disputed via `challenge_finalization` (#1344).
pub const FINALIZATION_CHALLENGE_WINDOW_SECONDS: u64 = 86_400; // 1 day
/// Window (seconds) after a match result is first submitted during which the
/// admin may still correct it via `overturn_match_result`. Once the window
/// closes the result is final: overturns are rejected and anyone may call
/// `finalize_match_result` to record (and announce) finality.
///
/// The window is anchored to the **original** submission time — overturning
/// a result does not restart it, so a result can never be kept contestable
/// indefinitely.
pub const MATCH_RESULT_OVERTURN_WINDOW_SECONDS: u64 = 86_400; // 1 day
/// Smallest edit grace window (seconds before `match_time`) that may be
/// configured via `admin::set_prediction_edit_grace_seconds` (#2205). A
/// positive lower bound guarantees the window always closes strictly before
/// match start, leaving no path to edit a prediction at kickoff.
pub const MIN_PREDICTION_EDIT_GRACE_SECONDS: u64 = 60; // 1 minute
/// Largest edit grace window (seconds before `match_time`) that may be
/// configured via `admin::set_prediction_edit_grace_seconds` (#2205). Caps how
/// far ahead of a match edits are frozen so the window stays meaningful.
pub const MAX_PREDICTION_EDIT_GRACE_SECONDS: u64 = 86_400; // 1 day
/// Valid predicted outcome symbols
pub const OUTCOME_TEAM_A: &str = "TEAM_A";
pub const OUTCOME_TEAM_B: &str = "TEAM_B";
pub const OUTCOME_DRAW: &str = "DRAW";

/// Default minimum number of oracle submissions required before a match
/// result can be finalized. Configurable per match via
/// [`DataKey::MatchQuorum`].
pub const DEFAULT_ORACLE_QUORUM: u32 = 1;

/// Weight assigned to an oracle source that has no explicitly configured
/// stake-weight. One keeps an un-weighted source counting exactly as a single
/// vote, so a deployment that never calls `oracle::configure_oracle_weights`
/// behaves identically to the original equal-weight consensus (#weighted-oracle).
pub const DEFAULT_ORACLE_WEIGHT: u32 = 1;

/// Upper bound on any single oracle source's configured stake-weight. Weights
/// must lie in `1..=MAX_ORACLE_WEIGHT`; a `0` weight (a source that can never
/// contribute) and anything above this cap are rejected so the weighted sum
/// stays comfortably within `u32` for any realistic source set.
pub const MAX_ORACLE_WEIGHT: u32 = 1_000_000;

/// Points awarded for predicting the correct 1X2 result (wrong scoreline)
pub const POINTS_CORRECT_RESULT: u32 = 1;
/// Points awarded for predicting the exact scoreline (in addition to result points)
pub const POINTS_EXACT_SCORE: u32 = 3;
/// Maximum allowed points multiplier for a bonus match (inclusive). Caps total
/// points at 3× to keep cumulative leaderboard scores bounded.
pub const MAX_POINTS_MULTIPLIER: u32 = 3;

// ---------------------------------------------------------------------------
// Weighted scoring multipliers (#1311)
// ---------------------------------------------------------------------------
//
// A correct prediction's weighted contribution is its `points_earned`
// multiplied by a basis-point factor:
//
//     weight = WEIGHT_BASE_BPS
//            + EARLY_PREDICTION_BONUS_BPS  (if placed early — see below)
//            + UNDERDOG_BONUS_BPS          (if it went against the crowd)
//
//     contribution = points_earned × weight     (in point-basis-point units)
//
// A plain correct result placed late with the crowd is worth 1 × 10_000 =
// 10_000 weighted units; the same prediction placed early and against the
// crowd is worth 1 × 17_500 — strictly higher. Wrong predictions (0 points)
// contribute nothing regardless of timing or crowd position.

/// Base weighting factor applied to every correct prediction (1.00×).
pub const WEIGHT_BASE_BPS: u64 = 10_000;
/// Bonus factor (+0.25×) for predictions placed at least
/// [`EARLY_PREDICTION_LEAD_SECONDS`] before the match start time.
pub const EARLY_PREDICTION_BONUS_BPS: u64 = 2_500;
/// Minimum lead time (seconds before `match_time`) to earn the early bonus.
pub const EARLY_PREDICTION_LEAD_SECONDS: u64 = 3_600;
/// Bonus factor (+0.50×) when the winning outcome was picked by strictly
/// fewer than half of the match's predictors (an against-the-crowd pick).
pub const UNDERDOG_BONUS_BPS: u64 = 5_000;

/// Compute the weighted contribution of a single graded prediction.
///
/// Returns `(base, timing_bonus, underdog_bonus)` in point-basis-point units;
/// the prediction's total contribution is the sum of the three components.
/// The split is kept separate so the contract can expose each component for
/// transparency (see `ParticipantScore`).
///
/// * `points_earned` — graded points (already includes the exact-score bonus
///   and the match's `points_multiplier`). `0` yields `(0, 0, 0)`.
/// * `predicted_at` / `match_time` — the early bonus applies when the
///   prediction led the match start by at least
///   [`EARLY_PREDICTION_LEAD_SECONDS`].
/// * `minority_pick` — `true` when strictly fewer than half of the match's
///   predictors chose the winning outcome.
///
/// Pure and deterministic: identical inputs always produce identical output,
/// which is what makes standings recomputation idempotent.
pub fn weighted_contribution(
    points_earned: u32,
    predicted_at: u64,
    match_time: u64,
    minority_pick: bool,
) -> (u64, u64, u64) {
    if points_earned == 0 {
        return (0, 0, 0);
    }
    let pts = points_earned as u64;
    let base = pts * WEIGHT_BASE_BPS;
    let timing = if match_time.saturating_sub(predicted_at) >= EARLY_PREDICTION_LEAD_SECONDS {
        pts * EARLY_PREDICTION_BONUS_BPS
    } else {
        0
    };
    let underdog = if minority_pick {
        pts * UNDERDOG_BONUS_BPS
    } else {
        0
    };
    (base, timing, underdog)
}

// ---------------------------------------------------------------------------
// Oracle consensus
// ---------------------------------------------------------------------------

/// A single oracle's submitted outcome for a match.
///
/// Submissions are stored in insertion order; the earliest submission is the
/// first element of the stored vector. This ordering is what makes the
/// tie-break rule deterministic.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleSubmission {
    /// Oracle that submitted this outcome.
    pub oracle: Address,
    /// The outcome the oracle voted for.
    pub outcome: MatchResult,
    /// Ledger timestamp at which the submission was recorded.
    pub submitted_at: u64,
}

/// Result of tallying oracle submissions for a match.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConsensusTally {
    /// The winning outcome after applying the deterministic tie-break.
    pub winning_outcome: MatchResult,
    /// Number of votes cast for the winning outcome.
    pub winning_votes: u32,
    /// Total number of submissions considered.
    pub total_votes: u32,
    /// Minimum quorum that was required to finalize.
    pub quorum: u32,
}

/// Tally oracle submissions and pick a winner deterministically.
///
/// Tie-break rule: when two or more outcomes share the highest vote count,
/// the outcome whose *earliest* submission (lowest index in `submissions`,
/// which is insertion order) came first wins. Because `submissions` is stored
/// in insertion order and never reordered, this is identical across runs.
///
/// Returns `None` when `submissions` is empty.
pub fn tally_submissions(submissions: &Vec<OracleSubmission>) -> Option<ConsensusTally> {
    let total = submissions.len();
    if total == 0 {
        return None;
    }

    // Count votes per outcome (0 = TeamA, 1 = TeamB, 2 = Draw).
    let mut counts = [0u32; 3];
    // Earliest submission index per outcome; u32::MAX means "no vote yet".
    let mut earliest = [u32::MAX; 3];

    let mut i: u32 = 0;
    while i < total {
        let sub = submissions.get(i).unwrap();
        let idx = sub.outcome.to_u8() as usize;
        counts[idx] = counts[idx].saturating_add(1);
        if earliest[idx] == u32::MAX {
            earliest[idx] = i;
        }
        i += 1;
    }

    // Pick the outcome with the most votes; ties broken by earliest first
    // submission, then by lowest outcome code for total determinism.
    let mut best: usize = 0;
    let mut j: usize = 1;
    while j < 3 {
        let better = counts[j] > counts[best]
            || (counts[j] == counts[best]
                && counts[j] > 0
                && earliest[j] < earliest[best]);
        if better {
            best = j;
        }
        j += 1;
    }

    let winning_outcome = MatchResult::from_u8(best as u8).unwrap();
    Some(ConsensusTally {
        winning_outcome,
        winning_votes: counts[best],
        total_votes: total,
        quorum: 0,
    })
}

// ---------------------------------------------------------------------------
// MatchResult
// ---------------------------------------------------------------------------

/// Possible outcomes of a prediction match.
///
/// Encoded as u8 on the wire: 0 = TeamA, 1 = TeamB, 2 = Draw.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MatchResult {
    /// First team / option A wins
    TeamA,
    /// Second team / option B wins
    TeamB,
    /// Match ends in a draw / tie
    Draw,
}

impl MatchResult {
    /// Encode to u8 for compact storage and prediction fields.
    pub fn to_u8(&self) -> u8 {
        match self {
            MatchResult::TeamA => 0,
            MatchResult::TeamB => 1,
            MatchResult::Draw => 2,
        }
    }

    /// Decode from u8.  Returns `None` for any value outside 0–2.
    pub fn from_u8(value: u8) -> Option<Self> {
        match value {
            0 => Some(MatchResult::TeamA),
            1 => Some(MatchResult::TeamB),
            2 => Some(MatchResult::Draw),
            _ => None,
        }
    }

    /// Convenience alias kept for callers that still use u32.
    pub fn to_u32(&self) -> u32 {
        self.to_u8() as u32
    }

    /// Convenience alias kept for callers that still use u32.
    pub fn from_u32(value: u32) -> Option<Self> {
        if value > u8::MAX as u32 {
            return None;
        }
        Self::from_u8(value as u8)
    }

    /// Derive the 1X2 result from a final scoreline.
    pub fn from_scores(home: u32, away: u32) -> MatchResult {
        use core::cmp::Ordering;
        match home.cmp(&away) {
            Ordering::Greater => MatchResult::TeamA,
            Ordering::Less => MatchResult::TeamB,
            Ordering::Equal => MatchResult::Draw,
        }
    }
}

// ---------------------------------------------------------------------------
// DataKey
// ---------------------------------------------------------------------------

/// Unified storage key enum for every piece of contract state.
///
/// Using a single enum keeps key namespacing explicit and avoids collisions
/// between different storage domains.
#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    // ── Global admin / config keys ──────────────────────────────────────────
    /// Contract administrator address
    Admin(Address),

    /// AI agent address authorised to submit match results
    AIAgent(Address),

    /// Treasury address that receives creation fees
    Treasury(Address),

    /// XLM creation fee in stroops (i128)
    CreationFee(i128),

    /// Emergency pause flag — when true, sensitive operations are halted
    Paused(bool),

    /// Native XLM token contract address
    XLMToken(Address),

    // ── Global counters ─────────────────────────────────────────────────────
    /// Monotonically increasing event counter → u64
    EventCounter(u64),

    /// Monotonically increasing match counter → u64
    MatchCounter(u64),

    /// Monotonically increasing prediction counter → u64
    PredictionCounter(u64),

    // ── Core entity keys ────────────────────────────────────────────────────
    /// Core event data keyed by event_id
    Event(u64),

    /// Individual match keyed by match_id
    Match(u64),

    /// A user's prediction keyed by prediction_id
    Prediction(u64),

    // ── Relationship / index keys ────────────────────────────────────────────
    /// Vec<u64> of match IDs belonging to an event  (event_id)
    EventMatches(u64),

    /// Vec<u64> of prediction IDs for a match  (match_id)
    MatchPredictions(u64),

    /// Vec<u64> of prediction IDs a user has placed in an event  (user, event_id)
    UserPredictions(Address, u64),

    /// Vec<Address> of participants for an event  (event_id)
    EventParticipants(u64),

    /// Vec<(Address, i128)> snapshot of prize-pool payouts for a finalized
    /// event  (event_id). Written once by `finalize_event`.
    EventPayouts(u64),

    // ── Initialization sentinel ──────────────────────────────────────────────
    /// Set to `true` once `initialize` has been called; prevents re-init.
    Initialized,

    // ── Canonical address lookups (no-payload keys for retrieval) ────────────
    /// Current treasury address — updated by set_treasury; used for fee routing.
    CurrentTreasury,

    /// Current AI agent address — updated by set_ai_agent; used for oracle auth.
    CurrentAIAgent,
    /// Current admin address — set during initialize for canonical retrieval.
    CurrentAdmin,

    // ── Verification keys (#790–#793) ────────────────────────────────────────
    /// Verification status for an address — true = verified, false = not verified.
    VerifiedAddresses(Address),

    // ── Event invite code index (#795, #1699) ────────────────────────────────
    /// Maps an 8-character invite code Symbol → its [`InviteCodeData`],
    /// which carries the event_id plus expiry/usage-cap state.
    InviteCode(Symbol),

    // ── Canonical XLM token key (#794) ───────────────────────────────────────
    /// Current XLM token contract address — set during initialize.
    CurrentXLMToken,

    // ── Weighted standings keys (#1311) ──────────────────────────────────────
    /// A participant's accumulated weighted score components  (user, event_id)
    ParticipantScore(Address, u64),

    /// Vec<StandingEntry> ranked weighted standings snapshot for an event
    /// (event_id). Recomputed on `submit_match_result` and `finalize_event`.
    EventStandings(u64),

    // ── Staged prize claims & clawback (#1312) ───────────────────────────────
    /// A winner's staged prize allocation for an event  (winner, event_id).
    /// Written once by `finalize_event`; settled exactly once by either
    /// `claim_prize` or `clawback_unclaimed`.
    PrizeAllocation(Address, u64),

    /// Unix timestamp after which unclaimed allocations may be swept to
    /// treasury via `clawback_unclaimed`  (event_id). Written once by
    /// `finalize_event`.
    ClaimDeadline(u64),

    // ── M-of-N event verification (#1358) ────────────────────────────────────
    /// Vec<Address> of the configured verifier signer set (the "N"). Written
    /// by `admin::set_verifier_config`.
    VerifierSigners,

    /// Number of distinct signers required before an event is considered
    /// verified (the "M"). Written by `admin::set_verifier_config`.
    VerifierThreshold,

    /// Vec<Address> of distinct verifier signers who have submitted
    /// verification for an event so far  (event_id). Written by
    /// `verification::submit_verification`.
    EventVerificationSigners(u64),

    // ── Oracle consensus (#oracle-quorum) ────────────────────────────────────
    /// Minimum number of oracle submissions required before a match may be
    /// finalized  (match_id) → u32. Falls back to
    /// [`DEFAULT_ORACLE_QUORUM`] when unset.
    MatchQuorum(u64),

    /// Recorded oracle submissions for a match  (match_id) →
    /// Vec<OracleSubmission>. Order of insertion is preserved so the
    /// deterministic tie-break (earliest submission wins) is stable across
    /// runs.
    MatchSubmissions(u64),

    /// Finalized consensus outcome for a match  (match_id) → MatchResult.
    /// Written once by `finalize`.
    MatchOutcome(u64),

    // ── Verifier signature keys (#1705) ──────────────────────────────────────
    /// The raw ed25519 public key (32 bytes) bound to a configured verifier
    /// signer's `Address`  (signer). Written by `admin::set_verifier_config`.
    /// `verification::submit_verification` verifies the caller's signature
    /// against this key rather than trusting `require_auth` alone, since a
    /// detached ed25519 signature can be checked against a payload bound to
    /// the specific event being verified.
    VerifierPublicKey(Address),

    // ── Multi-source oracle aggregation (#1347) ──────────────────────────────
    /// Vec<Address> of addresses authorized to submit numeric oracle values.
    /// Written by `oracle::configure_oracle_sources`.
    OracleSources,

    /// Minimum number of distinct oracle sources required before their
    /// submissions can be aggregated into a median. Written by
    /// `oracle::configure_oracle_sources`.
    OracleMinSources,

    /// Per-source stake-weights for weighted match-result consensus → a
    /// `Map<Address, u32>` from an oracle source to its configured weight.
    /// Sources absent from the map contribute [`DEFAULT_ORACLE_WEIGHT`].
    /// Written by `oracle::configure_oracle_weights`.
    OracleWeights,

    /// Vec<OracleSubmission> of numeric values submitted by authorized
    /// oracle sources for a match  (match_id). Written by
    /// `oracle::submit_oracle_value`.
    OracleSubmissions(u64),

    /// Per-event override of the oracle consensus threshold  (event_id): the
    /// number of distinct oracle sources that must agree on a scoreline
    /// before `oracle::propose_match_result` finalizes a match in this event.
    /// Absent means the global `OracleMinSources` applies. Written by
    /// `oracle::set_event_consensus_threshold` (#2202).
    EventConsensusThreshold(u64),

    // ── Finalization challenge bond (#1344) ──────────────────────────────────
    /// Bond locked by the caller of `finalize_event` for an event  (event_id).
    /// Settled either by `challenge_finalization` (slash to treasury) or by
    /// `settle_finalization_bond` (return to finalizer after the window).
    FinalizationBond(u64),

    // ── Two-step admin handover (#1356) ──────────────────────────────────────
    /// Pending admin nominee awaiting acceptance. Absent when no nomination
    /// is outstanding. Written by `nominate_admin`, cleared by `accept_admin`
    /// or `cancel_admin_nomination`.
    PendingAdmin,

    // ── Creator revenue share vesting ────────────────────────────────────────
    /// A creator's staged vesting schedule for an event's leftover prize-pool
    /// revenue  (creator, event_id). Written once by `finalize::finalize_event`,
    /// settled via `fee::claim_vested_revenue` or `fee::forfeit_creator_vesting`.
    CreatorVesting(Address, u64),

    /// Share (bps, 0-10000) of a creator's event revenue that is locked into
    /// a vesting schedule instead of paid immediately. `0` (default) means no
    /// vesting — fully immediate payout. Written by
    /// `fee::set_creator_vesting_config`.
    CreatorVestShareBps,

    /// Lock period (seconds) over which a creator's vested revenue linearly
    /// unlocks. Written by `fee::set_creator_vesting_config`.
    CreatorVestingPeriodSeconds,

    // ── Event match lock windows ──────────────────────────────────────────────
    /// Lock lead-time (seconds before `match_time`) before which predictions
    /// must be placed. `0` (default) means predictions lock exactly at
    /// `match_time`. Written by `admin::set_prediction_lock_lead_seconds`.
    PredictionLockLeadSeconds,

    /// Edit grace window (seconds before `match_time`) after which predictions
    /// can no longer be edited (#2205). Absent (default) means the per-match
    /// `prediction_lock_time` governs the edit deadline instead. When set, it
    /// is bounded to
    /// `[MIN_PREDICTION_EDIT_GRACE_SECONDS, MAX_PREDICTION_EDIT_GRACE_SECONDS]`
    /// and the edit deadline becomes `match_time - grace`. Written by
    /// `admin::set_prediction_edit_grace_seconds`.
    PredictionEditGraceSeconds,

    // ── Oracle consensus result proposals (#1698) ────────────────────────────
    /// Vec<MatchResultSubmission> of scoreline proposals submitted by
    /// authorized oracle sources for a match, awaiting consensus  (match_id).
    /// Written by `oracle::propose_match_result`; cleared implicitly once the
    /// match is finalized (no further submissions are accepted).
    MatchResultProposals(u64),

    // ── Per-match M-of-N verifier threshold (#1515) ──────────────────────────
    /// An oracle-submitted scoreline for a match, staged pending M-of-N
    /// verifier sign-off (`admin::get_verifier_threshold`)  (match_id).
    /// Written by `oracle::submit_match_result` when a threshold is
    /// configured; consumed and removed by
    /// `verification::submit_match_verification` once the threshold is met.
    PendingMatchResult(u64),

    /// Vec<Address> of distinct verifier signers who have submitted
    /// verification for a match's pending result so far  (match_id). Written
    /// by `verification::submit_match_verification`.
    MatchVerificationSigners(u64),

    /// Revocation marker for an invite code. Kept separate from
    /// [`InviteCodeData`] so existing invite records remain readable.
    InviteRevoked(Symbol),

    // ── Bounded match-result overturn window ─────────────────────────────────
    /// Ledger timestamp at which a match's result became final  (match_id) →
    /// u64. Written once, either by `finalize::finalize_match_result` after
    /// the overturn window closes, or by `finalize::finalize_event` for every
    /// match of the event. Its presence makes the result immutable.
    MatchResultFinalizedAt(u64),
}

// ---------------------------------------------------------------------------
// InviteCodeData (#1699)
// ---------------------------------------------------------------------------

/// Redemption state for a single invite code, stored under
/// `DataKey::InviteCode(code)`.
///
/// `expires_at == 0` means the code never expires; `max_uses == 0` means the
/// code has no redemption cap. Both defaults preserve the original
/// unrestricted invite-code behaviour for events that never configure limits.
/// Revocation is stored separately so existing records remain compatible.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InviteCodeData {
    /// The event this code grants entry to.
    pub event_id: u64,

    /// Unix timestamp after which the code is rejected. `0` = never expires.
    pub expires_at: u64,

    /// Maximum number of successful redemptions allowed. `0` = unlimited.
    pub max_uses: u32,

    /// Number of times the code has been successfully redeemed so far.
    pub use_count: u32,
}

impl InviteCodeData {
    /// A fresh, unrestricted invite code for `event_id`.
    pub fn new(event_id: u64) -> Self {
        Self {
            event_id,
            expires_at: 0,
            max_uses: 0,
            use_count: 0,
        }
    }

    /// `true` once `current_time >= expires_at` (never, when `expires_at == 0`).
    pub fn is_expired(&self, current_time: u64) -> bool {
        self.expires_at != 0 && current_time >= self.expires_at
    }

    /// `true` once `use_count >= max_uses` (never, when `max_uses == 0`).
    pub fn is_at_cap(&self) -> bool {
        self.max_uses != 0 && self.use_count >= self.max_uses
    }
}

// ---------------------------------------------------------------------------
// InviteCodeInfo (#1514)
// ---------------------------------------------------------------------------

/// Read-only view of an invite code's redemption state, returned by
/// `invite::get_invite_code_info`. Computed from the stored
/// [`InviteCodeData`] as of the current ledger time rather than cached.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InviteCodeInfo {
    /// The event this code grants entry to.
    pub event_id: u64,

    /// Unix timestamp after which the code is rejected. `0` = never expires.
    pub expires_at: u64,

    /// Maximum number of successful redemptions allowed. `0` = unlimited.
    pub max_uses: u32,

    /// Number of times the code has been successfully redeemed so far.
    pub use_count: u32,

    /// `max_uses - use_count`, or `u32::MAX` when `max_uses == 0`
    /// (unlimited).
    pub remaining_uses: u32,

    /// `true` when the code is currently redeemable — not expired, revoked,
    /// or at its use cap, as of the current ledger time.
    pub is_valid: bool,
}

// ---------------------------------------------------------------------------
// Event
// ---------------------------------------------------------------------------

/// Core event struct — all information about a creator's prediction event.
///
/// Stored under `DataKey::Event(event_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Event {
    /// Auto-incremented unique identifier
    pub event_id: u64,

    /// Address of the creator; only they can manage the event
    pub creator: Address,

    /// Human-readable title (max `MAX_TITLE_LEN` chars)
    pub title: String,

    /// Full description / rules (max `MAX_DESCRIPTION_LEN` chars)
    pub description: String,

    /// XLM fee (in stroops) the creator paid to create the event
    pub creation_fee_paid: i128,

    /// Unix timestamp when the event was created
    pub created_at: u64,

    /// Unix timestamp when the event starts accepting predictions
    pub start_time: u64,

    /// Unix timestamp when the event ends and no more predictions are accepted
    pub end_time: u64,

    /// Whether the event is open for new predictions
    pub is_active: bool,

    /// Whether the event has been cancelled
    pub is_cancelled: bool,

    /// 8-character invite code used for private events
    pub invite_code: Symbol,

    /// Hard cap on participants (0 = unlimited)
    pub max_participants: u32,

    /// Current number of confirmed participants
    pub participant_count: u32,

    /// Number of matches that belong to this event
    pub match_count: u32,

    /// XLM prize pool (in stroops) escrowed in the contract for winners.
    /// `0` means this is a "fun event" with no payouts. Grows as paid
    /// participants join (see `entry_fee`).
    pub prize_pool: i128,

    /// XLM fee (in stroops) each participant pays to join. `0` = free to join.
    /// When non-zero, the fee is collected on `join_event` and added to
    /// `prize_pool`.
    pub entry_fee: i128,

    /// Percentage of the prize pool awarded to each leaderboard rank, in
    /// 1-based rank order (index 0 → rank 1). Each entry is 1–100 and the
    /// entries sum to `REWARD_PERCENT_TOTAL` when `prize_pool > 0`; the vector
    /// is empty when `prize_pool == 0`.
    pub reward_distribution: Vec<u32>,

    /// Whether the prize pool has been distributed / the event closed out.
    pub is_finalized: bool,
}

impl Event {
    /// Construct a new active, uncancelled event.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        event_id: u64,
        creator: Address,
        title: String,
        description: String,
        creation_fee_paid: i128,
        created_at: u64,
        start_time: u64,
        end_time: u64,
        invite_code: Symbol,
        max_participants: u32,
        prize_pool: i128,
        reward_distribution: Vec<u32>,
        entry_fee: i128,
    ) -> Self {
        Self {
            event_id,
            creator,
            title,
            description,
            creation_fee_paid,
            created_at,
            start_time,
            end_time,
            is_active: true,
            is_cancelled: false,
            invite_code,
            max_participants,
            participant_count: 0,
            match_count: 0,
            prize_pool,
            entry_fee,
            reward_distribution,
            is_finalized: false,
        }
    }

    /// `true` once `current_time >= end_time`.
    pub fn has_ended(&self, current_time: u64) -> bool {
        current_time >= self.end_time
    }

    /// `true` if `time` falls within `[start_time, end_time]` (inclusive).
    pub fn is_within_window(&self, time: u64) -> bool {
        time >= self.start_time && time <= self.end_time
    }

    /// Return the submission deadline timestamp for oracle results (#2010).
    pub fn submission_deadline(&self) -> u64 {
        self.end_time
    }

    /// Returns `true` when the event can still accept new participants.
    pub fn can_accept_participants(&self) -> bool {
        if !self.is_active || self.is_cancelled {
            return false;
        }
        // max_participants == 0 means unlimited
        self.max_participants == 0 || self.participant_count < self.max_participants
    }

    /// Close the event for new predictions without cancelling it.
    pub fn deactivate(&mut self) {
        self.is_active = false;
    }

    /// Cancel the event entirely.
    pub fn cancel(&mut self) {
        self.is_active = false;
        self.is_cancelled = true;
    }

    /// Register a new participant.  Returns `Err` if the event is full or inactive.
    pub fn add_participant(&mut self) -> Result<(), &'static str> {
        if self.is_cancelled {
            return Err("Event is cancelled");
        }
        if !self.is_active {
            return Err("Event is not active");
        }
        if self.max_participants > 0 && self.participant_count >= self.max_participants {
            return Err("Event has reached maximum participants");
        }
        self.participant_count += 1;
        Ok(())
    }

    /// Increment the match counter when a new match is added.
    pub fn add_match(&mut self) {
        self.match_count += 1;
    }

    /// Age of the event in seconds relative to `current_timestamp`.
    pub fn get_age_seconds(&self, current_timestamp: u64) -> u64 {
        current_timestamp.saturating_sub(self.created_at)
    }

    /// Validate title and description lengths.
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.title.is_empty() {
            return Err("Title cannot be empty");
        }
        if self.title.len() > MAX_TITLE_LEN {
            return Err("Title exceeds maximum length");
        }
        if self.description.len() > MAX_DESCRIPTION_LEN {
            return Err("Description exceeds maximum length");
        }
        Ok(())
    }

    /// Returns true when the title length is within the 200-character limit.
    pub fn is_valid_title(title: &String) -> bool {
        title.len() <= MAX_TITLE_LEN
    }

    /// Returns true when the description length is within the 1000-character limit.
    pub fn is_valid_description(description: &String) -> bool {
        description.len() <= MAX_DESCRIPTION_LEN
    }
}

// ---------------------------------------------------------------------------
// Match
// ---------------------------------------------------------------------------

/// A single prediction match within an event.
///
/// Stored under `DataKey::Match(match_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Match {
    /// Unique identifier (global, assigned via MatchCounter)
    pub match_id: u64,

    /// ID of the parent event
    pub event_id: u64,

    /// Name of the first team / option (max `MAX_TEAM_NAME_LEN` chars)
    pub team_a: String,

    /// Name of the second team / option (max `MAX_TEAM_NAME_LEN` chars)
    pub team_b: String,

    /// Scheduled start time (Unix timestamp in seconds)
    pub match_time: u64,

    /// Whether a result has been submitted
    pub result_submitted: bool,

    /// The winning outcome; `None` until a result is submitted.
    /// Stored as `Option<u32>` (0=TeamA, 1=TeamB, 2=Draw) because Soroban's
    /// `#[contracttype]` does not support `Option<EnumType>` directly.
    /// Derived from home_score and away_score.
    pub winning_team: Option<u32>,

    /// Address of the oracle / admin that submitted the result
    pub submitted_by: Option<Address>,

    /// Unix timestamp when the result was submitted
    pub submitted_at: Option<u64>,

    /// Final score for team A (home team)
    pub home_score: Option<u32>,

    /// Final score for team B (away team)
    pub away_score: Option<u32>,

    /// Points multiplier for this match (1 = normal, 2 = double, 3 = triple).
    /// Must be in the range 1..=MAX_POINTS_MULTIPLIER. Grading multiplies the
    /// base points by this value so a 2× final can award 0 / 2 / 8 points.
    pub points_multiplier: u32,

    /// Unix timestamp after which predictions are no longer accepted for
    /// this match. Computed at creation as
    /// `match_time.saturating_sub(lock_lead_seconds)`, using the
    /// contract-wide `DataKey::PredictionLockLeadSeconds` in effect at that
    /// time. Enforced by `prediction::submit_prediction`.
    pub prediction_lock_time: u64,
}

impl Match {
    /// Create a new pending match.
    ///
    /// `lock_lead_seconds` is the configured lock lead-time
    /// (`admin::get_prediction_lock_lead_seconds`); `prediction_lock_time` is
    /// computed as `match_time.saturating_sub(lock_lead_seconds)` and stored
    /// so it can be read back without re-deriving it from a config value that
    /// may change later.
    pub fn new(
        match_id: u64,
        event_id: u64,
        team_a: String,
        team_b: String,
        match_time: u64,
        points_multiplier: u32,
        lock_lead_seconds: u64,
    ) -> Self {
        Self {
            match_id,
            event_id,
            team_a,
            team_b,
            match_time,
            result_submitted: false,
            winning_team: None,
            submitted_by: None,
            submitted_at: None,
            home_score: None,
            away_score: None,
            points_multiplier,
            prediction_lock_time: match_time.saturating_sub(lock_lead_seconds),
        }
    }

    // -----------------------------------------------------------------------
    // Result management
    // -----------------------------------------------------------------------

    /// Submit a result for this match.
    ///
    /// # Errors
    /// Returns `Err` if a result has already been submitted.
    pub fn submit_result(
        &mut self,
        result: MatchResult,
        submitted_by: Address,
        timestamp: u64,
    ) -> Result<(), &'static str> {
        if self.result_submitted {
            return Err("Result already submitted for this match");
        }
        self.winning_team = Some(result.to_u32());
        self.submitted_by = Some(submitted_by);
        self.submitted_at = Some(timestamp);
        self.result_submitted = true;
        Ok(())
    }

    /// Return the winning `MatchResult`, or `None` if not yet submitted.
    pub fn get_winner(&self) -> Option<MatchResult> {
        self.winning_team.and_then(MatchResult::from_u32)
    }

    /// `true` once a result has been recorded.
    pub fn is_completed(&self) -> bool {
        self.result_submitted
    }

    // -----------------------------------------------------------------------
    // Timing helpers
    // -----------------------------------------------------------------------

    /// `true` if `current_time >= match_time`.
    pub fn has_started(&self, current_time: u64) -> bool {
        current_time >= self.match_time
    }

    /// `true` if the match has started but no result has been submitted yet.
    pub fn is_ready_for_result(&self, current_time: u64) -> bool {
        self.has_started(current_time) && !self.result_submitted
    }

    /// Seconds until the match starts; 0 if already started.
    pub fn time_until_start(&self, current_time: u64) -> u64 {
        self.match_time.saturating_sub(current_time)
    }

    /// Seconds since the result was submitted; 0 if no result yet.
    pub fn time_since_result(&self, current_time: u64) -> u64 {
        match self.submitted_at {
            Some(t) => current_time.saturating_sub(t),
            None => 0,
        }
    }

    // -----------------------------------------------------------------------
    // Prediction window
    // -----------------------------------------------------------------------

    /// `true` if predictions are still open.
    ///
    /// Predictions close `prediction_cutoff_minutes` before `match_time` and
    /// are always closed once a result has been submitted.
    pub fn allows_predictions(&self, current_time: u64, prediction_cutoff_minutes: u64) -> bool {
        let cutoff = self
            .match_time
            .saturating_sub(prediction_cutoff_minutes * 60);
        current_time < cutoff && !self.result_submitted
    }

    // -----------------------------------------------------------------------
    // Validation
    // -----------------------------------------------------------------------

    /// Validate team names and internal state consistency.
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.team_a.is_empty() {
            return Err("Team A name cannot be empty");
        }
        if self.team_a.len() > MAX_TEAM_NAME_LEN {
            return Err("Team A name exceeds maximum length");
        }
        if self.team_b.is_empty() {
            return Err("Team B name cannot be empty");
        }
        if self.team_b.len() > MAX_TEAM_NAME_LEN {
            return Err("Team B name exceeds maximum length");
        }
        if self.team_a == self.team_b {
            return Err("Team names must be different");
        }

        // Result consistency
        if self.result_submitted {
            if self.winning_team.is_none() {
                return Err("Result submitted but winning_team is None");
            }
            if self.submitted_by.is_none() {
                return Err("Result submitted but submitted_by is None");
            }
            if self.submitted_at.is_none() {
                return Err("Result submitted but submitted_at is None");
            }
            if let Some(v) = self.winning_team {
                if v > 2 {
                    return Err("winning_team value must be 0 (TeamA), 1 (TeamB), or 2 (Draw)");
                }
            }
        } else {
            if self.winning_team.is_some() {
                return Err("winning_team set but result_submitted is false");
            }
            if self.submitted_at.is_some() {
                return Err("submitted_at set but result_submitted is false");
            }
        }

        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Prediction
// ---------------------------------------------------------------------------

/// A user's prediction for a single match inside an event.
///
/// Stored under `DataKey::Prediction(prediction_id)`.
///
/// The `predicted_outcome` field uses a `Symbol` with one of three values:
/// `"TEAM_A"`, `"TEAM_B"`, or `"DRAW"` (see `OUTCOME_*` constants).
/// It is now derived from `predicted_home_score` and `predicted_away_score` at submission
/// time for backward compatibility.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Prediction {
    /// Global unique identifier assigned via PredictionCounter
    pub prediction_id: u64,

    /// Match this prediction is for
    pub match_id: u64,

    /// Parent event identifier
    pub event_id: u64,

    /// Address of the user who placed this prediction
    pub predictor: Address,

    /// Predicted outcome: Symbol of "TEAM_A", "TEAM_B", or "DRAW" (derived, kept for backward compatibility)
    pub predicted_outcome: Symbol,

    /// Predicted score for team A (home team)
    pub predicted_home_score: u32,

    /// Predicted score for team B (away team)
    pub predicted_away_score: u32,

    /// Unix timestamp when the prediction was submitted
    pub predicted_at: u64,

    /// `Some(true)` = correct 1X2 result, `Some(false)` = wrong result, `None` = not yet graded
    /// This tracks whether the result (1X2) was correct, separate from exact score.
    pub is_correct: Option<bool>,

    /// Points earned: `None` until graded, then `Some(0|1|4)` based on accuracy
    /// - 0 = wrong result
    /// - 1 = correct result, wrong score
    /// - 4 = exact score (includes result point)
    pub points_earned: Option<u32>,
}

impl Prediction {
    /// Create a new ungraded prediction from a scoreline.
    pub fn new(
        prediction_id: u64,
        match_id: u64,
        event_id: u64,
        predictor: Address,
        predicted_home_score: u32,
        predicted_away_score: u32,
        predicted_at: u64,
        env: &soroban_sdk::Env,
    ) -> Self {
        let predicted_outcome =
            MatchResult::from_scores(predicted_home_score, predicted_away_score).to_u8();
        let outcome_symbol = match predicted_outcome {
            0 => Symbol::new(env, OUTCOME_TEAM_A),
            1 => Symbol::new(env, OUTCOME_TEAM_B),
            _ => Symbol::new(env, OUTCOME_DRAW),
        };

        Self {
            prediction_id,
            match_id,
            event_id,
            predictor,
            predicted_outcome: outcome_symbol,
            predicted_home_score,
            predicted_away_score,
            predicted_at,
            is_correct: None,
            points_earned: None,
        }
    }

    /// Validate that `predicted_outcome` is one of the three legal symbols.
    ///
    /// Valid values: `"TEAM_A"`, `"TEAM_B"`, `"DRAW"`.
    pub fn validate_outcome(env: &soroban_sdk::Env, outcome: &Symbol) -> Result<(), &'static str> {
        let team_a = Symbol::new(env, OUTCOME_TEAM_A);
        let team_b = Symbol::new(env, OUTCOME_TEAM_B);
        let draw = Symbol::new(env, OUTCOME_DRAW);

        if *outcome == team_a || *outcome == team_b || *outcome == draw {
            Ok(())
        } else {
            Err("predicted_outcome must be TEAM_A, TEAM_B, or DRAW")
        }
    }

    /// Grade this prediction against the actual match result.
    ///
    /// Awards base points multiplied by `points_multiplier`:
    /// - 0 points if result is wrong
    /// - 1 × multiplier if result is correct but score is wrong
    /// - 4 × multiplier if score is exactly correct (1 for result + 3 for exact score)
    pub fn grade(&mut self, actual_home: u32, actual_away: u32, points_multiplier: u32) {
        let actual_result = MatchResult::from_scores(actual_home, actual_away);
        let predicted_result =
            MatchResult::from_scores(self.predicted_home_score, self.predicted_away_score);

        let result_correct = predicted_result == actual_result;
        let exact_correct =
            self.predicted_home_score == actual_home && self.predicted_away_score == actual_away;

        self.is_correct = Some(result_correct);
        let base_points = if exact_correct {
            POINTS_CORRECT_RESULT + POINTS_EXACT_SCORE
        } else if result_correct {
            POINTS_CORRECT_RESULT
        } else {
            0
        };
        self.points_earned = Some(base_points * points_multiplier);
    }

    /// `true` if the prediction has been graded and was correct.
    pub fn is_winner(&self) -> bool {
        self.is_correct == Some(true)
    }

    /// Returns `true` if `predicted_at` is strictly before `match_time`.
    ///
    /// Used to verify the prediction was placed before the match started.
    pub fn is_before_match_time(&self, match_time: u64) -> bool {
        self.predicted_at < match_time
    }
}

// ---------------------------------------------------------------------------
// LeaderboardEntry
// ---------------------------------------------------------------------------

/// Ranked leaderboard entry for an event participant.
///
/// Represents a user's performance in an event with full ranking information
/// and deterministic tie-breaking. This replaces the binary Winner model to
/// support top-N prize splits and flexible reward distributions.
///
/// ## Documented tie-break order
/// Applied consistently by [`LeaderboardEntry::outranks`] and every ranking
/// path that builds the leaderboard:
/// 1. Higher `total_points` (descending)
/// 2. Lower `tie_break_key` — earliest prediction submission timestamp (ascending)
/// 3. Smaller `user` address (ascending, final deterministic key)
///
/// Stored in Vec<LeaderboardEntry> (typically temporary, computed on-demand).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LeaderboardEntry {
    /// Address of the participant
    pub user: Address,

    /// Event identifier
    pub event_id: u64,

    /// Total points earned from all predictions (0, 1, or 4 per match)
    pub total_points: u32,

    /// Number of predictions with correct 1X2 result
    pub correct_results: u32,

    /// Number of predictions with exact scoreline (4-point predictions)
    pub exact_scores: u32,

    /// Total number of predictions this user submitted for the event
    pub matches_played: u32,

    /// Unix timestamp of this user's most recent prediction (informational).
    pub last_prediction_time: u64,

    /// Deterministic tie-break key: the earliest prediction submission time for
    /// this participant in the event (`u64::MAX` when they have none).
    /// Stored alongside the entry so clients can audit ranking without
    /// recomputing (#1343).
    pub tie_break_key: u64,

    /// 1-based rank after sorting (1 is the top-ranked participant).
    /// Set by `get_event_leaderboard` after sorting all entries.
    pub rank: u32,
}

impl LeaderboardEntry {
    /// Construct a new leaderboard entry (rank will be assigned later).
    pub fn new(
        user: Address,
        event_id: u64,
        total_points: u32,
        correct_results: u32,
        exact_scores: u32,
        matches_played: u32,
        last_prediction_time: u64,
        tie_break_key: u64,
    ) -> Self {
        Self {
            user,
            event_id,
            total_points,
            correct_results,
            exact_scores,
            matches_played,
            last_prediction_time,
            tie_break_key,
            rank: 0, // Will be assigned during leaderboard finalization
        }
    }

    /// Returns `true` if this entry outranks `other` according to the
    /// documented tie-break order:
    /// 1. Higher `total_points`
    /// 2. Earlier submission (`tie_break_key`, lower timestamp)
    /// 3. Smaller address (final deterministic tiebreaker)
    pub fn outranks(&self, other: &LeaderboardEntry) -> bool {
        if self.total_points != other.total_points {
            return self.total_points > other.total_points;
        }
        if self.tie_break_key != other.tie_break_key {
            return self.tie_break_key < other.tie_break_key;
        }
        self.user < other.user
    }
}

// ---------------------------------------------------------------------------
// PrizeAllocation (#1312)
// ---------------------------------------------------------------------------

/// A winner's staged prize-pool allocation, recorded by `finalize_event` in
/// place of an immediate transfer.
///
/// Settled exactly once, through either path:
/// * the winner calls `claim_prize`, transferring `amount` to themselves, or
/// * anyone calls `clawback_unclaimed` after the event's claim deadline,
///   sweeping any still-unclaimed allocation to treasury.
///
/// `claimed` guards both paths against a second settlement, so a claim
/// attempted after a clawback (or vice versa) is rejected identically to a
/// plain double-claim.
///
/// Stored under `DataKey::PrizeAllocation(winner, event_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PrizeAllocation {
    /// Address of the allocated winner
    pub winner: Address,

    /// Event identifier
    pub event_id: u64,

    /// XLM amount (in stroops) allocated to this winner
    pub amount: i128,

    /// `true` once settled — either claimed by the winner or clawed back to
    /// treasury.
    pub claimed: bool,
}

// ---------------------------------------------------------------------------
// ParticipantScore (#1311)
// ---------------------------------------------------------------------------

/// A participant's accumulated weighted score for an event, broken into its
/// components for transparency.
///
/// Invariant: `weighted_score = base_component + timing_component +
/// underdog_component`. All weighted values are in point-basis-point units
/// (see [`WEIGHT_BASE_BPS`] and [`weighted_contribution`]).
///
/// Stored under `DataKey::ParticipantScore(user, event_id)` and rebuilt from
/// scratch on every standings recomputation, so repeated recomputation over
/// the same graded predictions always yields the same value.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ParticipantScore {
    /// Address of the participant
    pub user: Address,

    /// Event identifier
    pub event_id: u64,

    /// Total weighted score — sum of the three components below
    pub weighted_score: u64,

    /// Σ points_earned × WEIGHT_BASE_BPS over all correct predictions
    pub base_component: u64,

    /// Σ early-prediction bonuses (see [`EARLY_PREDICTION_BONUS_BPS`])
    pub timing_component: u64,

    /// Σ against-the-crowd bonuses (see [`UNDERDOG_BONUS_BPS`])
    pub underdog_component: u64,

    /// Number of predictions graded with a correct 1X2 result
    pub correct_count: u32,

    /// Ledger timestamp at which the participant's weighted score last
    /// increased — i.e. the `submitted_at` of the most recent match result
    /// that added to their score. `0` when they have not scored yet.
    /// Retained for transparency: the latest result submission that increased
    /// this score.
    pub achieved_at: u64,
}

impl ParticipantScore {
    /// A zeroed score for a participant who has not scored yet.
    pub fn zero(user: Address, event_id: u64) -> Self {
        Self {
            user,
            event_id,
            weighted_score: 0,
            base_component: 0,
            timing_component: 0,
            underdog_component: 0,
            correct_count: 0,
            achieved_at: 0,
        }
    }
}

// ---------------------------------------------------------------------------
// StandingEntry (#1311)
// ---------------------------------------------------------------------------

/// One row of an event's ranked weighted standings.
///
/// Stored in `Vec<StandingEntry>` under `DataKey::EventStandings(event_id)`,
/// sorted best-first with ranks assigned 1..N.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StandingEntry {
    /// Address of the participant
    pub user: Address,

    /// Event identifier
    pub event_id: u64,

    /// Total weighted score (point-basis-point units)
    pub weighted_score: u64,

    /// Number of correct predictions
    pub correct_count: u32,

    /// Timestamp the participant last increased their score (0 = never)
    pub achieved_at: u64,

    /// 1-based rank after sorting (1 is the top-ranked participant)
    pub rank: u32,
}

impl StandingEntry {
    /// Returns `true` if this entry outranks `other`, using each participant's
    /// earliest prediction submission timestamp as the secondary key.
    ///
    /// Deterministic tie-break ordering, applied in order:
    /// 1. Higher `weighted_score` wins.
    /// 2. On tie: earlier prediction submission wins.
    /// 3. On tie: smaller address wins.
    pub fn outranks(
        &self,
        other: &StandingEntry,
        self_earliest_submission: u64,
        other_earliest_submission: u64,
    ) -> bool {
        if self.weighted_score != other.weighted_score {
            return self.weighted_score > other.weighted_score;
        }
        if self_earliest_submission != other_earliest_submission {
            return self_earliest_submission < other_earliest_submission;
        }
        self.user < other.user
    }
}

// ---------------------------------------------------------------------------
// OracleSubmission (#1347)
// ---------------------------------------------------------------------------

/// A single numeric value submitted by an authorized oracle source for a
/// match, contributing to the median aggregation computed by
/// `oracle::compute_oracle_median`.
///
/// Stored in `Vec<OracleSubmission>` under `DataKey::OracleSubmissions(match_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleSubmission {
    /// Address of the authorized oracle source that submitted this value.
    pub source: Address,

    /// Match this submission contributes a resolution value for.
    pub match_id: u64,

    /// The submitted numeric value.
    pub value: i128,

    /// Unix timestamp when the value was submitted.
    pub submitted_at: u64,
}

// ---------------------------------------------------------------------------
// MatchResultSubmission (#1698)
// ---------------------------------------------------------------------------

/// A single scoreline proposal submitted by an authorized oracle source for a
/// match, contributing toward the agreement threshold checked by
/// `oracle::propose_match_result`.
///
/// Stored in `Vec<MatchResultSubmission>` under
/// `DataKey::MatchResultProposals(match_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MatchResultSubmission {
    /// Address of the authorized oracle source that submitted this proposal.
    pub source: Address,

    /// Match this proposal resolves.
    pub match_id: u64,

    /// Proposed final score for team A (home team).
    pub home_score: u32,

    /// Proposed final score for team B (away team).
    pub away_score: u32,

    /// Unix timestamp when the proposal was submitted.
    pub submitted_at: u64,
}

// ---------------------------------------------------------------------------
// PendingMatchResult (#1515)
// ---------------------------------------------------------------------------

/// An oracle-submitted scoreline staged pending M-of-N verifier sign-off.
///
/// Written by `oracle::submit_match_result` in place of finalizing
/// immediately, whenever `admin::get_verifier_threshold` is non-zero (a
/// threshold of `0` — never configured — preserves the legacy single-oracle
/// behaviour, finalizing immediately with no staging). Consumed and removed
/// by `verification::submit_match_verification` once enough distinct
/// verifier signers have submitted for this match.
///
/// Stored under `DataKey::PendingMatchResult(match_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PendingMatchResult {
    /// The match this staged result resolves.
    pub match_id: u64,

    /// Final score for team A (home team), as submitted by the oracle.
    pub home_score: u32,

    /// Final score for team B (away team), as submitted by the oracle.
    pub away_score: u32,

    /// Address that originally submitted this scoreline via
    /// `oracle::submit_match_result`.
    pub submitted_by: Address,

    /// Unix timestamp the scoreline was originally submitted.
    pub submitted_at: u64,
}

// ---------------------------------------------------------------------------
// FinalizationBond (#1344)
// ---------------------------------------------------------------------------

/// Bond locked by a finalizer when calling `finalize_event`.
///
/// Documented slash rule: on a successful challenge, **100%** of `bond` is
/// transferred to the contract treasury. If the challenge window closes
/// without a successful challenge, the full `bond` is returned to
/// `finalizer`.
///
/// Stored under `DataKey::FinalizationBond(event_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FinalizationBond {
    /// Event this bond secures.
    pub event_id: u64,

    /// Address that called `finalize_event` and locked the bond.
    pub finalizer: Address,

    /// Bond amount in stroops (always [`FINALIZATION_BOND_STROOPS`] at lock).
    pub bond: i128,

    /// Ledger timestamp when finalization (and bond lock) occurred.
    pub finalized_at: u64,

    /// `true` once a successful `challenge_finalization` has slashed the bond.
    pub challenged: bool,

    /// `true` once the bond has been returned or slashed (terminal state).
    pub settled: bool,
}

// ---------------------------------------------------------------------------
// CreatorVestingSchedule (creator revenue share vesting)
// ---------------------------------------------------------------------------

/// A creator's staged vesting schedule for their share of an event's leftover
/// prize-pool revenue, recorded by `finalize::finalize_event` in place of
/// paying the vested portion out immediately.
///
/// The vested amount unlocks linearly between `start_time` and `unlock_time`;
/// `fee::claim_vested_revenue` transfers whatever portion has unlocked but not
/// yet been claimed. `fee::forfeit_creator_vesting` settles the schedule
/// early — e.g. when the event's finalization is later invalidated — sweeping
/// whatever remains unclaimed to treasury. Either path sets `settled = true`,
/// a terminal state after which no further claims or forfeitures apply.
///
/// Invariant: `claimed_amount + forfeited_amount <= total_amount`, and once
/// `settled` is true, `claimed_amount + forfeited_amount == total_amount`.
///
/// Stored under `DataKey::CreatorVesting(creator, event_id)`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CreatorVestingSchedule {
    /// Address of the creator this schedule pays out to.
    pub creator: Address,

    /// Event this vesting schedule was staged from.
    pub event_id: u64,

    /// Total amount (stroops) originally scheduled to vest.
    pub total_amount: i128,

    /// Cumulative amount (stroops) claimed so far via `claim_vested_revenue`.
    pub claimed_amount: i128,

    /// Amount (stroops) forfeited via `forfeit_creator_vesting`, if the event
    /// was invalidated before the schedule fully settled.
    pub forfeited_amount: i128,

    /// Unix timestamp the schedule was created (finalization time); the
    /// start of the linear unlock curve.
    pub start_time: u64,

    /// Unix timestamp at which `total_amount` is fully unlocked.
    pub unlock_time: u64,

    /// `true` once the schedule reaches a terminal state (fully claimed or
    /// forfeited). No further claims or forfeitures apply after this.
    pub settled: bool,
}
