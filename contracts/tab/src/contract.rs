//! Tab contract entry points. Specification: `03-tab-contract.md`, section 3.2.

use soroban_sdk::{
    contract, contractimpl, panic_with_error, symbol_short, token::TokenClient, Address, Bytes,
    BytesN, Env, Symbol, Vec,
};
use stellar_access::access_control::{self as access_control, AccessControl};
use stellar_contract_utils::pausable::{self as pausable, Pausable};
use stellar_contract_utils::upgradeable::{self as upgradeable, Upgradeable};
use stellar_macros::{only_admin, only_role, when_not_paused};

use quilltip_shared::fee::tab_fee;
use quilltip_shared::ids::is_zero;
use quilltip_shared::payload::{AcceptancePayload, VoucherPayload};
use quilltip_shared::roles;
use quilltip_shared::ttl;

use crate::errors::TabError;
use crate::events::{
    AcceptorSet, Claimed, Deposited, GiftGranted, GrantKeyRaised, GrantLimitsSet, KeyRegistered,
    KeyRevoked, LimitsSet, Migrated, SessionGranted, TabSettled, TreasurySet, VoucherSkipped,
    WithdrawCancelled, WithdrawStarted, Withdrawn,
};
use crate::storage::{
    self, GiftKey, GrantDay, GrantLimits, ReaderAccount, SessionKey, SettleSummary, TabConfig,
    Voucher, MAX_ACCEPTOR_KEYS, MAX_GRANT_KEY_LIFETIME, MAX_KEY_LIFETIME, MAX_SETTLE_BATCH,
    SCHEMA_VERSION, SKIP_KEY_EXPIRED, SKIP_KEY_UNKNOWN, SKIP_NOT_ACCEPTED, SKIP_SHORTFALL,
    SKIP_STALE, WITHDRAW_DELAY,
};

/// Role that may pause.
pub const ROLE_PAUSER: Symbol = symbol_short!("pauser");
/// Role that may upgrade and migrate.
pub const ROLE_UPGRADER: Symbol = symbol_short!("upgrader");
/// Role that may call `settle`.
pub const ROLE_SETTLER: Symbol = symbol_short!("settler");
/// Role that may give readers a balance (`grant_session`, `grant_gift`): the
/// practice-money treasury only.
pub const ROLE_GRANTOR: Symbol = symbol_short!("grantor");

#[contract]
pub struct QuillTipTab;

fn err(e: &Env, error: TabError) -> ! {
    panic_with_error!(e, error)
}

fn checked_add(e: &Env, a: i128, b: i128) -> i128 {
    a.checked_add(b)
        .unwrap_or_else(|| err(e, TabError::Overflow))
}

fn checked_sub(e: &Env, a: i128, b: i128) -> i128 {
    a.checked_sub(b)
        .unwrap_or_else(|| err(e, TabError::Overflow))
}

fn validate_limits(e: &Env, max_balance: i128, min_deposit: i128) {
    if min_deposit <= 0 || min_deposit > max_balance {
        err(e, TabError::InvalidLimits);
    }
}

fn empty_account() -> ReaderAccount {
    ReaderAccount {
        balance: 0,
        next_key_id: 0,
        withdraw_unlock: 0,
    }
}

/// The exact bytes a session key signs for this voucher.
fn payload_bytes(
    e: &Env,
    reader: &Address,
    writer: &Address,
    key_id: u32,
    public_key: &BytesN<32>,
    cumulative: i128,
    receipts_root: &BytesN<32>,
) -> Bytes {
    VoucherPayload::new(
        e,
        e.current_contract_address(),
        e.ledger().network_id(),
        reader.clone(),
        writer.clone(),
        key_id,
        public_key.clone(),
        cumulative,
        receipts_root.clone(),
    )
    .to_bytes(e)
}

/// The admin's grant limits; with none set, every grant is refused.
fn grant_limits(e: &Env) -> GrantLimits {
    storage::grant_limits(e).unwrap_or_else(|| err(e, TabError::GrantLimitsUnset))
}

/// Counts `amount` against the day's budget and the reader's total, or
/// refuses. A grant of no money counts nothing.
fn count_grant(e: &Env, limits: &GrantLimits, reader: &Address, amount: i128) {
    if amount == 0 {
        return;
    }
    let mut day = storage::grant_day(e);
    day.given = checked_add(e, day.given, amount);
    if day.given > limits.daily_cap {
        err(e, TabError::GrantDailyCapReached);
    }
    let total = checked_add(e, storage::granted_total(e, reader), amount);
    if total > limits.reader_cap {
        err(e, TabError::GrantReaderCapReached);
    }
    storage::set_grant_day(e, &day);
    storage::set_granted_total(e, reader, total);
}

