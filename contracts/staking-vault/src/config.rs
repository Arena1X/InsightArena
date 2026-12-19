//! Admin-controlled vault configuration: the unstake cooldown (issue #2198)
//! and the emergency pause (issue #2200).
//!
//! # Unstake cooldown
//! The cooldown is the number of seconds that must pass between
//! `request_unstake` and `complete_unstake`. While it is non-zero the
//! immediate `unstake` path is disabled, so a staker can no longer jump in and
//! out of the pool around a reward deposit. A cooldown of `0` (the default)
//! keeps the original immediate-unstake behaviour.
//!
//! # Emergency pause
//! While the vault is paused every user-facing state change is blocked:
//! `stake`, `unstake`, `request_unlock`, `withdraw`, `request_unstake`,
//! `complete_unstake`, `claim_rewards` and `deposit_fees` all revert with
//! [`StakingError::Paused`]. Funds stay in the vault and become withdrawable
//! again as soon as the admin unpauses. Only the configured admin may pause or
//! unpause.
//!
//! # Reward precision and ledger
//! [`REWARD_PRECISION`] is the fixed-point scale of the per-share accumulator.
//! [`record_funded`] and [`record_distributed`] maintain a running ledger so
//! the total paid out never exceeds the total funded in.

use soroban_sdk::{contracttype, Env, Symbol};

use crate::errors::StakingError;
use crate::storage_types::{Config, DataKey};

/// Fixed-point scale of the reward accumulator (`acc_reward_per_share`).
/// 1e12 gives sub-stroop precision even with a 1-unit stake against a whale.
pub const REWARD_PRECISION: i128 = 1_000_000_000_000; // 1e12

/// Upper bound for the unstake cooldown (~90 days) so a misconfiguration can
/// never lock stakers out indefinitely.
pub const MAX_UNSTAKE_COOLDOWN: u64 = 90 * 86_400;

/// Cooldown applied when the admin has never configured one.
pub const DEFAULT_UNSTAKE_COOLDOWN: u64 = 0;

// ── Reward ledger ────────────────────────────────────────────────────────────

/// Running reward books: total tokens funded into the reward pool (fees and
/// routed penalties) and total rewards paid out to stakers.
///
/// Invariant: `distributed <= funded`.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RewardLedger {
    pub funded: i128,
    pub distributed: i128,
}

impl RewardLedger {
    pub fn new() -> Self {
        Self {
            funded: 0,
            distributed: 0,
        }
    }
}

impl Default for RewardLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl RewardLedger {
    /// Rewards funded but not yet paid out: `funded - distributed`.
    pub fn undistributed(&self) -> Result<i128, StakingError> {
        self.funded
            .checked_sub(self.distributed)
            .ok_or(StakingError::Overflow)
    }

    /// Record `amount` newly funded into the reward pool.
    pub fn fund(&mut self, amount: i128) -> Result<(), StakingError> {
        if amount <= 0 {
            return Err(StakingError::InvalidAmount);
        }
        self.funded = self
            .funded
            .checked_add(amount)
            .ok_or(StakingError::Overflow)?;
        Ok(())
    }

    /// Record a payout of up to `owed`, capped so `distributed` never exceeds
    /// `funded`. Returns the amount actually payable.
    pub fn pay(&mut self, owed: i128) -> Result<i128, StakingError> {
        if owed <= 0 {
            return Ok(0);
        }
        let headroom = self.undistributed()?.max(0);
        let payable = owed.min(headroom);
        self.distributed = self
            .distributed
            .checked_add(payable)
            .ok_or(StakingError::Overflow)?;
        Ok(payable)
    }
}

#[contracttype]
#[derive(Clone)]
enum RewardDataKey {
    RewardLedger,
}

/// Load the reward ledger (empty if nothing has been funded yet).
pub fn load_reward_ledger(env: &Env) -> RewardLedger {
    env.storage()
        .instance()
        .get(&RewardDataKey::RewardLedger)
        .unwrap_or_default()
}

fn save_reward_ledger(env: &Env, ledger: &RewardLedger) {
    env.storage()
        .instance()
        .set(&RewardDataKey::RewardLedger, ledger);
}

/// Record `amount` funded into the reward pool.
pub fn record_funded(env: &Env, amount: i128) -> Result<(), StakingError> {
    let mut ledger = load_reward_ledger(env);
    ledger.fund(amount)?;
    save_reward_ledger(env, &ledger);
    Ok(())
}

/// Record a reward payout of `owed`, returning the amount actually payable
/// (capped so total distributed never exceeds total funded).
pub fn record_distributed(env: &Env, owed: i128) -> Result<i128, StakingError> {
    if owed <= 0 {
        return Ok(0);
    }
    let mut ledger = load_reward_ledger(env);
    let payable = ledger.pay(owed)?;
    save_reward_ledger(env, &ledger);
    Ok(payable)
}

