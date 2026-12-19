use soroban_sdk::contracterror;

/// Error codes returned by the staking vault.
///
/// NOTE: `#[contracterror]` enums are hard-capped at 50 XDR cases. Group new
/// codes into the existing sections and leave numeric gaps for future growth.
///
/// STABILITY RULE: existing discriminants are frozen. New variants are always
/// appended after the highest existing code. Never renumber, reorder, or remove
/// a variant — doing so would break any client that pattern-matches on the raw
/// `u32` wire value.
#[contracterror]
#[derive(Clone, Debug, Eq, PartialEq, Copy)]
pub enum StakingError {
    // ── Initialization ────────────────────────────────────────────────────────
    /// `initialize` has already been called.
    AlreadyInitialized = 1,
    /// A state-dependent function was called before `initialize`.
    NotInitialized = 2,

    // ── Authorization ─────────────────────────────────────────────────────────
    /// The caller lacks the role required for this operation (admin/fee-source).
    Unauthorized = 3,

    // ── Staking ───────────────────────────────────────────────────────────────
    /// No stake position exists for the given address.
    PositionNotFound = 10,
    /// Stake or unstake amount is zero or negative.
    InvalidAmount = 11,
    /// Requested unstake amount exceeds the staker's staked balance.
    InsufficientStake = 12,
    /// The lock period on this position has not yet elapsed.
    LockNotElapsed = 13,
    /// The supplied lock duration is not one of the configured tiers.
    InvalidLockPeriod = 14,
    /// The lock-tier configuration supplied to `initialize` is empty or not
    /// strictly ordered by ascending duration.
    InvalidTierConfig = 15,

    // ── Rewards / fees ────────────────────────────────────────────────────────
    /// There are no rewards available to claim for this position.
    NothingToClaim = 20,
    /// The vault's token balance is insufficient to settle this transfer.
    InsufficientFunds = 21,
    /// The underlying token transfer failed.
    TransferFailed = 22,

    // ── Unbonding ─────────────────────────────────────────────────────────────
    /// Withdrawal before cooldown period has elapsed.
    WithdrawalLocked = 30,
    /// Penalty configuration exceeds maximum (10_000 bps).
    InvalidPenaltyConfig = 31,
    /// No pending unlock exists for this position (no prior `request_unlock`
    /// call, or `pending_unlock_amount` is zero).
    NoPendingUnlock = 32,
    /// Unstake cooldown exceeds `config::MAX_UNSTAKE_COOLDOWN`.
    InvalidCooldown = 33,
    /// The staker already has an unstake request waiting on its cooldown.
    UnstakeRequestPending = 34,
    /// Immediate `unstake` is disabled while an unstake cooldown is configured;
    /// use `request_unstake` / `complete_unstake` instead.
    CooldownRequired = 35,
    /// No pending unstake request exists for this address (no prior
    /// `request_unstake` call). Distinct from `NoPendingUnlock`, which covers
    /// the `request_unlock` / `withdraw` path.
    NoUnstakeRequest = 36,

    // ── General ───────────────────────────────────────────────────────────────
    /// A checked arithmetic operation overflowed.
    Overflow = 100,
    /// The contract is in emergency-paused state.
    Paused = 101,
    /// An argument failed basic validation not covered by a more specific code.
    InvalidInput = 102,
    /// A fee or reward distribution amount is zero or negative. Distinct from
    /// `InvalidAmount` (which covers user staking amounts) so clients can
    /// tell apart a zero-stake call from a zero-fee-deposit call.
    DepositAmountZero = 103,

    // ── Admin transfer (issue #2390) ──────────────────────────────────────────
    /// `accept_admin` or `cancel_admin_transfer` was called but no transfer
    /// is currently pending.
    NoPendingAdminTransfer = 104,
    /// `propose_admin` was called with the current admin's own address.
    AdminTransferToSelf = 105,

    // ── Lock extension (issue #2388) ──────────────────────────────────────────
    /// `extend_lock` was called with a new duration whose `now + duration`
    /// would not exceed the current `unlock_at` — only strict extensions are
    /// allowed, never shortenings or same-timestamp re-locks.
    LockExtensionShortening = 106,
}