/// Refuses a granted key's `spend_limit` above `key_cap`.
fn check_key_cap(e: &Env, limits: &GrantLimits, spend_limit: i128) {
    if spend_limit > limits.key_cap {
        err(e, TabError::GrantKeyCapExceeded);
    }
}

/// The deadline belongs to the reference. Even after the temporary entry
/// expires, a new authorization cannot extend the same reference.
fn checked_funding(
    e: &Env,
    reader: &Address,
    amount: i128,
    expected_unlock: u32,
    reference: &BytesN<32>,
    last_valid: u32,
) {
    if amount <= 0 {
        err(e, TabError::InvalidAmount);
    }
    let now = e.ledger().sequence();
    if last_valid < now || last_valid - now > 120 {
        err(e, TabError::InvalidFundingDeadline);
    }
    let bytes = reference.to_array();
    if bytes[..4] != last_valid.to_be_bytes() || bytes[4..].iter().all(|b| *b == 0) {
        err(e, TabError::InvalidFundingReference);
    }
    let key = storage::TabKey::Funding(reader.clone(), reference.clone());
    let used = e.storage().temporary();
    if used.has(&key) {
        err(e, TabError::FundingAlreadyApplied);
    }
    let unlock = storage::account(e, reader).map_or(0, |a| a.withdraw_unlock);
    if unlock != expected_unlock {
        err(e, TabError::WithdrawalChanged);
    }
    // A failed transfer or registration rolls this write back too.
    used.set(&key, &true);
    let remaining = last_valid - now;
    if remaining > 0 {
        used.extend_ttl(&key, remaining, remaining);
    }
    do_deposit(e, &storage::config(e), reader, amount);
}

fn do_deposit(e: &Env, cfg: &TabConfig, reader: &Address, amount: i128) {
    do_deposit_from(e, cfg, reader, reader, amount);
}

/// Moves `amount` from `from` into `reader`'s balance. `from` is the reader
/// for a deposit and the grantor for a gift.
fn do_deposit_from(e: &Env, cfg: &TabConfig, from: &Address, reader: &Address, amount: i128) {
    if amount < cfg.min_deposit {
        err(e, TabError::BelowMinimumDeposit);
    }
    let mut acct = storage::account(e, reader).unwrap_or_else(empty_account);
    storage::gift_within(e, reader, acct.balance);
    let balance_after = checked_add(e, acct.balance, amount);
    if balance_after > cfg.max_balance {
        err(e, TabError::BalanceCapExceeded);
    }
    TokenClient::new(e, &cfg.token).transfer(from, e.current_contract_address(), &amount);
    acct.balance = balance_after;
    let cancelled = acct.withdraw_unlock != 0;
    acct.withdraw_unlock = 0;
    storage::set_account(e, reader, &acct);
    if cancelled {
        WithdrawCancelled {
            reader: reader.clone(),
            balance: balance_after,
        }
        .publish(e);
    }
    Deposited {
        reader: reader.clone(),
        amount,
        balance_after,
    }
    .publish(e);
}

fn check_key_args(e: &Env, public_key: &BytesN<32>, valid_until: u32, spend_limit: i128) {
    let now = e.ledger().sequence();
    if valid_until <= now || valid_until > now.saturating_add(MAX_KEY_LIFETIME) {
        err(e, TabError::InvalidKeyExpiry);
    }
    if is_zero(public_key) || spend_limit <= 0 {
        err(e, TabError::InvalidKey);
    }
}

/// A key a grantor registers lives at most `MAX_GRANT_KEY_LIFETIME`.
fn check_grant_life(e: &Env, valid_until: u32) {
    if valid_until > e.ledger().sequence().saturating_add(MAX_GRANT_KEY_LIFETIME) {
        err(e, TabError::InvalidKeyExpiry);
    }
}

fn do_register_key(
    e: &Env,
    reader: &Address,
    public_key: BytesN<32>,
    valid_until: u32,
    spend_limit: i128,
) -> u32 {
    let mut acct = storage::account(e, reader).unwrap_or_else(empty_account);
    let key_id = acct.next_key_id;
    acct.next_key_id = key_id
        .checked_add(1)
        .unwrap_or_else(|| err(e, TabError::Overflow));
    storage::set_account(e, reader, &acct);
    let key = SessionKey {
        public_key: public_key.clone(),
        valid_until,
        spend_limit,
        spent: 0,
        revoked: false,
    };
    storage::set_session(e, reader, key_id, &key);
    KeyRegistered {
        reader: reader.clone(),
        key_id,
        public_key,
        valid_until,
        spend_limit,
    }
    .publish(e);
    key_id
}

