//! Types, constants and storage keys. Specification: `03-tab-contract.md`, sections 3.1 and 3.3.

use soroban_sdk::{contracttype, panic_with_error, Address, BytesN, Env, Vec};

use quilltip_shared::constants::DAY;
use quilltip_shared::ttl;

use crate::errors::TabError;

/// Maximum vouchers in one `settle` or `settle_own` call.
pub const MAX_SETTLE_BATCH: u32 = 32;
/// Maximum session-key lifetime, in ledgers from registration.
pub const MAX_KEY_LIFETIME: u32 = 30 * DAY;
/// Maximum lifetime of a key that a grantor registers (`grant_session`), in
/// ledgers from registration.
pub const MAX_GRANT_KEY_LIFETIME: u32 = 7 * DAY;
/// Ledgers after `valid_until` during which accepted vouchers can still settle.
pub const SETTLE_GRACE: u32 = 7 * DAY;
/// Ledgers between `withdraw_start` and the first ledger `withdraw` succeeds.
pub const WITHDRAW_DELAY: u32 = 3 * DAY;
/// Acceptor keys kept: the current key and the previous one.
pub const MAX_ACCEPTOR_KEYS: u32 = 2;
/// Schema version written by the constructor.
pub const SCHEMA_VERSION: u32 = 1;

/// `VoucherSkipped.reason`: no session key with this `key_id` (or it expired from storage).
pub const SKIP_KEY_UNKNOWN: u32 = 1;
/// `VoucherSkipped.reason`: the key's settle window has ended.
pub const SKIP_KEY_EXPIRED: u32 = 2;
/// `VoucherSkipped.reason`: `cumulative <= Paid`.
pub const SKIP_STALE: u32 = 3;
/// `VoucherSkipped.reason`: nothing is payable (balance or spend limit exhausted).
pub const SKIP_SHORTFALL: u32 = 4;
/// `VoucherSkipped.reason`: `settle_own` without a valid acceptor.
pub const SKIP_NOT_ACCEPTED: u32 = 5;

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TabConfig {
    pub token: Address,
    pub treasury: Address,
    pub max_balance: i128,
    pub min_deposit: i128,
    /// ed25519 acceptor public keys: `[current, previous]`.
    pub acceptor_keys: Vec<BytesN<32>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReaderAccount {
    pub balance: i128,
    pub next_key_id: u32,
    /// 0 when no withdrawal is pending.
    pub withdraw_unlock: u32,
}

/// The granted key a `grant_gift` lands on. A gift always has a key that
/// can spend it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GiftKey {
    /// Raise this live, unrevoked granted key's cap by the gift.
    Raise(u32),
    /// Register a new granted key `(public_key, valid_until)`, capped at the
    /// whole gift after the call: a new phone, or a key that ended.
    New(BytesN<32>, u32),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SessionKey {
    pub public_key: BytesN<32>,
    pub valid_until: u32,
    pub spend_limit: i128,
    pub spent: i128,
    pub revoked: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Voucher {
    pub reader: Address,
    pub writer: Address,
    pub key_id: u32,
    pub cumulative: i128,
    pub receipts_root: BytesN<32>,
    /// Session-key signature over the voucher payload.
    pub signature: BytesN<64>,
    /// Acceptor public key (one of `acceptor_keys`). Required by `settle_own`; ignored by `settle`.
    pub acceptor: Option<BytesN<32>>,
    /// Acceptor signature over the acceptance payload. Present exactly when `acceptor` is.
    pub acceptance_signature: Option<BytesN<64>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettleSummary {
    pub settled: u32,
    pub skipped: u32,
    pub gross: i128,
    pub fee: i128,
}

#[contracttype]
#[derive(Clone)]
pub enum TabKey {
    Config,
    Account(Address),
    Claimable(Address),
    Session(Address, u32),
    Paid(Address, u32, Address),
    /// The part of a reader's balance that was given by a grantor and is not
    /// spent yet. It can be tipped and never withdrawn. Absent means 0.
    Gift(Address),
    /// Present for a key registered by `grant_session`: it spends gift only.
    /// Persistent (see `set_granted`).
    Granted(Address, u32),
    /// The admin's grant limits (`GrantLimits`). Instance. Absent: every
    /// grant is refused.
    GrantLimits,
    /// What grantors gave on the current grant day (`GrantDay`). Instance.
    GrantDay,
    /// What grantors gave a reader in all, ever. Persistent. Absent means 0.
    GrantedTotal(Address),
    /// Temporary, shared by both checked funding methods.
    Funding(Address, BytesN<32>),
}

/// Limits on grants, set by the admin only (`set_grant_limits`). A grantor
/// cannot change them.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GrantLimits {
    /// The most all grants together may give in one grant day.
    pub daily_cap: i128,
    /// The most all grants together may give one reader, ever.
    pub reader_cap: i128,
    /// The highest `spend_limit` a granted key may have.
    pub key_cap: i128,
}

/// The grants of one grant day. A grant day is the ledger's close time in
/// whole days since the Unix epoch, `timestamp / 86_400`: a UTC day.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GrantDay {
    pub day: u64,
    pub given: i128,
}

/// Seconds in a grant day.
pub const GRANT_DAY_SECONDS: u64 = 86_400;

pub fn config(e: &Env) -> TabConfig {
    e.storage()
        .instance()
        .get(&TabKey::Config)
        .unwrap_or_else(|| panic!("config is set by the constructor"))
}

pub fn set_config(e: &Env, config: &TabConfig) {
    e.storage().instance().set(&TabKey::Config, config);
}

pub fn account(e: &Env, reader: &Address) -> Option<ReaderAccount> {
    e.storage()
        .persistent()
        .get(&TabKey::Account(reader.clone()))
}

/// Writes an account. Accounts are never removed (I-28).
pub fn set_account(e: &Env, reader: &Address, account: &ReaderAccount) {
    let key = TabKey::Account(reader.clone());
    e.storage().persistent().set(&key, account);
    ttl::extend_persistent(e, &key);
}

pub fn claimable(e: &Env, owner: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&TabKey::Claimable(owner.clone()))
        .unwrap_or(0)
}

