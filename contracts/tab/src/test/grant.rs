//! Grants: `grant_session` and `grant_gift` (a newcomer's first tip with no
//! signature of the reader's own). Invariants:
//!
//! - G-1 A grant never reduces, locks or redirects money the reader added:
//!   two pots, a granted key spends the gift only and any other key the
//!   reader's own money only; a withdrawal pays everything but the unspent
//!   gift; no gift lands on an account with a pending withdrawal.
//! - G-2 A granted key spends gift only, at most its cap, and nothing of the
//!   reader's later deposits; anything more needs a key the reader approved.
//!   Its life is at most `MAX_GRANT_KEY_LIFETIME`.
//! - G-3 Only a `grantor` grants; `grant_session` only onto an unused account
//!   (no balance, no key, no withdrawal), so it cannot be replayed or used to
//!   put a key on an existing reader.
//! - G-4 Pause blocks both entry points.
//! - G-5 Fee and settlement math are unchanged for a granted tip (97.5% and 2.5%).
//! - G-6 The gift never exceeds the balance; tokens held = balances + claimable.
//! - G-7 `grant_gift` with `Raise` raises only a live, unrevoked granted key,
//!   by exactly the gift; with `New` it keys an unspent gift for a reader
//!   granted before; a gift never lands without a granted key; revoking a
//!   granted key never frees the gift for withdrawal.
//! - G-8 A mark never attaches to a key the reader approved: key ids are never
//!   reused, and only a grantor's call writes a mark, each on a new id.
//! - G-9 Settle order never decides whether an accepted tip is paid: with
//!   each pot covering its own tips, every order pays every tip in full.
use super::*;
use crate::contract::ROLE_GRANTOR;
use crate::{assert_tab_err, GiftKey, TabError, MAX_GRANT_KEY_LIFETIME};
use proptest::prelude::*;
use quilltip_shared::fee::tab_fee;
use quilltip_shared::DAY;
use soroban_sdk::Error;

pub(super) const GIFT: i128 = 5 * XLM;
const TIP: i128 = XLM;

pub(super) fn grantor(f: &Fixture) -> Address {
    let funder = Address::generate(&f.e);
    f.mint(&funder, MAX_BALANCE * 4);
    f.auth(
        &f.admin,
        "grant_role",
        (funder.clone(), ROLE_GRANTOR, f.admin.clone()).into_val(&f.e),
    );
    f.client().grant_role(&funder, &ROLE_GRANTOR, &f.admin);
    // Grant limits are tested in `grant_limits.rs`; here they are out of reach.
    f.open_grant_limits();
    funder
}

pub(super) type TryGrant =
    Result<Result<u32, soroban_sdk::ConversionError>, Result<Error, soroban_sdk::InvokeError>>;

pub(super) fn try_grant(
    f: &Fixture,
    funder: &Address,
    reader: &Address,
    amount: i128,
    key: &ed25519_dalek::SigningKey,
    valid_until: u32,
    cap: i128,
) -> TryGrant {
    let pk = public_key(&f.e, key);
    let args = (
        funder.clone(),
        reader.clone(),
        amount,
        pk.clone(),
        valid_until,
        cap,
    )
        .into_val(&f.e);
    f.auth_with_transfer(funder, "grant_session", args, amount);
    f.client()
        .try_grant_session(funder, reader, &amount, &pk, &valid_until, &cap)
}

pub(super) fn grant(
    f: &Fixture,
    funder: &Address,
    reader: &Address,
    amount: i128,
    key: &ed25519_dalek::SigningKey,
    cap: i128,
) -> u32 {
    let valid_until = f.now() + DAY + DAY / 24;
    try_grant(f, funder, reader, amount, key, valid_until, cap)
        .expect("grant_session")
        .expect("key id")
}

pub(super) type TryGift =
    Result<Result<u32, soroban_sdk::ConversionError>, Result<Error, soroban_sdk::InvokeError>>;

/// A gift that raises the reader's first granted key (id 0).
pub(super) fn try_gift(f: &Fixture, funder: &Address, reader: &Address, amount: i128) -> TryGift {
    try_gift_key(f, funder, reader, amount, GiftKey::Raise(0))
}

pub(super) fn try_gift_key(
    f: &Fixture,
    funder: &Address,
    reader: &Address,
    amount: i128,
    key: GiftKey,
) -> TryGift {
    let args = (funder.clone(), reader.clone(), amount, key.clone()).into_val(&f.e);
    if amount > 0 {
        f.auth_with_transfer(funder, "grant_gift", args, amount);
    } else {
        f.auth(funder, "grant_gift", args);
    }
    f.client().try_grant_gift(funder, reader, &amount, &key)
}

/// `GiftKey::New` with `key`, living `life` ledgers.
pub(super) fn new_key(f: &Fixture, key: &ed25519_dalek::SigningKey, life: u32) -> GiftKey {
    GiftKey::New(public_key(&f.e, key), f.now() + life)
}

pub(super) fn revoke(f: &Fixture, reader: &Address, key_id: u32) {
    f.auth(
        reader,
        "revoke_key",
        (reader.clone(), key_id).into_val(&f.e),
    );
    f.client().revoke_key(reader, &key_id);
}

fn own_key(
    f: &Fixture,
    reader: &Address,
    label: &str,
    cap: i128,
) -> (ed25519_dalek::SigningKey, u32) {
    let k = signing_key(label);
    let id = f.open_session(reader, 0, &k, f.now() + 7 * DAY, cap);
    (k, id)
}

pub(super) fn tip(
    f: &Fixture,
    reader: &Address,
    writer: &Address,
    key_id: u32,
    key: &ed25519_dalek::SigningKey,
    cumulative: i128,
) -> crate::SettleSummary {
    f.settle(&vec1(
        &f.e,
        f.voucher(reader, writer, key_id, key, cumulative),
    ))
}

pub(super) fn unauthorized() -> Option<Result<Error, soroban_sdk::InvokeError>> {
    Some(Ok(Error::from_contract_error(2000)))
}

#[test]
fn grant_session_gives_a_balance_and_a_key_capped_at_the_gift() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let key = signing_key("newcomer");
    let before = f.balance(&funder);
    let key_id = grant(&f, &funder, &reader, GIFT, &key, TIP);
    // Deposited, KeyRegistered and SessionGranted, as `open_session` publishes the first two.
    assert_eq!(f.tab_events().len(), 3);
    assert_eq!(key_id, 0);
    assert_eq!(f.balance(&funder), before - GIFT);
    let acct = f.client().account(&reader).unwrap();
    assert_eq!(acct.balance, GIFT);
    assert_eq!(f.client().gift(&reader), GIFT);
    assert!(f.client().is_granted_key(&reader, &key_id));
    let k = f.client().session_key(&reader, &key_id).unwrap();
    assert_eq!(k.spend_limit, TIP);
}