// ── Admin helpers ────────────────────────────────────────────────────────────

fn admin_config(env: &Env) -> Result<Config, StakingError> {
    env.storage()
        .instance()
        .get::<DataKey, Config>(&DataKey::Config)
        .ok_or(StakingError::NotInitialized)
}

/// Require the stored admin to authorize the current call.
pub fn require_admin(env: &Env) -> Result<(), StakingError> {
    let config = admin_config(env)?;
    config.admin.require_auth();
    Ok(())
}

// ── Unstake cooldown ─────────────────────────────────────────────────────────

/// Return the configured unstake cooldown in seconds.
pub fn unstake_cooldown(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get::<DataKey, u64>(&DataKey::UnstakeCooldown)
        .unwrap_or(DEFAULT_UNSTAKE_COOLDOWN)
}

/// Set the unstake cooldown. Admin only; rejects values above
/// [`MAX_UNSTAKE_COOLDOWN`] with [`StakingError::InvalidCooldown`].
pub fn set_unstake_cooldown(env: &Env, cooldown: u64) -> Result<(), StakingError> {
    require_admin(env)?;

    if cooldown > MAX_UNSTAKE_COOLDOWN {
        return Err(StakingError::InvalidCooldown);
    }

    env.storage()
        .instance()
        .set(&DataKey::UnstakeCooldown, &cooldown);

    env.events().publish(
        (Symbol::new(env, "config"), Symbol::new(env, "cooldown_set")),
        cooldown,
    );

    Ok(())
}

/// Gate a cooldown withdrawal: allowed at `available_at` and any time after,
/// rejected with [`StakingError::WithdrawalLocked`] before.
pub fn enforce_cooldown(now: u64, available_at: u64) -> Result<(), StakingError> {
    if now < available_at {
        return Err(StakingError::WithdrawalLocked);
    }
    Ok(())
}

// ── Emergency pause ──────────────────────────────────────────────────────────

/// Return whether the vault is currently paused.
pub fn is_paused(env: &Env) -> bool {
    env.storage()
        .instance()
        .get::<DataKey, bool>(&DataKey::Paused)
        .unwrap_or(false)
}

/// Revert with [`StakingError::Paused`] while the vault is paused.
pub fn require_not_paused(env: &Env) -> Result<(), StakingError> {
    if is_paused(env) {
        return Err(StakingError::Paused);
    }
    Ok(())
}

// ── Two-step admin transfer (issue #2390) ────────────────────────────────────

/// Return the pending (proposed but not yet accepted) admin, if any.
pub fn get_pending_admin(env: &Env) -> Option<soroban_sdk::Address> {
    env.storage()
        .instance()
        .get::<DataKey, soroban_sdk::Address>(&DataKey::PendingAdmin)
}

/// Propose a new admin.  The current admin must authorise this call.
///
/// The proposed address is stored as a pending entry and has NO privileges
/// until it calls [`accept_admin`].  Calling this again while a transfer is
/// pending silently overwrites the previous candidate.
///
/// # Errors
/// - [`StakingError::NotInitialized`] — vault not yet initialised.
/// - [`StakingError::AdminTransferToSelf`] — `new_admin` equals the current admin.
pub fn propose_admin(env: &Env, new_admin: soroban_sdk::Address) -> Result<(), StakingError> {
    let config = admin_config(env)?;
    config.admin.require_auth();

    if new_admin == config.admin {
        return Err(StakingError::AdminTransferToSelf);
    }

    env.storage()
        .instance()
        .set(&DataKey::PendingAdmin, &new_admin);

    env.events().publish(
        (
            Symbol::new(env, "admin"),
            Symbol::new(env, "transfer_proposed"),
        ),
        (config.admin, new_admin),
    );

    Ok(())
}

/// Accept a pending admin transfer.  The *pending* admin must authorise this call.
///
/// On success the pending entry is cleared and the caller becomes the new admin
/// immediately.  The old admin loses all privileges.
///
/// # Errors
/// - [`StakingError::NoPendingAdminTransfer`] — no transfer is pending.
pub fn accept_admin(env: &Env) -> Result<(), StakingError> {
    let pending = get_pending_admin(env).ok_or(StakingError::NoPendingAdminTransfer)?;

    // The PENDING address must sign — not the current admin, not the caller.
    pending.require_auth();

    // Update the config atomically.
    let mut config = admin_config(env)?;
    let old_admin = config.admin.clone();
    config.admin = pending.clone();
    env.storage().instance().set(&DataKey::Config, &config);

    // Clear the pending entry.
    env.storage().instance().remove(&DataKey::PendingAdmin);

    env.events().publish(
        (
            Symbol::new(env, "admin"),
            Symbol::new(env, "transfer_accepted"),
        ),
        (old_admin, pending),
    );

    Ok(())
}