fn skip(e: &Env, v: &Voucher, reason: u32, summary: &mut SettleSummary) {
    summary.skipped += 1;
    VoucherSkipped {
        reader: v.reader.clone(),
        writer: v.writer.clone(),
        key_id: v.key_id,
        cumulative: v.cumulative,
        reason,
    }
    .publish(e);
}

/// The acceptor key and signature, when both are present and the key is current or previous.
fn valid_acceptance(cfg: &TabConfig, v: &Voucher) -> Option<(BytesN<32>, BytesN<64>)> {
    let acceptor = v.acceptor.clone()?;
    let signature = v.acceptance_signature.clone()?;
    if cfg.acceptor_keys.contains(&acceptor) {
        Some((acceptor, signature))
    } else {
        None
    }
}

/// Settles a batch. `writer` is `Some` for `settle_own`.
fn settle_batch(e: &Env, vouchers: &Vec<Voucher>, writer: Option<&Address>) -> SettleSummary {
    let n = vouchers.len();
    if n == 0 {
        err(e, TabError::BatchEmpty);
    }
    if n > MAX_SETTLE_BATCH {
        err(e, TabError::BatchTooLarge);
    }
    if let Some(w) = writer {
        for v in vouchers.iter() {
            if &v.writer != w {
                err(e, TabError::WrongWriter);
            }
        }
    }
    let cfg = storage::config(e);
    let now = e.ledger().sequence();
    let mut summary = SettleSummary {
        settled: 0,
        skipped: 0,
        gross: 0,
        fee: 0,
    };
    for v in vouchers.iter() {
        // 1. Key exists.
        let Some(mut key) = storage::session(e, &v.reader, v.key_id) else {
            skip(e, &v, SKIP_KEY_UNKNOWN, &mut summary);
            continue;
        };
        // 2. Settle window (I-15).
        if now > storage::settle_deadline(key.valid_until) {
            skip(e, &v, SKIP_KEY_EXPIRED, &mut summary);
            continue;
        }
        // 3. Monotonic cumulative (I-11).
        let paid = storage::paid(e, &v.reader, v.key_id, &v.writer);
        if v.cumulative <= paid {
            skip(e, &v, SKIP_STALE, &mut summary);
            continue;
        }
        // settle_own: a known acceptor key is required (I-18).
        let acceptance = if writer.is_some() {
            match valid_acceptance(&cfg, &v) {
                Some(a) => Some(a),
                None => {
                    skip(e, &v, SKIP_NOT_ACCEPTED, &mut summary);
                    continue;
                }
            }
        } else {
            None
        };
        // 4. Session-key signature (I-14). An invalid signature traps.
        let msg = payload_bytes(
            e,
            &v.reader,
            &v.writer,
            v.key_id,
            &key.public_key,
            v.cumulative,
            &v.receipts_root,
        );
        e.crypto()
            .ed25519_verify(&key.public_key, &msg, &v.signature);
        if let Some((acceptor, signature)) = acceptance {
            let accept = AcceptancePayload::for_voucher_bytes(e, &msg).to_bytes(e);
            e.crypto().ed25519_verify(&acceptor, &accept, &signature);
        }
        // 5. Account (I-28).
        let mut acct =
            storage::account(e, &v.reader).unwrap_or_else(|| err(e, TabError::AccountMissing));
        // 6. Payable amount (I-12). Two pots: a granted key spends the gift
        // only, any other key the reader's own money only (G-2). A tip is
        // paid from one pot, so the order of settlements never decides
        // whether another accepted tip is paid.
        let delta = checked_sub(e, v.cumulative, paid);
        let headroom = checked_sub(e, key.spend_limit, key.spent);
        let gift = storage::gift_within(e, &v.reader, acct.balance);
        let granted = storage::is_granted(e, &v.reader, v.key_id);
        let available = if granted { gift } else { acct.balance - gift };
        let gross = delta.min(available).min(headroom);
        if gross <= 0 {
            skip(e, &v, SKIP_SHORTFALL, &mut summary);
            continue;
        }
        // 7. Cumulative fee rule (I-13, I-31).
        let fee = tab_fee(paid, gross).unwrap_or_else(|| err(e, TabError::Overflow));
        let net = checked_sub(e, gross, fee);
        let paid_after = checked_add(e, paid, gross);
        // 8 and 9. State.
        storage::set_paid(
            e,
            &v.reader,
            v.key_id,
            &v.writer,
            paid_after,
            key.valid_until,
        );
        acct.balance = checked_sub(e, acct.balance, gross);
        storage::set_account(e, &v.reader, &acct);
        // Only a granted key's tip spends the gift (G-1).
        if granted {
            storage::set_gift(e, &v.reader, gift - gross);
        }
        key.spent = checked_add(e, key.spent, gross);
        storage::set_session(e, &v.reader, v.key_id, &key);
        storage::add_claimable(e, &v.writer, net);
        summary.settled += 1;
        summary.gross = checked_add(e, summary.gross, gross);
        summary.fee = checked_add(e, summary.fee, fee);
        // 10. Event.
        TabSettled {
            reader: v.reader.clone(),
            writer: v.writer.clone(),
            key_id: v.key_id,
            cumulative: v.cumulative,
            paid_after,
            gross,
            fee,
            receipts_root: v.receipts_root.clone(),
            by_writer: writer.is_some(),
        }
        .publish(e);
    }
    storage::add_claimable(e, &cfg.treasury, summary.fee);
    ttl::extend_instance(e);
    summary
}