#[test]
fn g3_only_a_grantor_grants() {
    let f = Fixture::new();
    let stranger = Address::generate(&f.e);
    f.mint(&stranger, MAX_BALANCE);
    let reader = Address::generate(&f.e);
    let r = try_grant(
        &f,
        &stranger,
        &reader,
        GIFT,
        &signing_key("k"),
        f.now() + 2 * DAY,
        TIP,
    );
    assert_eq!(r.err(), unauthorized());
    assert_eq!(try_gift(&f, &stranger, &reader, GIFT).err(), unauthorized());
    assert!(f.client().account(&reader).is_none());
}

#[test]
fn g2_cap_above_the_gift_is_refused() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let k = signing_key("k");
    let until = f.now() + 2 * DAY;
    assert_tab_err!(
        try_grant(&f, &funder, &reader, GIFT, &k, until, GIFT + 1),
        TabError::GrantCapAboveAmount
    );
    assert_tab_err!(
        try_grant(&f, &funder, &reader, GIFT, &k, until, 0),
        TabError::InvalidKey
    );
    assert_tab_err!(
        try_grant(&f, &funder, &reader, MIN_DEPOSIT - 1, &k, until, 1),
        TabError::BelowMinimumDeposit
    );
    assert_tab_err!(
        try_grant(&f, &funder, &reader, GIFT, &k, f.now(), TIP),
        TabError::InvalidKeyExpiry
    );
}

#[test]
fn g3_no_grant_onto_an_account_in_use_and_no_replay() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let until = f.now() + 2 * DAY;
    // A reader who deposited their own money.
    let (with_balance, _, _) = f.reader(10 * XLM, 10 * XLM);
    assert_tab_err!(
        try_grant(
            &f,
            &funder,
            &with_balance,
            GIFT,
            &signing_key("a"),
            until,
            TIP
        ),
        TabError::GrantAccountInUse
    );
    // A reader with a key and no balance.
    let keyed = Address::generate(&f.e);
    own_key(&f, &keyed, "keyed", XLM);
    assert_tab_err!(
        try_grant(&f, &funder, &keyed, GIFT, &signing_key("b"), until, TIP),
        TabError::GrantAccountInUse
    );
    // The same grant twice.
    let fresh = Address::generate(&f.e);
    grant(&f, &funder, &fresh, GIFT, &signing_key("c"), TIP);
    assert_tab_err!(
        try_grant(&f, &funder, &fresh, GIFT, &signing_key("c"), until, TIP),
        TabError::GrantAccountInUse
    );
    assert_eq!(f.client().account(&fresh).unwrap().next_key_id, 1);
}

#[test]
fn g3_a_revoked_grantor_grants_nothing_and_a_grantor_cannot_pass_the_role_on() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let other = Address::generate(&f.e);
    // A grantor is not an admin of its role.
    f.auth(
        &funder,
        "grant_role",
        (other.clone(), ROLE_GRANTOR, funder.clone()).into_val(&f.e),
    );
    assert!(f
        .client()
        .try_grant_role(&other, &ROLE_GRANTOR, &funder)
        .is_err());
    assert!(f.client().has_role(&other, &ROLE_GRANTOR).is_none());
    // Revoked by the admin, it grants nothing.
    f.auth(
        &f.admin,
        "revoke_role",
        (funder.clone(), ROLE_GRANTOR, f.admin.clone()).into_val(&f.e),
    );
    f.client().revoke_role(&funder, &ROLE_GRANTOR, &f.admin);
    let reader = Address::generate(&f.e);
    let r = try_grant(
        &f,
        &funder,
        &reader,
        GIFT,
        &signing_key("rev"),
        f.now() + DAY,
        TIP,
    );
    assert_eq!(r.err(), unauthorized());
    assert!(f.client().account(&reader).is_none());
}

#[test]
fn g3_a_grant_above_the_balance_cap_is_refused() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    assert_tab_err!(
        try_grant(
            &f,
            &funder,
            &reader,
            MAX_BALANCE + 1,
            &signing_key("cap"),
            f.now() + DAY,
            TIP
        ),
        TabError::BalanceCapExceeded
    );
    grant(&f, &funder, &reader, MAX_BALANCE, &signing_key("cap"), TIP);
    assert_tab_err!(
        try_gift(&f, &funder, &reader, MIN_DEPOSIT),
        TabError::BalanceCapExceeded
    );
}

#[test]
fn g3_no_grant_onto_a_reader_who_only_deposited() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    f.deposit(&reader, 2 * XLM);
    assert_eq!(f.client().account(&reader).unwrap().next_key_id, 0);
    assert_tab_err!(
        try_grant(
            &f,
            &funder,
            &reader,
            GIFT,
            &signing_key("dep"),
            f.now() + DAY,
            TIP
        ),
        TabError::GrantAccountInUse
    );
}

#[test]
fn g1_no_gift_onto_a_pending_withdrawal() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let (reader, _, _) = f.reader(10 * XLM, 10 * XLM);
    f.withdraw_start(&reader);
    assert_tab_err!(
        try_gift(&f, &funder, &reader, GIFT),
        TabError::WithdrawPending
    );
    // The withdrawal is untouched.
    assert_ne!(f.client().account(&reader).unwrap().withdraw_unlock, 0);
}

#[test]
fn g4_pause_blocks_grants() {
    let f = Fixture::new();
    let funder = grantor(&f);
    f.pause();
    let reader = Address::generate(&f.e);
    assert!(try_grant(
        &f,
        &funder,
        &reader,
        GIFT,
        &signing_key("p"),
        f.now() + 2 * DAY,
        TIP
    )
    .is_err());
    assert!(try_gift(&f, &funder, &reader, GIFT).is_err());
    f.unpause();
    let key = grant(&f, &funder, &reader, GIFT, &signing_key("p"), TIP);
    // On a reader granted before: pause refuses both kinds of gift, and
    // nothing else does.
    f.pause();
    assert!(try_gift_key(&f, &funder, &reader, TIP, GiftKey::Raise(key)).is_err());
    assert!(try_gift_key(
        &f,
        &funder,
        &reader,
        0,
        new_key(&f, &signing_key("p2"), DAY)
    )
    .is_err());
    assert_eq!(f.client().gift(&reader), GIFT);
    f.unpause();
    try_gift_key(&f, &funder, &reader, TIP, GiftKey::Raise(key))
        .unwrap()
        .unwrap();
    assert_eq!(f.client().gift(&reader), GIFT + TIP);
}