/// Cancel a pending admin transfer.  The *current* admin must authorise this call.
///
/// # Errors
/// - [`StakingError::NoPendingAdminTransfer`] — no transfer is pending.
pub fn cancel_admin_transfer(env: &Env) -> Result<(), StakingError> {
    // Confirm a transfer exists before authorising to avoid leaking whether a
    // transfer is pending to an unauthenticated caller.  Auth then cancel.
    let _pending = get_pending_admin(env).ok_or(StakingError::NoPendingAdminTransfer)?;

    let config = admin_config(env)?;
    config.admin.require_auth();

    env.storage().instance().remove(&DataKey::PendingAdmin);

    env.events().publish(
        (
            Symbol::new(env, "admin"),
            Symbol::new(env, "transfer_cancelled"),
        ),
        config.admin,
    );

    Ok(())
}

/// Set the pause flag. Admin only. The admin must authorize before the flag
/// is written, so a non-admin caller leaves it unchanged.
pub fn set_paused(env: &Env, paused: bool) -> Result<(), StakingError> {
    require_admin(env)?;

    env.storage().instance().set(&DataKey::Paused, &paused);

    let action = if paused { "paused" } else { "unpaused" };
    env.events().publish(
        (Symbol::new(env, "vault"), Symbol::new(env, action)),
        paused,
    );

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pool;
    use crate::storage_types::{PoolState, Position};
    use soroban_sdk::{testutils::Address as _, Address, Env};

    fn empty_pool(total_shares: i128) -> PoolState {
        PoolState {
            total_shares,
            acc_reward_per_share: 0,
            pending_rewards: 0,
            reward_remainder: 0,
        }
    }

    fn position(env: &Env, shares: i128) -> Position {
        Position {
            owner: Address::generate(env),
            amount: shares,
            shares,
            unlock_at: 0,
            reward_debt: 0,
            unlock_requested_at: 0,
            pending_unlock_amount: 0,
        }
    }

    #[test]
    fn cooldown_withdrawal_before_available_at_is_rejected() {
        const AVAILABLE_AT: u64 = 1_700_000_000;
        assert_eq!(
            enforce_cooldown(AVAILABLE_AT - 1, AVAILABLE_AT),
            Err(StakingError::WithdrawalLocked)
        );
    }

    #[test]
    fn cooldown_withdrawal_at_or_after_available_at_succeeds() {
        const AVAILABLE_AT: u64 = 1_700_000_000;
        assert_eq!(enforce_cooldown(AVAILABLE_AT, AVAILABLE_AT), Ok(()));
        assert_eq!(enforce_cooldown(AVAILABLE_AT + 1, AVAILABLE_AT), Ok(()));
    }

    #[test]
    fn ledger_caps_payout_at_funded() {
        let mut ledger = RewardLedger::new();
        ledger.fund(100).unwrap();
        assert_eq!(ledger.pay(60).unwrap(), 60);
        // Only 40 left; a request for more is capped.
        assert_eq!(ledger.pay(50).unwrap(), 40);
        assert_eq!(ledger.pay(1).unwrap(), 0);
        assert_eq!(ledger.distributed, ledger.funded);
    }

    #[test]
    fn distributed_never_exceeds_funded_with_changing_shares() {
        let env = Env::default();
        let mut pool_state = empty_pool(0);
        let mut a = position(&env, 0);
        let mut b = position(&env, 0);
        let mut ledger = RewardLedger::new();
        let mut paid = 0_i128;

        for step in 0..500_i128 {
            let target = if step % 2 == 0 { &mut a } else { &mut b };
            let add = 1 + (step * 31) % 17;
            let new_shares = target.shares + add;
            let owed = pool::settle(&pool_state, target, new_shares).unwrap();
            paid += ledger.pay(owed).unwrap();
            pool_state.total_shares += add;
            let amount = 1 + (step * 13) % 11;
            pool::distribute(&env, &mut pool_state, amount).unwrap();
            ledger.fund(amount).unwrap();
            assert!(ledger.distributed <= ledger.funded);
        }

        let owed_a = pool::pending(&pool_state, &a).unwrap();
        let owed_b = pool::pending(&pool_state, &b).unwrap();
        assert_eq!(ledger.pay(owed_a).unwrap(), owed_a);
        assert_eq!(ledger.pay(owed_b).unwrap(), owed_b);
        paid += owed_a + owed_b;
        assert_eq!(paid, ledger.distributed);
        assert!(ledger.distributed <= ledger.funded);
        assert!(ledger.funded - ledger.distributed <= 3);
    }
}
