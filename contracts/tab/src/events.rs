//! Events. Specification: `03-tab-contract.md`, section 3.9.
//!
//! The first topic is the snake_case event name. Data is a map.

use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent(data_format = "map")]
pub struct Deposited {
    #[topic]
    pub reader: Address,
    pub amount: i128,
    pub balance_after: i128,
}

#[contractevent(data_format = "map")]
pub struct KeyRegistered {
    #[topic]
    pub reader: Address,
    pub key_id: u32,
    pub public_key: BytesN<32>,
    pub valid_until: u32,
    pub spend_limit: i128,
}

#[contractevent(data_format = "map")]
pub struct KeyRevoked {
    #[topic]
    pub reader: Address,
    pub key_id: u32,
    pub valid_until: u32,
}

#[contractevent(data_format = "map")]
pub struct TabSettled {
    #[topic]
    pub reader: Address,
    #[topic]
    pub writer: Address,
    pub key_id: u32,
    pub cumulative: i128,
    pub paid_after: i128,
    pub gross: i128,
    pub fee: i128,
    pub receipts_root: BytesN<32>,
    pub by_writer: bool,
}

#[contractevent(data_format = "map")]
pub struct VoucherSkipped {
    #[topic]
    pub reader: Address,
    #[topic]
    pub writer: Address,
    pub key_id: u32,
    pub cumulative: i128,
    pub reason: u32,
}

#[contractevent(data_format = "map")]
pub struct Claimed {
    #[topic]
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent(data_format = "map")]
pub struct WithdrawStarted {
    #[topic]
    pub reader: Address,
    pub balance: i128,
    pub unlock_ledger: u32,
}

#[contractevent(data_format = "map")]
pub struct WithdrawCancelled {
    #[topic]
    pub reader: Address,
    pub balance: i128,
}

#[contractevent(data_format = "map")]
pub struct Withdrawn {
    #[topic]
    pub reader: Address,
    pub amount: i128,
}

#[contractevent(data_format = "map")]
pub struct LimitsSet {
    pub max_balance: i128,
    pub min_deposit: i128,
}

#[contractevent(data_format = "map")]
pub struct TreasurySet {
    pub previous: Address,
    pub new: Address,
}

#[contractevent(data_format = "map")]
pub struct AcceptorSet {
    pub public_key: BytesN<32>,
}

#[contractevent(data_format = "map")]
pub struct Migrated {
    pub from_version: u32,
    pub to_version: u32,
}

/// A grantor registered a device key that spends gift only: `grant_session`
/// (a first balance, cap at most the gift), or `grant_gift` with
/// `GiftKey::New` (cap the whole gift after the call; `amount` may be 0, a
/// new key for an unspent gift). `KeyRegistered` is published too, and
/// `Deposited` when `amount > 0`.
#[contractevent(data_format = "map")]
pub struct SessionGranted {
    #[topic]
    pub funder: Address,
    #[topic]
    pub reader: Address,
    pub key_id: u32,
    pub amount: i128,
    pub spend_limit: i128,
    pub gift_after: i128,
}

/// A grantor added to `reader`'s gift with `grant_gift` and
/// `GiftKey::Raise`. `Deposited` and `GrantKeyRaised` are published too.
#[contractevent(data_format = "map")]
pub struct GiftGranted {
    #[topic]
    pub funder: Address,
    #[topic]
    pub reader: Address,
    pub amount: i128,
    pub gift_after: i128,
}

/// `grant_gift` raised the cap of a reader's granted key by the gift
/// (`spend_limit` is the new cap). The key still spends gift only.
#[contractevent(data_format = "map")]
pub struct GrantKeyRaised {
    #[topic]
    pub reader: Address,
    pub key_id: u32,
    pub spend_limit: i128,
}

/// The admin set the grant limits (`set_grant_limits`).
#[contractevent(data_format = "map")]
pub struct GrantLimitsSet {
    pub daily_cap: i128,
    pub reader_cap: i128,
    pub key_cap: i128,
}

/// Companion to Deposited. Only Deposited credits the balance.
#[contractevent(data_format = "map")]
pub struct FundingApplied {
    #[topic]
    pub reader: Address,
    #[topic]
    pub reference: BytesN<32>,
    pub amount: i128,
    pub expected_unlock: u32,
    pub last_valid: u32,
}

#[contractevent(topics = ["funding_applied"], data_format = "map")]
pub struct SessionFundingApplied {
    #[topic]
    pub reader: Address,
    #[topic]
    pub reference: BytesN<32>,
    pub amount: i128,
    pub expected_unlock: u32,
    pub last_valid: u32,
    pub key_id: u32,
}