pub fn add_claimable(e: &Env, owner: &Address, amount: i128) {
    if amount == 0 {
        return;
    }
    let key = TabKey::Claimable(owner.clone());
    let next = claimable(e, owner)
        .checked_add(amount)
        .unwrap_or_else(|| panic_with_error!(e, TabError::Overflow));
    e.storage().persistent().set(&key, &next);
    ttl::extend_persistent(e, &key);
}

pub fn take_claimable(e: &Env, owner: &Address) -> i128 {
    let key = TabKey::Claimable(owner.clone());
    let amount = claimable(e, owner);
    if amount != 0 {
        e.storage().persistent().remove(&key);
    }
    amount
}

pub fn session(e: &Env, reader: &Address, key_id: u32) -> Option<SessionKey> {
    e.storage()
        .temporary()
        .get(&TabKey::Session(reader.clone(), key_id))
}

/// Writes a session key and keeps it live until `valid_until + SETTLE_GRACE` (I-29).
pub fn set_session(e: &Env, reader: &Address, key_id: u32, key: &SessionKey) {
    let k = TabKey::Session(reader.clone(), key_id);
    e.storage().temporary().set(&k, key);
    ttl::extend_temporary(e, &k, live_ledgers(e, key.valid_until));
}

pub fn paid(e: &Env, reader: &Address, key_id: u32, writer: &Address) -> i128 {
    e.storage()
        .temporary()
        .get(&TabKey::Paid(reader.clone(), key_id, writer.clone()))
        .unwrap_or(0)
}