#[contractimpl]
impl QuillTipTab {
    #[allow(clippy::too_many_arguments)]
    pub fn __constructor(
        e: &Env,
        admin: Address,
        pauser: Address,
        upgrader: Address,
        settler: Address,
        token: Address,
        treasury: Address,
        max_balance: i128,
        min_deposit: i128,
        acceptor_key: BytesN<32>,
    ) {
        validate_limits(e, max_balance, min_deposit);
        if is_zero(&acceptor_key) {
            err(e, TabError::InvalidKey);
        }
        access_control::set_admin(e, &admin);
        access_control::grant_role_no_auth(e, &pauser, &ROLE_PAUSER, &admin);
        access_control::grant_role_no_auth(e, &upgrader, &ROLE_UPGRADER, &admin);
        access_control::grant_role_no_auth(e, &settler, &ROLE_SETTLER, &admin);
        let mut acceptor_keys = Vec::new(e);
        acceptor_keys.push_back(acceptor_key);
        storage::set_config(
            e,
            &TabConfig {
                token,
                treasury,
                max_balance,
                min_deposit,
                acceptor_keys,
            },
        );
        upgradeable::set_schema_version(e, SCHEMA_VERSION);
        ttl::extend_instance(e);
    }

    // ----- Reader operations -----

    /// Adds funds to the reader's balance and cancels a pending withdrawal.
    #[when_not_paused]
    pub fn deposit(e: &Env, reader: Address, amount: i128) {
        reader.require_auth();
        let cfg = storage::config(e);
        do_deposit(e, &cfg, &reader, amount);
        ttl::extend_instance(e);
    }

    /// Add funds once, cancelling only the reviewed withdrawal.
    #[when_not_paused]
    pub fn deposit_checked(
        e: &Env,
        reader: Address,
        amount: i128,
        expected_unlock: u32,
        reference: BytesN<32>,
        last_valid: u32,
    ) {
        reader.require_auth();
        checked_funding(e, &reader, amount, expected_unlock, &reference, last_valid);
        crate::events::FundingApplied {
            reader,
            reference,
            amount,
            expected_unlock,
            last_valid,
        }
        .publish(e);
        ttl::extend_instance(e);
    }

    /// Add funds and register the reviewed key atomically. Use register_key
    /// for an unfunded session.
    #[when_not_paused]
    #[allow(clippy::too_many_arguments)]
    pub fn open_session_checked(
        e: &Env,
        reader: Address,
        amount: i128,
        public_key: BytesN<32>,
        valid_until: u32,
        spend_limit: i128,
        expected_unlock: u32,
        reference: BytesN<32>,
        last_valid: u32,
    ) -> u32 {
        reader.require_auth();
        check_key_args(e, &public_key, valid_until, spend_limit);
        checked_funding(e, &reader, amount, expected_unlock, &reference, last_valid);
        let key_id = do_register_key(e, &reader, public_key, valid_until, spend_limit);
        crate::events::SessionFundingApplied {
            reader,
            reference,
            amount,
            expected_unlock,
            last_valid,
            key_id,
        }
        .publish(e);
        ttl::extend_instance(e);
        key_id
    }

    /// Registers a session key and returns its `key_id`.
    #[when_not_paused]
    pub fn register_key(
        e: &Env,
        reader: Address,
        public_key: BytesN<32>,
        valid_until: u32,
        spend_limit: i128,
    ) -> u32 {
        reader.require_auth();
        check_key_args(e, &public_key, valid_until, spend_limit);
        let key_id = do_register_key(e, &reader, public_key, valid_until, spend_limit);
        ttl::extend_instance(e);
        key_id
    }