#[test]
fn g1_a_second_granted_key_never_spends_own_money_after_the_gift_is_spent() {
    // Two granted keys whose caps add up past the gift: once one has spent
    // the gift, the other spends nothing, though own money is there. The
    // second key here is another grantor's, so this is also what a stolen
    // grantor key can do.
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let other = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let writer = Address::generate(&f.e);
    let k0 = signing_key("two-g0");
    let k1 = signing_key("two-g1");
    let g0 = grant(&f, &funder, &reader, GIFT, &k0, GIFT);
    let g1 = try_gift_key(&f, &other, &reader, 0, new_key(&f, &k1, DAY))
        .unwrap()
        .unwrap();
    assert_eq!(
        f.client().session_key(&reader, &g1).unwrap().spend_limit,
        GIFT
    );
    f.deposit(&reader, 10 * XLM);
    assert_eq!(tip(&f, &reader, &writer, g0, &k0, GIFT).gross, GIFT);
    let s = tip(&f, &reader, &writer, g1, &k1, GIFT);
    assert_eq!((s.settled, s.gross), (0, 0));
    assert_eq!(f.client().account(&reader).unwrap().balance, 10 * XLM);
    assert_eq!(f.client().gift(&reader), 0);
}

#[test]
fn g7_a_raise_is_taken_at_the_last_valid_ledger_and_not_after() {
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let key = grant(&f, &funder, &reader, GIFT, &signing_key("edge"), GIFT);
    let until = f.client().session_key(&reader, &key).unwrap().valid_until;
    f.e.ledger().set_sequence_number(until);
    try_gift_key(&f, &funder, &reader, TIP, GiftKey::Raise(key))
        .unwrap()
        .unwrap();
    f.advance(1);
    assert_tab_err!(
        try_gift_key(&f, &funder, &reader, TIP, GiftKey::Raise(key)),
        TabError::GrantKeyNotLive
    );
}

/// The data fields of the last event named `name` in the last invocation.
pub(super) fn event_fields(
    f: &Fixture,
    name: &str,
) -> std::collections::BTreeMap<std::string::String, soroban_sdk::xdr::ScVal> {
    use soroban_sdk::xdr::{ContractEventBody, ScVal};
    let event = f
        .tab_events()
        .into_iter()
        .rev()
        .find(|e| {
            let ContractEventBody::V0(body) = &e.body;
            matches!(body.topics.first(), Some(ScVal::Symbol(s)) if s.0.as_slice() == name.as_bytes())
        })
        .unwrap_or_else(|| panic!("no {name} event"));
    let ContractEventBody::V0(body) = event.body;
    let ScVal::Map(Some(map)) = body.data else {
        panic!("{name}: data is not a map")
    };
    map.0
        .iter()
        .map(|entry| {
            let ScVal::Symbol(key) = &entry.key else {
                panic!("{name}: key is not a symbol")
            };
            (
                std::string::String::from_utf8(key.0.to_vec()).unwrap(),
                entry.val.clone(),
            )
        })
        .collect()
}

pub(super) fn i128_of(v: &soroban_sdk::xdr::ScVal) -> i128 {
    match v {
        soroban_sdk::xdr::ScVal::I128(p) => ((p.hi as i128) << 64) | p.lo as i128,
        other => panic!("not an i128: {other:?}"),
    }
}

fn u32_of(v: &soroban_sdk::xdr::ScVal) -> u32 {
    match v {
        soroban_sdk::xdr::ScVal::U32(n) => *n,
        other => panic!("not a u32: {other:?}"),
    }
}

/// The names of the Tab events of the last invocation, in emission order.
fn event_names(f: &Fixture) -> std::vec::Vec<std::string::String> {
    use soroban_sdk::xdr::{ContractEventBody, ScVal};
    f.tab_events()
        .into_iter()
        .map(|e| {
            let ContractEventBody::V0(body) = e.body;
            match body.topics.first() {
                Some(ScVal::Symbol(s)) => std::string::String::from_utf8(s.0.to_vec()).unwrap(),
                other => panic!("first topic is not a symbol: {other:?}"),
            }
        })
        .collect()
}

#[test]
fn g7_a_grant_publishes_its_key_before_the_grant_event() {
    // The index marks a key from `session_granted`, so `key_registered`
    // must come first in the same transaction (the chain tests ingest this
    // order: tab-gift-order "a grant transaction in the contract's order").
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    grant(&f, &funder, &reader, GIFT, &signing_key("order"), GIFT);
    assert_eq!(
        event_names(&f),
        ["deposited", "key_registered", "session_granted"]
    );
    try_gift_key(
        &f,
        &funder,
        &reader,
        0,
        new_key(&f, &signing_key("order2"), DAY),
    )
    .unwrap()
    .unwrap();
    assert_eq!(event_names(&f), ["key_registered", "session_granted"]);
    try_gift_key(
        &f,
        &funder,
        &reader,
        GIFT,
        new_key(&f, &signing_key("order3"), DAY),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        event_names(&f),
        ["deposited", "key_registered", "session_granted"]
    );
    try_gift(&f, &funder, &reader, GIFT).unwrap().unwrap();
    assert_eq!(
        event_names(&f),
        ["deposited", "grant_key_raised", "gift_granted"]
    );
}

#[test]
fn g7_grant_events_carry_the_gift_after_and_the_key() {
    // The index sets the gift from `gift_after` as an absolute value.
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let writer = Address::generate(&f.e);
    let gk = signing_key("events");
    let key = grant(&f, &funder, &reader, GIFT, &gk, GIFT);
    let e = event_fields(&f, "session_granted");
    assert_eq!(u32_of(&e["key_id"]), key);
    assert_eq!(i128_of(&e["amount"]), GIFT);
    assert_eq!(i128_of(&e["spend_limit"]), GIFT);
    assert_eq!(i128_of(&e["gift_after"]), GIFT);
    // A tip spends 1 of the gift: gift 4.
    assert_eq!(tip(&f, &reader, &writer, key, &gk, TIP).gross, TIP);
    // Raise by 5: gift_after 9, the key's new cap 10.
    try_gift_key(&f, &funder, &reader, GIFT, GiftKey::Raise(key))
        .unwrap()
        .unwrap();
    let raised = event_fields(&f, "grant_key_raised");
    assert_eq!(u32_of(&raised["key_id"]), key);
    assert_eq!(i128_of(&raised["spend_limit"]), 2 * GIFT);
    let gift = event_fields(&f, "gift_granted");
    assert_eq!(i128_of(&gift["amount"]), GIFT);
    assert_eq!(i128_of(&gift["gift_after"]), 2 * GIFT - TIP);
    // New with no money: gift_after is the gift as it is, the cap the same.
    let id = try_gift_key(
        &f,
        &funder,
        &reader,
        0,
        new_key(&f, &signing_key("ev2"), DAY),
    )
    .unwrap()
    .unwrap();
    let keyed = event_fields(&f, "session_granted");
    assert_eq!(u32_of(&keyed["key_id"]), id);
    assert_eq!(i128_of(&keyed["amount"]), 0);
    assert_eq!(i128_of(&keyed["spend_limit"]), 2 * GIFT - TIP);
    assert_eq!(i128_of(&keyed["gift_after"]), 2 * GIFT - TIP);
}

