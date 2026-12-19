//! Lock-tier logic: longer lock durations grant a higher share boost.

use soroban_sdk::{Env, Vec};

use crate::errors::StakingError;
use crate::storage_types::LockTier;

/// Basis-points denominator (10_000 = 1.0x).
pub const BPS_DENOMINATOR: u32 = 10_000;

/// Maximum allowed penalty in basis points (100%).
pub const MAX_PENALTY_BPS: u32 = 10_000;

/// Validate a tier configuration before it is persisted.
///
/// Rejects an empty tier vector and any tiers whose durations are not in
/// strictly ascending order, so that `tier_for` can never silently resolve
/// the wrong boundary for a misconfigured contract.
pub fn validate_tiers(tiers: &Vec<LockTier>) -> Result<(), StakingError> {
    if tiers.is_empty() {
        return Err(StakingError::InvalidTierConfig);
    }

    let mut prev: Option<u64> = None;
    for tier in tiers.iter() {
        if let Some(prev_duration) = prev {
            if tier.duration <= prev_duration {
                return Err(StakingError::InvalidTierConfig);
            }
        }
        prev = Some(tier.duration);
    }

    Ok(())
}

/// Look up the [`LockTier`] matching `duration`, or error if none is configured.
pub fn tier_for(tiers: &Vec<LockTier>, duration: u64) -> Result<LockTier, StakingError> {
    for tier in tiers.iter() {
        if tier.duration == duration {
            return Ok(tier);
        }
    }
    Err(StakingError::InvalidLockPeriod)
}

/// Apply a tier's boost to a raw staked amount to produce effective shares.
///
/// Uses checked arithmetic so that a near-`i128::MAX` amount combined with a
/// non-trivial `boost_bps` returns [`StakingError::Overflow`] instead of
/// panicking or wrapping. A `boost_bps` of `0` yields the original amount.
pub fn boosted_shares(amount: i128, boost_bps: u32) -> Result<i128, StakingError> {
    if amount <= 0 {
        return Err(StakingError::InvalidAmount);
    }

    if boost_bps == 0 {
        return Ok(amount);
    }

    amount
        .checked_mul(boost_bps as i128)
        .ok_or(StakingError::Overflow)?
        .checked_div(BPS_DENOMINATOR as i128)
        .ok_or(StakingError::Overflow)
}

/// Compute the unlock timestamp for a new position given the current ledger.
pub fn unlock_at(env: &Env, duration: u64) -> u64 {
    env.ledger().timestamp() + duration
}

/// Gate a withdrawal on the position's lock period.
///
/// Documented rule: a withdrawal is allowed at the exact unlock timestamp and
/// at any later time (`now >= unlock_at`). A withdrawal before that timestamp
/// is rejected with [`StakingError::LockNotElapsed`].
pub fn enforce_lock_period(now: u64, unlock_at: u64) -> Result<(), StakingError> {
    if now < unlock_at {
        return Err(StakingError::LockNotElapsed);
    }
    Ok(())
}

/// Compute the net amount a staker receives after the penalty is deducted.
///
/// Returns `amount - penalty` using checked arithmetic, so an impossible
/// configuration (penalty > amount) surfaces as [`StakingError::Overflow`]
/// rather than wrapping to a negative payout.
pub fn net_after_penalty(amount: i128, penalty: i128) -> Result<i128, StakingError> {
    amount.checked_sub(penalty).ok_or(StakingError::Overflow)
}

/// Calculate early-exit penalty amount using checked arithmetic.
///
/// # Issue #2035
/// The penalty is computed as `amount * penalty_bps / 10_000` using
/// `checked_mul` and `checked_div` so that neither operation can overflow
/// or produce an incorrect result. A `penalty_bps` of `0` returns `0`
/// without touching the arithmetic path. Configurations above
/// `MAX_PENALTY_BPS` (100%) are rejected up front so the penalty can never
/// exceed the principal.
///
/// Returns the penalty amount to be deducted from the withdrawal.
pub fn calculate_penalty(amount: i128, penalty_bps: u32) -> Result<i128, StakingError> {
    if penalty_bps > MAX_PENALTY_BPS {
        return Err(StakingError::InvalidPenaltyConfig);
    }

    if penalty_bps == 0 {
        return Ok(0);
    }

    amount
        .checked_mul(penalty_bps as i128)
        .ok_or(StakingError::Overflow)?
        .checked_div(BPS_DENOMINATOR as i128)
        .ok_or(StakingError::Overflow)
}