    /// `deposit` (when `amount > 0`) and `register_key` in one invocation.
    #[when_not_paused]
    pub fn open_session(
        e: &Env,
        reader: Address,
        amount: i128,
        public_key: BytesN<32>,
        valid_until: u32,
        spend_limit: i128,
    ) -> u32 {
        reader.require_auth();
        if amount < 0 {
            err(e, TabError::InvalidAmount);
        }
        check_key_args(e, &public_key, valid_until, spend_limit);
        if amount > 0 {
            let cfg = storage::config(e);
            do_deposit(e, &cfg, &reader, amount);
        }
        let key_id = do_register_key(e, &reader, public_key, valid_until, spend_limit);
        ttl::extend_instance(e);
        key_id
    }

    /// Gives a new reader a balance and a device key in one call, authorised by
    /// a grantor instead of the reader: a newcomer's first tip needs no
    /// signature of the reader's own.
    ///
    /// - Only a `grantor` may call it, with its own authorisation; the gift
    ///   moves from `funder`.
    /// - Only for a reader with no balance, no key and no withdrawal: it never
    ///   touches an account the reader already uses.
    /// - `0 < spend_limit <= amount`. The key spends gift only (see `settle`),
    ///   so it can never spend money the reader adds later.
    /// - The gift can be tipped and is never withdrawn (`withdraw` pays the
    ///   balance less the unspent gift).
    #[when_not_paused]
    pub fn grant_session(
        e: &Env,
        funder: Address,
        reader: Address,
        amount: i128,
        public_key: BytesN<32>,
        valid_until: u32,
        spend_limit: i128,
    ) -> u32 {
        funder.require_auth();
        access_control::ensure_role(e, &ROLE_GRANTOR, &funder);
        let limits = grant_limits(e);
        if spend_limit > amount {
            err(e, TabError::GrantCapAboveAmount);
        }
        // A first grant above `key_cap` is refused: its key would be capped
        // below the gift it was granted to spend.
        check_key_cap(e, &limits, amount);
        check_key_cap(e, &limits, spend_limit);
        check_key_args(e, &public_key, valid_until, spend_limit);
        check_grant_life(e, valid_until);
        if let Some(acct) = storage::account(e, &reader) {
            if acct.balance != 0 || acct.next_key_id != 0 || acct.withdraw_unlock != 0 {
                err(e, TabError::GrantAccountInUse);
            }
        }
        count_grant(e, &limits, &reader, amount);
        let cfg = storage::config(e);
        do_deposit_from(e, &cfg, &funder, &reader, amount);
        let gift_after = checked_add(e, storage::gift(e, &reader), amount);
        storage::set_gift(e, &reader, gift_after);
        let key_id = do_register_key(e, &reader, public_key, valid_until, spend_limit);
        storage::set_granted(e, &reader, key_id);
        SessionGranted {
            funder,
            reader,
            key_id,
            amount,
            spend_limit,
            gift_after,
        }
        .publish(e);
        ttl::extend_instance(e);
        key_id
    }