#[test]
fn g5_a_granted_tip_settles_with_the_same_fee_math() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let writer = Address::generate(&f.e);
    let key = signing_key("fee");
    let key_id = grant(&f, &funder, &reader, GIFT, &key, TIP);
    let s = tip(&f, &reader, &writer, key_id, &key, TIP);
    let fee = tab_fee(0, TIP).unwrap();
    assert_eq!((s.settled, s.gross, s.fee), (1, TIP, fee));
    assert_eq!(f.client().claimable(&writer), TIP - fee);
    assert_eq!(f.client().claimable(&f.treasury), fee);
    assert_eq!(fee * 40, TIP); // 2.5%
    assert_eq!(f.client().gift(&reader), GIFT - TIP);
}

#[test]
fn g2_granted_key_spends_at_most_its_cap() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let writer = Address::generate(&f.e);
    let key = signing_key("cap");
    let key_id = grant(&f, &funder, &reader, GIFT, &key, TIP);
    assert_eq!(tip(&f, &reader, &writer, key_id, &key, TIP).gross, TIP);
    // A second tip under the same key: nothing left under the cap.
    let s = tip(&f, &reader, &writer, key_id, &key, 2 * TIP);
    assert_eq!((s.settled, s.skipped), (0, 1));
    assert_eq!(f.client().account(&reader).unwrap().balance, GIFT - TIP);
}

#[test]
fn g2_granted_key_never_spends_own_money_and_an_own_key_never_spends_the_gift() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let writer = Address::generate(&f.e);
    let gk = signing_key("gift-key");
    let gift_key = grant(&f, &funder, &reader, GIFT, &gk, GIFT);
    // A key the reader approved, with no own money: the gift is not its pot.
    let (ok, own) = own_key(&f, &reader, "own", 100 * XLM);
    let s = tip(&f, &reader, &writer, own, &ok, TIP);
    assert_eq!((s.settled, s.skipped), (0, 1));
    assert_eq!(f.client().gift(&reader), GIFT);
    // The reader adds their own money.
    f.deposit(&reader, 10 * XLM);
    // The granted key spends its whole gift and nothing of the own money.
    assert_eq!(tip(&f, &reader, &writer, gift_key, &gk, GIFT).gross, GIFT);
    assert_eq!(f.client().gift(&reader), 0);
    assert_eq!(f.client().account(&reader).unwrap().balance, 10 * XLM);
    // A raised cap reaches only the new gift.
    try_gift(&f, &funder, &reader, GIFT).unwrap().unwrap();
    assert_eq!(
        tip(&f, &reader, &writer, gift_key, &gk, 3 * GIFT).gross,
        GIFT
    );
    assert_eq!(f.client().account(&reader).unwrap().balance, 10 * XLM);
    // The own key spends own money only.
    let s = tip(&f, &reader, &writer, own, &ok, 4 * XLM);
    assert_eq!(s.gross, 4 * XLM);
    assert_eq!(f.client().account(&reader).unwrap().balance, 6 * XLM);
    assert_eq!(f.client().gift(&reader), 0);
}

#[test]
fn g1_each_key_spends_its_own_pot_and_withdrawal_pays_all_own_money() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let writer = Address::generate(&f.e);
    let gk = signing_key("g1");
    let gift_key = grant(&f, &funder, &reader, GIFT, &gk, TIP);
    f.deposit(&reader, 10 * XLM);
    assert_eq!(tip(&f, &reader, &writer, gift_key, &gk, TIP).gross, TIP);
    // An own key's tip spends own money; the gift is untouched.
    let (ok, own) = own_key(&f, &reader, "own-g1", 100 * XLM);
    assert_eq!(tip(&f, &reader, &writer, own, &ok, 2 * XLM).gross, 2 * XLM);
    assert_eq!(f.client().gift(&reader), GIFT - TIP);
    // Withdrawal pays every unit of own money left; the gift stays.
    let before = f.balance(&reader);
    f.withdraw_start(&reader);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&reader), 8 * XLM);
    assert_eq!(f.balance(&reader), before + 8 * XLM);
    let acct = f.client().account(&reader).unwrap();
    assert_eq!(acct.balance, GIFT - TIP);
    assert_eq!(f.client().gift(&reader), GIFT - TIP);
}

#[test]
fn g1_a_gift_alone_cannot_be_withdrawn() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    grant(&f, &funder, &reader, GIFT, &signing_key("w"), TIP);
    f.auth(&reader, "withdraw_start", (reader.clone(),).into_val(&f.e));
    assert_tab_err!(
        f.client().try_withdraw_start(&reader),
        TabError::NothingToWithdraw
    );
}

#[test]
fn g1_a_granted_tip_waiting_to_settle_is_paid_in_full_around_a_withdrawal() {
    // A granted-key tip the server accepted settles before or after the
    // reader's withdrawal: either way the withdrawal pays exactly the
    // reader's own money, and the tip is paid in full from the gift.
    for settle_first in [true, false] {
        let f = Fixture::quiet();
        let funder = grantor(&f);
        let reader = Address::generate(&f.e);
        f.mint(&reader, MAX_BALANCE);
        let writer = Address::generate(&f.e);
        let gk = signing_key("wait-gift");
        let gift_key = grant(&f, &funder, &reader, GIFT, &gk, GIFT);
        f.deposit(&reader, 10 * XLM);
        let voucher = f.voucher(&reader, &writer, gift_key, &gk, 4 * XLM);
        if settle_first {
            assert_eq!(f.settle(&vec1(&f.e, voucher.clone())).gross, 4 * XLM);
        }
        let before = f.balance(&reader);
        f.withdraw_start(&reader);
        f.advance(crate::WITHDRAW_DELAY);
        assert_eq!(f.withdraw(&reader), 10 * XLM, "settle_first={settle_first}");
        assert_eq!(f.balance(&reader), before + 10 * XLM);
        if !settle_first {
            assert_eq!(f.settle(&vec1(&f.e, voucher)).gross, 4 * XLM);
        }
        // What is left is gift, and it is exactly the gift less the tip.
        let acct = f.client().account(&reader).unwrap();
        assert_eq!(acct.balance, GIFT - 4 * XLM);
        assert_eq!(f.client().gift(&reader), GIFT - 4 * XLM);
    }
}