/// Extend an existing lock in place (issue #2388).
///
/// # Rules
/// 1. `new_duration` must map to a configured tier; otherwise returns
///    [`StakingError::InvalidLockPeriod`].
/// 2. The resulting `unlock_at` (`now + new_duration`) must be strictly
///    greater than `current_unlock_at`; otherwise returns
///    [`StakingError::LockExtensionShortening`].
/// 3. Shares are recomputed from scratch using the new tier's boost so the
///    multiplier reflects the longer commitment immediately.
///
/// Returns `(new_unlock_at, new_shares)` on success.
pub fn extend_lock(
    tiers: &Vec<LockTier>,
    amount: i128,
    current_unlock_at: u64,
    now: u64,
    new_duration: u64,
) -> Result<(u64, i128), StakingError> {
    let tier = tier_for(tiers, new_duration)?;

    let new_unlock_at = now
        .checked_add(new_duration)
        .ok_or(StakingError::Overflow)?;

    if new_unlock_at <= current_unlock_at {
        return Err(StakingError::LockExtensionShortening);
    }

    let new_shares = boosted_shares(amount, tier.boost_bps)?;

    Ok((new_unlock_at, new_shares))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::errors::StakingError;

    const UNLOCK_AT: u64 = 1_700_000_000;

    #[test]
    fn withdrawal_before_unlock_time_is_rejected() {
        let result = enforce_lock_period(UNLOCK_AT - 1, UNLOCK_AT);
        assert_eq!(result, Err(StakingError::LockNotElapsed));
    }

    #[test]
    fn withdrawal_after_unlock_time_succeeds() {
        assert_eq!(enforce_lock_period(UNLOCK_AT + 1, UNLOCK_AT), Ok(()));
    }

    #[test]
    fn withdrawal_exactly_at_unlock_time_is_allowed() {
        assert_eq!(enforce_lock_period(UNLOCK_AT, UNLOCK_AT), Ok(()));
    }

    // ── extend_lock unit tests (issue #2388) ──────────────────────────────────

    fn make_tiers(env: &soroban_sdk::Env) -> soroban_sdk::Vec<LockTier> {
        let mut v = soroban_sdk::Vec::new(env);
        v.push_back(LockTier { duration: 30 * 86_400,  boost_bps: 10_000 });
        v.push_back(LockTier { duration: 90 * 86_400,  boost_bps: 15_000 });
        v.push_back(LockTier { duration: 365 * 86_400, boost_bps: 20_000 });
        v
    }

    /// An active lock can be extended to a later-expiring tier.
    #[test]
    fn extend_lock_to_later_duration_succeeds() {
        let env = soroban_sdk::Env::default();
        let tiers = make_tiers(&env);

        let now: u64 = 1_000;
        let current_unlock_at: u64 = 30 * 86_400;

        let (new_unlock_at, new_shares) =
            extend_lock(&tiers, 1_000, current_unlock_at, now, 90 * 86_400).unwrap();

        assert_eq!(new_unlock_at, now + 90 * 86_400);
        assert_eq!(new_shares, 1_500); // 1.5x
    }

    /// Attempting to shorten a lock is rejected.
    #[test]
    fn extend_lock_shortening_is_rejected() {
        let env = soroban_sdk::Env::default();
        let tiers = make_tiers(&env);

        let now: u64 = 1_000;
        let current_unlock_at: u64 = now + 90 * 86_400;

        let result = extend_lock(&tiers, 1_000, current_unlock_at, now, 30 * 86_400);
        assert_eq!(result, Err(StakingError::LockExtensionShortening));
    }

    /// The multiplier updates correctly when extending to a higher-boost tier.
    #[test]
    fn extend_lock_multiplier_updates_to_new_tier() {
        let env = soroban_sdk::Env::default();
        let tiers = make_tiers(&env);

        let (_, new_shares) =
            extend_lock(&tiers, 2_000, 30 * 86_400, 0, 365 * 86_400).unwrap();

        assert_eq!(new_shares, 4_000); // 2.0x
    }

    /// An unknown duration is rejected.
    #[test]
    fn extend_lock_unknown_duration_rejected() {
        let env = soroban_sdk::Env::default();
        let tiers = make_tiers(&env);

        let result = extend_lock(&tiers, 1_000, 0, 0, 42 * 86_400);
        assert_eq!(result, Err(StakingError::InvalidLockPeriod));
    }
}