    /// Adds to a reader's gift (practice money again), or gives an unspent
    /// gift a new key. Only a `grantor`. Returns the granted key's id.
    ///
    /// - `GiftKey::Raise(id)`: the reader's live granted key (not revoked,
    ///   not past its `valid_until`) gets its cap raised by `amount`, so the
    ///   reader keeps tipping with no new approval.
    /// - `GiftKey::New(public_key, valid_until)`: registers a new granted
    ///   key, capped at the whole gift after the call and at `key_cap`, for a reader granted
    ///   before (`grant_session`). `amount` may be 0 when a gift is unspent:
    ///   a new phone, or a key that ended, with no transfer.
    /// - With `amount > 0`, refused while a withdrawal is pending, so a gift
    ///   never cancels or changes a reader's withdrawal.
    ///
    /// Every granted key spends gift only, so this never reaches money the
    /// reader added.
    #[when_not_paused]
    pub fn grant_gift(
        e: &Env,
        funder: Address,
        reader: Address,
        amount: i128,
        key: GiftKey,
    ) -> u32 {
        funder.require_auth();
        access_control::ensure_role(e, &ROLE_GRANTOR, &funder);
        let limits = grant_limits(e);
        if amount != 0 {
            if let Some(acct) = storage::account(e, &reader) {
                if acct.withdraw_unlock != 0 {
                    err(e, TabError::WithdrawPending);
                }
            }
        }
        let raised = match &key {
            GiftKey::Raise(id) => {
                if amount == 0 {
                    err(e, TabError::GrantNothingToKey);
                }
                let k = storage::session(e, &reader, *id)
                    .filter(|k| {
                        !k.revoked
                            && e.ledger().sequence() <= k.valid_until
                            && storage::is_granted(e, &reader, *id)
                    })
                    .unwrap_or_else(|| err(e, TabError::GrantKeyNotLive));
                check_key_cap(e, &limits, checked_add(e, k.spend_limit, amount));
                Some((*id, k))
            }
            GiftKey::New(public_key, valid_until) => {
                // The first grant's key is always id 0, and its mark is persistent.
                if !storage::is_granted(e, &reader, 0) {
                    err(e, TabError::GrantNotStarted);
                }
                check_key_args(e, public_key, *valid_until, 1);
                check_grant_life(e, *valid_until);
                None
            }
        };
        let gift_after = if amount == 0 {
            let acct =
                storage::account(e, &reader).unwrap_or_else(|| err(e, TabError::GrantNotStarted));
            let gift = storage::gift_within(e, &reader, acct.balance);
            if gift <= 0 {
                err(e, TabError::GrantNothingToKey);
            }
            gift
        } else {
            count_grant(e, &limits, &reader, amount);
            let cfg = storage::config(e);
            do_deposit_from(e, &cfg, &funder, &reader, amount);
            let gift_after = checked_add(e, storage::gift(e, &reader), amount);
            storage::set_gift(e, &reader, gift_after);
            gift_after
        };
        let key_id = match (key, raised) {
            (_, Some((id, mut k))) => {
                k.spend_limit = checked_add(e, k.spend_limit, amount);
                storage::set_session(e, &reader, id, &k);
                GrantKeyRaised {
                    reader: reader.clone(),
                    key_id: id,
                    spend_limit: k.spend_limit,
                }
                .publish(e);
                GiftGranted {
                    funder,
                    reader,
                    amount,
                    gift_after,
                }
                .publish(e);
                id
            }
            (GiftKey::New(public_key, valid_until), None) => {
                // Capped at the whole gift and at `key_cap`, so a lowered
                // `key_cap` never leaves a gift with no key that can spend it.
                let spend_limit = gift_after.min(limits.key_cap);
                let id = do_register_key(e, &reader, public_key, valid_until, spend_limit);
                storage::set_granted(e, &reader, id);
                SessionGranted {
                    funder,
                    reader,
                    key_id: id,
                    amount,
                    spend_limit,
                    gift_after,
                }
                .publish(e);
                id
            }
            (GiftKey::Raise(_), None) => err(e, TabError::GrantKeyNotLive),
        };
        ttl::extend_instance(e);
        key_id
    }

    /// Revokes a key. Accepted vouchers can still settle within the grace period.
    pub fn revoke_key(e: &Env, reader: Address, key_id: u32) {
        reader.require_auth();
        let mut key =
            storage::session(e, &reader, key_id).unwrap_or_else(|| err(e, TabError::KeyNotFound));
        key.revoked = true;
        key.valid_until = key.valid_until.min(e.ledger().sequence());
        storage::set_session(e, &reader, key_id, &key);
        KeyRevoked {
            reader,
            key_id,
            valid_until: key.valid_until,
        }
        .publish(e);
        ttl::extend_instance(e);
    }

    /// Starts the withdrawal waiting period. Only the balance above the
    /// unspent gift can be withdrawn.
    pub fn withdraw_start(e: &Env, reader: Address) {
        reader.require_auth();
        let mut acct =
            storage::account(e, &reader).unwrap_or_else(|| err(e, TabError::NothingToWithdraw));
        if acct.balance <= storage::gift_within(e, &reader, acct.balance) {
            err(e, TabError::NothingToWithdraw);
        }
        if acct.withdraw_unlock != 0 {
            err(e, TabError::WithdrawPending);
        }
        let unlock_ledger = e.ledger().sequence().saturating_add(WITHDRAW_DELAY);
        acct.withdraw_unlock = unlock_ledger;
        storage::set_account(e, &reader, &acct);
        // `balance` stays the whole balance (the indexer applies it as the
        // account's balance); `withdraw` pays it less the unspent gift.
        WithdrawStarted {
            reader,
            balance: acct.balance,
            unlock_ledger,
        }
        .publish(e);
        ttl::extend_instance(e);
    }