#[test]
fn g1_a_new_granted_key_during_a_pending_withdrawal_leaves_it_unchanged() {
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    grant(&f, &funder, &reader, GIFT, &signing_key("pw-first"), GIFT);
    f.deposit(&reader, 10 * XLM);
    f.withdraw_start(&reader);
    let unlock = f.client().account(&reader).unwrap().withdraw_unlock;
    // A gift with money is refused; a new key for the unspent gift is not.
    assert_tab_err!(
        try_gift_key(
            &f,
            &funder,
            &reader,
            GIFT,
            new_key(&f, &signing_key("pw-a"), DAY)
        ),
        TabError::WithdrawPending
    );
    let id = try_gift_key(
        &f,
        &funder,
        &reader,
        0,
        new_key(&f, &signing_key("pw-b"), DAY),
    )
    .unwrap()
    .unwrap();
    assert!(f.client().is_granted_key(&reader, &id));
    assert_eq!(f.client().account(&reader).unwrap().withdraw_unlock, unlock);
    let before = f.balance(&reader);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&reader), 10 * XLM);
    assert_eq!(f.balance(&reader), before + 10 * XLM);
    assert_eq!(f.client().account(&reader).unwrap().balance, GIFT);
    assert_eq!(f.client().gift(&reader), GIFT);
}

#[test]
fn g2_the_granted_mark_is_persistent_and_outlives_its_key() {
    // A temporary mark could lapse while its key can still settle (if the
    // network's maximum TTL fell below a key's reach), turning the key into
    // an ordinary key. The mark is persistent instead, extended like the
    // account, and still there after the key's own Session entry has gone.
    use crate::storage::TabKey;
    use quilltip_shared::TTL_EXTEND_TO;
    use soroban_sdk::testutils::storage::Persistent as _;
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let valid_until = f.now() + DAY;
    let key_id = try_grant(
        &f,
        &funder,
        &reader,
        GIFT,
        &signing_key("mark"),
        valid_until,
        GIFT,
    )
    .unwrap()
    .unwrap();
    let ttl = f.e.as_contract(&f.tab, || {
        f.e.storage()
            .persistent()
            .get_ttl(&TabKey::Granted(reader.clone(), key_id))
    });
    assert_eq!(ttl, TTL_EXTEND_TO);
    f.e.ledger()
        .set_sequence_number(crate::storage::settle_deadline(valid_until) + 1);
    assert!(f.client().session_key(&reader, &key_id).is_none());
    assert!(f.client().is_granted_key(&reader, &key_id));
}

/// After the granted key is done with, the reader's own key, opened with
/// their own money, spends own money: the mark stays on the granted key's id
/// alone, because key ids are never reused (`next_key_id` only grows, and an
/// account is never removed) and only `grant_session` writes a mark, on the
/// reader's first key id.
fn own_key_after(f: &Fixture, end_granted: impl Fn(&Fixture, &Address, u32)) {
    let funder = grantor(f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let writer = Address::generate(&f.e);
    let gk = signing_key("before-own");
    let granted = grant(f, &funder, &reader, GIFT, &gk, GIFT);
    assert_eq!(granted, 0);
    // Spend the whole gift with the granted key.
    assert_eq!(tip(f, &reader, &writer, granted, &gk, GIFT).gross, GIFT);
    end_granted(f, &reader, granted);
    // The reader opens a session with their own money.
    let ok = signing_key("own-after");
    let own = f.open_session(&reader, 10 * XLM, &ok, f.now() + 7 * DAY, 10 * XLM);
    assert_ne!(own, granted);
    assert_eq!(own, f.client().account(&reader).unwrap().next_key_id - 1);
    assert!(!f.client().is_granted_key(&reader, &own));
    assert!(f.client().is_granted_key(&reader, &granted));
    // That key spends own money.
    assert_eq!(f.client().gift(&reader), 0);
    assert_eq!(tip(f, &reader, &writer, own, &ok, 4 * XLM).gross, 4 * XLM);
    assert_eq!(f.client().account(&reader).unwrap().balance, 6 * XLM);
}

#[test]
fn g8_an_own_key_after_the_granted_key_ends_spends_own_money() {
    own_key_after(&Fixture::quiet(), |f, _, _| {
        f.e.ledger()
            .set_sequence_number(f.now() + DAY + DAY / 24 + crate::SETTLE_GRACE + 1);
    });
}

#[test]
fn g8_an_own_key_after_the_granted_key_is_revoked_spends_own_money() {
    own_key_after(&Fixture::quiet(), revoke);
}

#[test]
fn g8_an_own_key_after_a_second_grant_and_a_new_granted_key_spends_own_money() {
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let writer = Address::generate(&f.e);
    let gk = signing_key("second-day");
    let granted = grant(&f, &funder, &reader, GIFT, &gk, GIFT);
    f.advance(DAY / 2);
    // A second grant on a later day raises the key; a new phone gets a new
    // granted key for the gift, with no transfer.
    try_gift(&f, &funder, &reader, GIFT).unwrap().unwrap();
    let phone = signing_key("new-phone");
    let second = try_gift_key(&f, &funder, &reader, 0, new_key(&f, &phone, DAY))
        .unwrap()
        .unwrap();
    assert_eq!(second, 1);
    // The reader opens a session with their own money.
    let ok = signing_key("own-second");
    let own = f.open_session(&reader, 10 * XLM, &ok, f.now() + 7 * DAY, 100 * XLM);
    assert!(!f.client().is_granted_key(&reader, &own));
    // It spends own money only, at most all of it.
    let s = tip(&f, &reader, &writer, own, &ok, 3 * GIFT + 4 * XLM);
    assert_eq!(s.gross, 10 * XLM);
    assert_eq!(f.client().gift(&reader), 2 * GIFT);
    assert_eq!(f.client().account(&reader).unwrap().balance, 2 * GIFT);
    // Only the grantor's keys were marked.
    for id in 0..f.client().account(&reader).unwrap().next_key_id {
        assert_eq!(
            f.client().is_granted_key(&reader, &id),
            id == granted || id == second
        );
    }
}

#[test]
fn g7_a_gift_never_lands_without_a_granted_key() {
    let f = Fixture::new();
    let funder = grantor(&f);
    // A reader never granted, with a key of their own as id 0.
    let (stranger, _, _) = f.reader(10 * XLM, 10 * XLM);
    assert_tab_err!(
        try_gift(&f, &funder, &stranger, GIFT),
        TabError::GrantKeyNotLive
    );
    assert_tab_err!(
        try_gift_key(
            &f,
            &funder,
            &stranger,
            GIFT,
            new_key(&f, &signing_key("s"), DAY)
        ),
        TabError::GrantNotStarted
    );
    let nobody = Address::generate(&f.e);
    assert_tab_err!(
        try_gift_key(&f, &funder, &nobody, 0, new_key(&f, &signing_key("n"), DAY)),
        TabError::GrantNotStarted
    );
    assert_eq!(f.client().gift(&stranger), 0);
    // A granted reader: a raise with no amount moves nothing.
    let reader = Address::generate(&f.e);
    grant(&f, &funder, &reader, GIFT, &signing_key("first"), TIP);
    assert_tab_err!(
        try_gift_key(&f, &funder, &reader, 0, GiftKey::Raise(0)),
        TabError::GrantNothingToKey
    );
    // After the first key ended, a raise is refused and a new key is the way.
    f.advance(DAY + DAY / 24 + 1);
    assert_tab_err!(
        try_gift(&f, &funder, &reader, GIFT),
        TabError::GrantKeyNotLive
    );
    let id = try_gift_key(
        &f,
        &funder,
        &reader,
        0,
        new_key(&f, &signing_key("again"), DAY),
    )
    .unwrap()
    .unwrap();
    // KeyRegistered and SessionGranted, no transfer.
    assert_eq!(f.tab_events().len(), 2);
    assert!(f.client().is_granted_key(&reader, &id));
    assert_eq!(
        f.client().session_key(&reader, &id).unwrap().spend_limit,
        GIFT
    );
    assert_eq!(f.client().gift(&reader), GIFT);
    assert_eq!(f.client().account(&reader).unwrap().balance, GIFT);
}

#[test]
fn g7_a_new_key_needs_an_unspent_gift_when_nothing_is_added() {
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let writer = Address::generate(&f.e);
    let gk = signing_key("spent");
    let id = grant(&f, &funder, &reader, GIFT, &gk, GIFT);
    assert_eq!(tip(&f, &reader, &writer, id, &gk, GIFT).gross, GIFT);
    assert_tab_err!(
        try_gift_key(&f, &funder, &reader, 0, new_key(&f, &signing_key("x"), DAY)),
        TabError::GrantNothingToKey
    );
    // With an amount, the new key is capped at the whole gift after the call.
    let id2 = try_gift_key(
        &f,
        &funder,
        &reader,
        GIFT,
        new_key(&f, &signing_key("y"), DAY),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        f.client().session_key(&reader, &id2).unwrap().spend_limit,
        GIFT
    );
    assert_eq!(f.client().gift(&reader), GIFT);
}

#[test]
fn g2_a_granted_key_lives_at_most_seven_days() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let k = signing_key("life");
    assert_eq!(MAX_GRANT_KEY_LIFETIME, 7 * DAY);
    let too_long = f.now() + MAX_GRANT_KEY_LIFETIME + 1;
    assert_tab_err!(
        try_grant(&f, &funder, &reader, GIFT, &k, too_long, GIFT),
        TabError::InvalidKeyExpiry
    );
    let id = try_grant(
        &f,
        &funder,
        &reader,
        GIFT,
        &k,
        f.now() + MAX_GRANT_KEY_LIFETIME,
        GIFT,
    )
    .unwrap()
    .unwrap();
    assert_eq!(id, 0);
    assert_tab_err!(
        try_gift_key(
            &f,
            &funder,
            &reader,
            0,
            new_key(&f, &k, MAX_GRANT_KEY_LIFETIME + 1)
        ),
        TabError::InvalidKeyExpiry
    );
    try_gift_key(
        &f,
        &funder,
        &reader,
        0,
        new_key(&f, &k, MAX_GRANT_KEY_LIFETIME),
    )
    .unwrap()
    .unwrap();
}