/// Writes `Paid` and keeps it live as long as its key (I-29).
pub fn set_paid(
    e: &Env,
    reader: &Address,
    key_id: u32,
    writer: &Address,
    amount: i128,
    valid_until: u32,
) {
    let k = TabKey::Paid(reader.clone(), key_id, writer.clone());
    e.storage().temporary().set(&k, &amount);
    ttl::extend_temporary(e, &k, live_ledgers(e, valid_until));
}

/// Last ledger a voucher under a key with `valid_until` can settle.
pub fn settle_deadline(valid_until: u32) -> u32 {
    valid_until.saturating_add(SETTLE_GRACE)
}

/// TTL that keeps a temporary entry live through `valid_until + SETTLE_GRACE`.
fn live_ledgers(e: &Env, valid_until: u32) -> u32 {
    ttl::ledgers_until(e.ledger().sequence(), settle_deadline(valid_until))
}

/// The unspent gift as stored (0 when none). Callers that hold the account
/// use `gift_within`, which also repairs a gift above the balance.
pub fn gift(e: &Env, reader: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&TabKey::Gift(reader.clone()))
        .unwrap_or(0)
}

/// The unspent gift, never above `balance`. Code without the gift rules
/// (a rollback to an older version) can spend the balance without lowering
/// the gift; the stored gift is then lowered to the balance, so the gift
/// rules never pay out or hold back money that is not there.
pub fn gift_within(e: &Env, reader: &Address, balance: i128) -> i128 {
    let gift = gift(e, reader);
    if gift > balance {
        let repaired = balance.max(0);
        set_gift(e, reader, repaired);
        repaired
    } else {
        gift
    }
}

pub fn set_gift(e: &Env, reader: &Address, amount: i128) {
    let key = TabKey::Gift(reader.clone());
    if amount == 0 {
        e.storage().persistent().remove(&key);
    } else {
        e.storage().persistent().set(&key, &amount);
        ttl::extend_persistent(e, &key);
    }
}

/// Whether a key was registered by `grant_session`.
pub fn is_granted(e: &Env, reader: &Address, key_id: u32) -> bool {
    e.storage()
        .persistent()
        .has(&TabKey::Granted(reader.clone(), key_id))
}

/// Marks a granted key. Persistent, so the mark can never lapse while its key
/// can still settle: a persistent entry is archived, never deleted, and an
/// archived entry cannot read as absent (the transaction restores it or
/// fails). Its key's `Session` entry is temporary and ends first.
pub fn set_granted(e: &Env, reader: &Address, key_id: u32) {
    let k = TabKey::Granted(reader.clone(), key_id);
    e.storage().persistent().set(&k, &true);
    ttl::extend_persistent(e, &k);
}

pub fn grant_limits(e: &Env) -> Option<GrantLimits> {
    e.storage().instance().get(&TabKey::GrantLimits)
}

pub fn set_grant_limits(e: &Env, limits: &GrantLimits) {
    e.storage().instance().set(&TabKey::GrantLimits, limits);
}

/// The current grant day and what grantors gave on it (0 on a new day).
pub fn grant_day(e: &Env) -> GrantDay {
    let day = e.ledger().timestamp() / GRANT_DAY_SECONDS;
    match e.storage().instance().get::<_, GrantDay>(&TabKey::GrantDay) {
        Some(stored) if stored.day == day => stored,
        _ => GrantDay { day, given: 0 },
    }
}

pub fn set_grant_day(e: &Env, grant_day: &GrantDay) {
    e.storage().instance().set(&TabKey::GrantDay, grant_day);
}

pub fn granted_total(e: &Env, reader: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&TabKey::GrantedTotal(reader.clone()))
        .unwrap_or(0)
}

pub fn set_granted_total(e: &Env, reader: &Address, total: i128) {
    let key = TabKey::GrantedTotal(reader.clone());
    e.storage().persistent().set(&key, &total);
    ttl::extend_persistent(e, &key);
}