    /// Pays the remaining balance less the unspent gift to the reader after the
    /// waiting period. The gift stays in the balance, still tippable.
    pub fn withdraw(e: &Env, reader: Address) -> i128 {
        reader.require_auth();
        let mut acct = storage::account(e, &reader)
            .filter(|a| a.withdraw_unlock != 0)
            .unwrap_or_else(|| err(e, TabError::NoWithdrawPending));
        if e.ledger().sequence() < acct.withdraw_unlock {
            err(e, TabError::WithdrawLocked);
        }
        let gift = storage::gift_within(e, &reader, acct.balance);
        let amount = checked_sub(e, acct.balance, gift);
        acct.balance = gift;
        acct.withdraw_unlock = 0;
        storage::set_account(e, &reader, &acct);
        if amount > 0 {
            let cfg = storage::config(e);
            TokenClient::new(e, &cfg.token).transfer(
                &e.current_contract_address(),
                &reader,
                &amount,
            );
        }
        // The unspent gift stays in the balance: the indexer derives it as its
        // confirmed balance less `amount`.
        Withdrawn { reader, amount }.publish(e);
        ttl::extend_instance(e);
        amount
    }

    // ----- Settlement -----

    /// Settles reader-signed vouchers. Settler role only.
    #[only_role(settler, "settler")]
    pub fn settle(e: &Env, settler: Address, vouchers: Vec<Voucher>) -> SettleSummary {
        settle_batch(e, &vouchers, None)
    }

    /// Settles the caller's own countersigned vouchers.
    pub fn settle_own(e: &Env, writer: Address, vouchers: Vec<Voucher>) -> SettleSummary {
        writer.require_auth();
        settle_batch(e, &vouchers, Some(&writer))
    }

    /// Pays a writer's or the treasury's claimable balance. Anyone may call;
    /// funds go only to `recipient`.
    pub fn claim(e: &Env, recipient: Address) -> i128 {
        let amount = storage::take_claimable(e, &recipient);
        if amount == 0 {
            return 0;
        }
        let cfg = storage::config(e);
        TokenClient::new(e, &cfg.token).transfer(
            &e.current_contract_address(),
            &recipient,
            &amount,
        );
        Claimed { recipient, amount }.publish(e);
        ttl::extend_instance(e);
        amount
    }

    // ----- Views -----

    pub fn account(e: &Env, reader: Address) -> Option<ReaderAccount> {
        storage::account(e, &reader)
    }

    pub fn session_key(e: &Env, reader: Address, key_id: u32) -> Option<SessionKey> {
        storage::session(e, &reader, key_id)
    }

    pub fn paid(e: &Env, reader: Address, key_id: u32, writer: Address) -> i128 {
        storage::paid(e, &reader, key_id, &writer)
    }

    /// The unspent gift in a reader's balance: tippable, never withdrawn.
    /// Never above the balance (see `storage::gift_within`).
    pub fn gift(e: &Env, reader: Address) -> i128 {
        let balance = storage::account(e, &reader).map_or(0, |a| a.balance);
        storage::gift(e, &reader).min(balance).max(0)
    }

    /// Whether a key was registered by a grantor (it spends gift only).
    pub fn is_granted_key(e: &Env, reader: Address, key_id: u32) -> bool {
        storage::is_granted(e, &reader, key_id)
    }

    pub fn claimable(e: &Env, owner: Address) -> i128 {
        storage::claimable(e, &owner)
    }

    /// The admin's grant limits, or none (then every grant is refused).
    pub fn grant_limits(e: &Env) -> Option<GrantLimits> {
        storage::grant_limits(e)
    }

    /// The current grant day (`timestamp / 86_400`) and what grantors gave on it.
    pub fn grant_day(e: &Env) -> GrantDay {
        storage::grant_day(e)
    }

    /// What grantors gave a reader in all.
    pub fn granted_total(e: &Env, reader: Address) -> i128 {
        storage::granted_total(e, &reader)
    }

    /// The exact bytes a session key signs for these voucher fields.
    pub fn voucher_payload(
        e: &Env,
        reader: Address,
        writer: Address,
        key_id: u32,
        cumulative: i128,
        receipts_root: BytesN<32>,
    ) -> Bytes {
        let key =
            storage::session(e, &reader, key_id).unwrap_or_else(|| err(e, TabError::KeyNotFound));
        payload_bytes(
            e,
            &reader,
            &writer,
            key_id,
            &key.public_key,
            cumulative,
            &receipts_root,
        )
    }

    pub fn config(e: &Env) -> TabConfig {
        storage::config(e)
    }

    pub fn schema_version(e: &Env) -> u32 {
        upgradeable::get_schema_version(e)
    }

    // ----- Administration -----

    #[only_admin]
    pub fn set_limits(e: &Env, max_balance: i128, min_deposit: i128) {
        validate_limits(e, max_balance, min_deposit);
        let mut cfg = storage::config(e);
        cfg.max_balance = max_balance;
        cfg.min_deposit = min_deposit;
        storage::set_config(e, &cfg);
        LimitsSet {
            max_balance,
            min_deposit,
        }
        .publish(e);
        ttl::extend_instance(e);
    }