#[test]
fn reader_revokes_a_granted_key() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let key_id = grant(&f, &funder, &reader, GIFT, &signing_key("r"), TIP);
    revoke(&f, &reader, key_id);
    assert!(f.client().session_key(&reader, &key_id).unwrap().revoked);
}

#[test]
fn g7_revoking_the_gift_key_does_not_free_the_gift() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let key_id = grant(&f, &funder, &reader, GIFT, &signing_key("rv"), GIFT);
    f.deposit(&reader, 10 * XLM);
    revoke(&f, &reader, key_id);
    // The counter is unchanged by the revocation.
    assert_eq!(f.client().gift(&reader), GIFT);
    let before = f.balance(&reader);
    f.withdraw_start(&reader);
    f.advance(crate::WITHDRAW_DELAY);
    // Exactly the reader's own money leaves; the gift stays in the balance.
    assert_eq!(f.withdraw(&reader), 10 * XLM);
    assert_eq!(f.balance(&reader), before + 10 * XLM);
    assert_eq!(f.client().account(&reader).unwrap().balance, GIFT);
    assert_eq!(f.client().gift(&reader), GIFT);
    // And with only the gift left, nothing can be withdrawn.
    f.auth(&reader, "withdraw_start", (reader.clone(),).into_val(&f.e));
    assert_tab_err!(
        f.client().try_withdraw_start(&reader),
        TabError::NothingToWithdraw
    );
}

#[test]
fn g1_withdrawal_pays_exactly_own_money_while_a_gift_is_unspent() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    grant(&f, &funder, &reader, GIFT, &signing_key("own-only"), GIFT);
    f.deposit(&reader, 7 * XLM);
    f.deposit(&reader, 3 * XLM);
    assert_eq!(f.client().gift(&reader), GIFT);
    let before = f.balance(&reader);
    f.withdraw_start(&reader);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&reader), 10 * XLM);
    assert_eq!(f.balance(&reader), before + 10 * XLM);
    assert_eq!(f.client().account(&reader).unwrap().balance, GIFT);
}

#[test]
fn g7_a_second_grant_adds_to_the_counter_and_raises_the_same_key() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let writer = Address::generate(&f.e);
    let gk = signing_key("second");
    let key_id = grant(&f, &funder, &reader, GIFT, &gk, GIFT);
    assert_eq!(
        tip(&f, &reader, &writer, key_id, &gk, 4 * XLM).gross,
        4 * XLM
    );
    assert_eq!(f.client().gift(&reader), XLM);
    try_gift_key(&f, &funder, &reader, GIFT, GiftKey::Raise(key_id))
        .unwrap()
        .unwrap();
    // Deposited, GrantKeyRaised and GiftGranted.
    assert_eq!(f.tab_events().len(), 3);
    assert_eq!(f.client().gift(&reader), XLM + GIFT);
    let k = f.client().session_key(&reader, &key_id).unwrap();
    assert_eq!(k.spend_limit, 2 * GIFT);
    assert_eq!(f.client().account(&reader).unwrap().next_key_id, 1);
    // The same key keeps tipping, up to the whole gift and no further.
    let s = tip(&f, &reader, &writer, key_id, &gk, 4 * XLM + 7 * XLM);
    assert_eq!(s.gross, XLM + GIFT);
    assert_eq!(f.client().gift(&reader), 0);
}

#[test]
fn g7_only_a_live_granted_key_is_raised() {
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    let gift_key = grant(&f, &funder, &reader, GIFT, &signing_key("live"), GIFT);
    let (_, own) = own_key(&f, &reader, "own-raise", XLM);
    // A key the reader approved, and a key that does not exist.
    for id in [own, 7] {
        assert_tab_err!(
            try_gift_key(&f, &funder, &reader, GIFT, GiftKey::Raise(id)),
            TabError::GrantKeyNotLive
        );
    }
    assert_eq!(
        f.client().session_key(&reader, &own).unwrap().spend_limit,
        XLM
    );
    // A granted key past its end.
    f.advance(DAY + DAY / 24 + 1);
    assert_tab_err!(
        try_gift_key(&f, &funder, &reader, GIFT, GiftKey::Raise(gift_key)),
        TabError::GrantKeyNotLive
    );
    // A revoked granted key.
    let other = Address::generate(&f.e);
    let rk = grant(&f, &funder, &other, GIFT, &signing_key("rk"), GIFT);
    revoke(&f, &other, rk);
    assert_tab_err!(
        try_gift_key(&f, &funder, &other, GIFT, GiftKey::Raise(rk)),
        TabError::GrantKeyNotLive
    );
    // Nothing moved on any refusal.
    assert_eq!(f.client().gift(&reader), GIFT);
    assert_eq!(f.client().gift(&other), GIFT);
    assert_eq!(
        f.client()
            .session_key(&reader, &gift_key)
            .unwrap()
            .spend_limit,
        GIFT
    );
}

#[test]
fn g2_a_granted_key_spends_gift_only_up_to_its_settle_deadline() {
    // The `Granted` mark lives exactly as long as the key's settle window.
    let f = Fixture::new();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let writer = Address::generate(&f.e);
    let gk = signing_key("deadline");
    let valid_until = f.now() + DAY;
    let key_id = try_grant(&f, &funder, &reader, GIFT, &gk, valid_until, GIFT)
        .unwrap()
        .unwrap();
    assert_eq!(
        tip(&f, &reader, &writer, key_id, &gk, 4 * XLM).gross,
        4 * XLM
    );
    f.deposit(&reader, 10 * XLM);
    f.e.ledger()
        .set_sequence_number(crate::storage::settle_deadline(valid_until));
    assert!(f.client().is_granted_key(&reader, &key_id));
    // At the last ledger it may settle, the granted key still spends gift only.
    assert_eq!(tip(&f, &reader, &writer, key_id, &gk, 7 * XLM).gross, XLM);
    assert_eq!(f.client().account(&reader).unwrap().balance, 10 * XLM);
    // One ledger later it settles nothing, though its Session entry is kept
    // alive past the deadline (anyone can extend an entry on the network).
    let session = crate::storage::TabKey::Session(reader.clone(), key_id);
    f.e.as_contract(&f.tab, || {
        f.e.storage().temporary().extend_ttl(&session, 100, 100)
    });
    f.advance(1);
    assert!(f.client().session_key(&reader, &key_id).is_some());
    let other_writer = Address::generate(&f.e);
    let s = tip(&f, &reader, &other_writer, key_id, &gk, TIP);
    assert_eq!((s.settled, s.skipped), (0, 1));
    assert_eq!(f.client().account(&reader).unwrap().balance, 10 * XLM);
}

// ----- Settle order (G-9) -----

#[derive(Clone, Copy, Debug)]
enum Route {
    /// One `settle` call per voucher.
    Settler,
    /// One `settle_own` call per voucher, by its writer.
    Writer,
    /// All vouchers in one `settle` batch.
    Batch,
}

/// Two granted keys and one own key, each tip within its pot as the server
/// reserves it (gift 5: 2 and 3 on the granted keys; own 6: 6 on the own
/// key), then settled in `order` along `route`.
fn mixed_batch(order: [usize; 3], route: Route) {
    let f = Fixture::quiet();
    let funder = grantor(&f);
    let reader = Address::generate(&f.e);
    f.mint(&reader, MAX_BALANCE);
    let ga = signing_key("mix-gift-a");
    let gb = signing_key("mix-gift-b");
    let ok = signing_key("mix-own");
    let a = grant(&f, &funder, &reader, GIFT, &ga, GIFT);
    let b = try_gift_key(&f, &funder, &reader, 0, new_key(&f, &gb, DAY))
        .unwrap()
        .unwrap();
    let own = f.open_session(&reader, 6 * XLM, &ok, f.now() + 7 * DAY, 100 * XLM);
    let writers = [
        Address::generate(&f.e),
        Address::generate(&f.e),
        Address::generate(&f.e),
    ];
    let tips = [(a, &ga, 2 * XLM), (b, &gb, 3 * XLM), (own, &ok, 6 * XLM)];
    let vouchers: std::vec::Vec<Voucher> = tips
        .iter()
        .zip(writers.iter())
        .map(|((id, key, amount), w)| {
            let v = f.voucher(&reader, w, *id, key, *amount);
            f.accept(&v, key, &f.acceptor)
        })
        .collect();
    let mut own_left = 6 * XLM;
    let mut gift_left = GIFT;
    let mut paid = |i: usize, gross: i128| {
        assert_eq!(gross, tips[i].2, "tip {i} short in {order:?} by {route:?}");
        if i == 2 {
            own_left -= gross;
        } else {
            gift_left -= gross;
        }
        assert_eq!(f.client().gift(&reader), gift_left);
        let bal = f.client().account(&reader).unwrap().balance;
        // A granted key never touched own money, an own key never the gift.
        assert_eq!(bal - f.client().gift(&reader), own_left);
    };
    match route {
        Route::Settler => {
            for i in order {
                let s = f.settle(&vec1(&f.e, vouchers[i].clone()));
                paid(i, s.gross);
            }
        }
        Route::Writer => {
            for i in order {
                let s = f.settle_own(&writers[i], &vec1(&f.e, vouchers[i].clone()));
                paid(i, s.gross);
            }
        }
        Route::Batch => {
            let mut batch = Vec::new(&f.e);
            for i in order {
                batch.push_back(vouchers[i].clone());
            }
            let s = f.settle(&batch);
            assert_eq!((s.settled, s.gross), (3, 11 * XLM), "{order:?}");
        }
    }
    for (i, w) in writers.iter().enumerate() {
        let gross = tips[i].2;
        assert_eq!(f.client().claimable(w), gross - tab_fee(0, gross).unwrap());
    }
    assert_eq!(f.client().gift(&reader), 0);
    assert_eq!(f.client().account(&reader).unwrap().balance, 0);
}