    /// Sets the grant limits. Admin only: a grantor cannot raise them. Each
    /// must be positive. The event is emitted on every call. The limits are
    /// read only by `grant_session` and `grant_gift`: no setting can stop a
    /// granted key's tips from settling, a withdrawal or a revocation, and a
    /// new key for an existing gift is capped at `min(gift, key_cap)`, so a
    /// lowered `key_cap` never strands a gift.
    #[only_admin]
    pub fn set_grant_limits(e: &Env, daily_cap: i128, reader_cap: i128, key_cap: i128) {
        if daily_cap <= 0 || reader_cap <= 0 || key_cap <= 0 {
            err(e, TabError::InvalidGrantLimits);
        }
        storage::set_grant_limits(
            e,
            &GrantLimits {
                daily_cap,
                reader_cap,
                key_cap,
            },
        );
        GrantLimitsSet {
            daily_cap,
            reader_cap,
            key_cap,
        }
        .publish(e);
        ttl::extend_instance(e);
    }

    #[only_admin]
    pub fn set_treasury(e: &Env, treasury: Address) {
        let mut cfg = storage::config(e);
        let previous = cfg.treasury.clone();
        cfg.treasury = treasury.clone();
        storage::set_config(e, &cfg);
        TreasurySet {
            previous,
            new: treasury,
        }
        .publish(e);
        ttl::extend_instance(e);
    }

    /// Makes `public_key` the current acceptor key and keeps the previous current key.
    #[only_admin]
    pub fn set_acceptor(e: &Env, public_key: BytesN<32>) {
        if is_zero(&public_key) {
            err(e, TabError::InvalidKey);
        }
        let mut cfg = storage::config(e);
        let mut keys = Vec::new(e);
        keys.push_back(public_key.clone());
        if let Some(current) = cfg.acceptor_keys.first() {
            if keys.len() < MAX_ACCEPTOR_KEYS {
                keys.push_back(current);
            }
        }
        cfg.acceptor_keys = keys;
        storage::set_config(e, &cfg);
        AcceptorSet { public_key }.publish(e);
        ttl::extend_instance(e);
    }

    /// Runs the storage migrations up to `SCHEMA_VERSION`, once per version (I-30).
    #[only_role(operator, "upgrader")]
    pub fn migrate(e: &Env, operator: Address) {
        let from_version = upgradeable::get_schema_version(e);
        if from_version >= SCHEMA_VERSION {
            err(e, TabError::AlreadyMigrated);
        }
        // Schema 1 is the first layout; no data moves. Later versions add steps here.
        upgradeable::set_schema_version(e, SCHEMA_VERSION);
        Migrated {
            from_version,
            to_version: SCHEMA_VERSION,
        }
        .publish(e);
        ttl::extend_instance(e);
    }
}

#[contractimpl]
impl Pausable for QuillTipTab {
    fn paused(e: &Env) -> bool {
        pausable::paused(e)
    }

    /// Blocks `deposit`, `open_session` and `register_key` only (I-27).
    #[only_role(caller, "pauser")]
    fn pause(e: &Env, caller: Address) {
        pausable::pause(e);
    }

    #[only_admin]
    fn unpause(e: &Env, _caller: Address) {
        pausable::unpause(e);
    }
}

#[contractimpl]
impl Upgradeable for QuillTipTab {
    #[only_role(operator, "upgrader")]
    fn upgrade(e: &Env, new_wasm_hash: BytesN<32>, operator: Address) {
        upgradeable::upgrade(e, &new_wasm_hash);
    }
}

/// OpenZeppelin access control. Only an upgrader can change the `upgrader`
/// role (`quilltip_shared::roles`).
#[contractimpl(contracttrait)]
impl AccessControl for QuillTipTab {
    fn grant_role(e: &Env, account: Address, role: Symbol, caller: Address) {
        roles::grant_role(e, &account, &role, &caller);
        ttl::extend_instance(e);
    }

    fn revoke_role(e: &Env, account: Address, role: Symbol, caller: Address) {
        roles::revoke_role(e, &account, &role, &caller);
        ttl::extend_instance(e);
    }

    fn renounce_role(e: &Env, role: Symbol, caller: Address) {
        roles::renounce_role(e, &role, &caller);
        ttl::extend_instance(e);
    }

    fn set_role_admin(e: &Env, role: Symbol, admin_role: Symbol) {
        roles::set_role_admin(e, &role, &admin_role);
        ttl::extend_instance(e);
    }

    /// Disabled: a renounce would leave a pause permanent (I-26).
    fn renounce_admin(e: &Env) {
        err(e, TabError::AdminRenounceDisabled)
    }
}