#[test]
fn g9_every_settle_order_pays_every_accepted_tip_in_full() {
    let orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    for order in orders {
        for route in [Route::Settler, Route::Writer, Route::Batch] {
            mixed_batch(order, route);
        }
    }
}

// ----- Accounting across any order of operations -----

#[derive(Clone, Debug)]
enum Op {
    Grant(i128, i128),
    Gift(i128, bool),
    RevokeGiftKey,
    Deposit(i128),
    OwnKey,
    Tip(bool, i128),
    WithdrawStart,
    Withdraw,
    Advance(u32),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (MIN_DEPOSIT..=8 * XLM, 1i128..=8 * XLM).prop_map(|(a, c)| Op::Grant(a, c)),
        (MIN_DEPOSIT..=5 * XLM, any::<bool>()).prop_map(|(a, r)| Op::Gift(a, r)),
        Just(Op::RevokeGiftKey),
        (MIN_DEPOSIT..=5 * XLM).prop_map(Op::Deposit),
        Just(Op::OwnKey),
        (any::<bool>(), 1i128..=3 * XLM).prop_map(|(g, a)| Op::Tip(g, a)),
        Just(Op::WithdrawStart),
        Just(Op::Withdraw),
        (0u32..=2 * DAY).prop_map(Op::Advance),
    ]
}

/// The model: the reader's own money and the gift, tracked apart.
struct Model {
    own: i128,
    gift: i128,
    granted_spent: i128,
    granted_cap: i128,
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 64, .. ProptestConfig::default() })]

    #[test]
    fn grant_accounting_holds_for_any_order(ops in proptest::collection::vec(op(), 1..24)) {
        let f = Fixture::quiet();
        let funder = grantor(&f);
        let reader = Address::generate(&f.e);
        f.mint(&reader, MAX_BALANCE * 2);
        let writer = Address::generate(&f.e);
        let gk = signing_key("prop-gift");
        let ok = signing_key("prop-own");
        let gk2 = signing_key("prop-gift-2");
        let mut gift_key: Option<u32> = None;
        let mut gift_key_until = 0u32;
        let mut gift_key_revoked = false;
        let mut own_key_id: Option<u32> = None;
        let mut cum = [0i128; 2];
        let mut m = Model { own: 0, gift: 0, granted_spent: 0, granted_cap: 0 };
        let pending = |f: &Fixture| f.client().account(&reader).map(|a| a.withdraw_unlock != 0).unwrap_or(false);

        for o in ops {
            match o {
                Op::Grant(a, c) => {
                    let fresh = f.client().account(&reader).map(|x| x.balance == 0 && x.next_key_id == 0 && x.withdraw_unlock == 0).unwrap_or(true);
                    let until = f.now() + 2 * DAY;
                    let r = try_grant(&f, &funder, &reader, a, &gk, until, c);
                    if fresh && c <= a && m.own + m.gift + a <= MAX_BALANCE {
                        gift_key = Some(r.expect("grant").expect("id"));
                        gift_key_until = until;
                        m.gift += a;
                        m.granted_cap = c;
                    } else {
                        prop_assert!(r.is_err());
                    }
                }
                Op::Gift(a, raise) => {
                    // A raise of the first granted key, or a new granted key.
                    let key = if raise {
                        GiftKey::Raise(gift_key.unwrap_or(0))
                    } else {
                        GiftKey::New(public_key(&f.e, &gk2), f.now() + 2 * DAY)
                    };
                    let live = gift_key.is_some() && !gift_key_revoked && f.now() <= gift_key_until;
                    let r = try_gift_key(&f, &funder, &reader, a, key);
                    let keyed = gift_key.is_some() && (!raise || live);
                    if !pending(&f) && keyed && m.own + m.gift + a <= MAX_BALANCE {
                        prop_assert!(r.is_ok());
                        m.gift += a;
                        if raise {
                            m.granted_cap += a;
                        }
                    } else {
                        // G-7: a gift never lands without a granted key.
                        prop_assert!(r.is_err());
                    }
                }
                Op::RevokeGiftKey => {
                    if let Some(id) = gift_key.filter(|id| f.client().session_key(&reader, id).is_some()) {
                        revoke(&f, &reader, id);
                        gift_key_revoked = true;
                        gift_key_until = gift_key_until.min(f.now());
                    }
                }
                Op::Deposit(a) => {
                    if m.own + m.gift + a <= MAX_BALANCE {
                        f.deposit(&reader, a);
                        m.own += a;
                    }
                }
                Op::OwnKey => {
                    if own_key_id.is_none() {
                        own_key_id = Some(f.open_session(&reader, 0, &ok, f.now() + 20 * DAY, 100 * XLM));
                    }
                }
                Op::Tip(granted, a) => {
                    let (key, key_id, slot) = if granted {
                        match gift_key { Some(id) => (&gk, id, 0), None => continue }
                    } else {
                        match own_key_id { Some(id) => (&ok, id, 1), None => continue }
                    };
                    cum[slot] += a;
                    let s = tip(&f, &reader, &writer, key_id, key, cum[slot]);
                    let g = s.gross;
                    // G-1 and G-2: each key spends its own pot only.
                    if granted {
                        prop_assert!(g <= m.gift, "a granted key spent more than the gift");
                        m.gift -= g;
                        m.granted_spent += g;
                    } else {
                        prop_assert!(g <= m.own, "an own key spent the gift");
                        m.own -= g;
                    }
                }
                Op::WithdrawStart => {
                    f.auth(&reader, "withdraw_start", (reader.clone(),).into_val(&f.e));
                    let _ = f.client().try_withdraw_start(&reader);
                }
                Op::Withdraw => {
                    f.auth(&reader, "withdraw", (reader.clone(),).into_val(&f.e));
                    if let Ok(Ok(paid)) = f.client().try_withdraw(&reader) {
                        // G-1: a withdrawal pays exactly the reader's own money.
                        prop_assert_eq!(paid, m.own);
                        m.own = 0;
                    }
                }
                Op::Advance(n) => f.advance(n),
            }
            let bal = f.client().account(&reader).map(|a| a.balance).unwrap_or(0);
            let gift = f.client().gift(&reader);
            // G-6 and the model.
            prop_assert!(gift <= bal);
            prop_assert_eq!(gift, m.gift);
            prop_assert_eq!(bal - gift, m.own);
            prop_assert!(m.own >= 0);
            // G-2: a granted key never spends beyond its cap.
            prop_assert!(m.granted_spent <= m.granted_cap);
            // Tokens held = balances + claimable.
            prop_assert_eq!(f.balance(&f.tab), bal + f.client().claimable(&writer) + f.client().claimable(&f.treasury));
        }
    }
}
