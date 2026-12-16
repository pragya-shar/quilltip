//! Old state under the new code (grants). `testdata/tab_v3_2773ff1e.wasm` is
//! the Tab code deployed on testnet before grants existed (WASM hash
//! `2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f`, read
//! from the network). The test writes state with that code, upgrades in place
//! to this crate's code through `upgrade` (no constructor, no `migrate`), and
//! checks that readers with no `Gift` entry read as zero gift and keep every
//! unit of their own money.
use super::*;
use crate::contract::ROLE_GRANTOR;
use crate::{assert_tab_err, TabError};
use quilltip_shared::DAY;

const V3_WASM: &[u8] = include_bytes!("../../testdata/tab_v3_2773ff1e.wasm");

#[test]
fn v3_state_reads_as_no_gift_after_an_in_place_upgrade() {
    let f = Fixture::with_code(
        Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        }),
        Some(V3_WASM),
    );
    // State written by the v3 code.
    let writer = Address::generate(&f.e);
    let (spender, key, key_id) = f.reader(10 * XLM, 5 * XLM);
    f.settle(&vec1(
        &f.e,
        f.voucher(&spender, &writer, key_id, &key, 2 * XLM),
    ));
    let (leaving, _, _) = f.reader(4 * XLM, XLM);
    f.withdraw_start(&leaving);
    let keyed = Address::generate(&f.e);
    let kk = signing_key("v3-keyed");
    let kid = f.open_session(&keyed, 0, &kk, f.now() + 7 * DAY, XLM);
    let cfg_before = f.client().config();

    // In-place upgrade to this crate's code.
    let hash = f.e.upload(QuillTipTab);
    f.auth(
        &f.upgrader,
        "upgrade",
        (hash.clone(), f.upgrader.clone()).into_val(&f.e),
    );
    f.client().upgrade(&hash, &f.upgrader);
    assert_eq!(f.client().config(), cfg_before);

    // No `Gift` entry reads as zero, and no old key is a granted key.
    for r in [&spender, &leaving, &keyed] {
        assert_eq!(f.client().gift(r), 0);
    }
    assert!(!f.client().is_granted_key(&spender, &key_id));
    assert!(!f.client().is_granted_key(&keyed, &kid));
    // The old key keeps spending the reader's own money as before.
    let s = f.settle(&vec1(
        &f.e,
        f.voucher(&spender, &writer, key_id, &key, 3 * XLM),
    ));
    assert_eq!(s.gross, XLM);
    assert_eq!(f.client().account(&spender).unwrap().balance, 7 * XLM);
    // A withdrawal started under v3 pays the whole balance.
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&leaving), 4 * XLM);
    // A new withdrawal pays every unit of own money.
    f.withdraw_start(&spender);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&spender), 7 * XLM);

    // Grants on the upgraded contract.
    let funder = Address::generate(&f.e);
    f.mint(&funder, MAX_BALANCE);
    f.auth(
        &f.admin,
        "grant_role",
        (funder.clone(), ROLE_GRANTOR, f.admin.clone()).into_val(&f.e),
    );
    f.client().grant_role(&funder, &ROLE_GRANTOR, &f.admin);
    // The old state has no grant limits: every grant is refused until the
    // admin sets them.
    assert_eq!(f.client().grant_limits(), None);
    let probe_reader = Address::generate(&f.e);
    let probe_pk = public_key(&f.e, &signing_key("v3-probe"));
    let probe_until = f.now() + 7 * DAY;
    let args = (
        funder.clone(),
        probe_reader.clone(),
        5 * XLM,
        probe_pk.clone(),
        probe_until,
        5 * XLM,
    );
    f.auth_with_transfer(&funder, "grant_session", args.into_val(&f.e), 5 * XLM);
    assert_tab_err!(
        f.client().try_grant_session(
            &funder,
            &probe_reader,
            &(5 * XLM),
            &probe_pk,
            &probe_until,
            &(5 * XLM)
        ),
        TabError::GrantLimitsUnset
    );
    f.open_grant_limits();
    // Not onto a reader with a v3 key.
    let pk = public_key(&f.e, &signing_key("v3-new"));
    let until = f.now() + 7 * DAY;
    let args = (
        funder.clone(),
        keyed.clone(),
        5 * XLM,
        pk.clone(),
        until,
        5 * XLM,
    );
    f.auth_with_transfer(&funder, "grant_session", args.into_val(&f.e), 5 * XLM);
    assert_tab_err!(
        f.client()
            .try_grant_session(&funder, &keyed, &(5 * XLM), &pk, &until, &(5 * XLM)),
        TabError::GrantAccountInUse
    );
    // Onto a new reader.
    let fresh = Address::generate(&f.e);
    let args = (
        funder.clone(),
        fresh.clone(),
        5 * XLM,
        pk.clone(),
        until,
        5 * XLM,
    );
    f.auth_with_transfer(&funder, "grant_session", args.into_val(&f.e), 5 * XLM);
    let gid = f
        .client()
        .grant_session(&funder, &fresh, &(5 * XLM), &pk, &until, &(5 * XLM));
    assert!(f.client().is_granted_key(&fresh, &gid));
    assert_eq!(f.client().gift(&fresh), 5 * XLM);
}

fn upgrade_to(f: &Fixture, hash: &BytesN<32>) {
    f.auth(
        &f.upgrader,
        "upgrade",
        (hash.clone(), f.upgrader.clone()).into_val(&f.e),
    );
    f.client().upgrade(hash, &f.upgrader);
}

/// Back to the code without grants, then forward again. The old code spends
/// and pays out the balance without lowering the stored gift; the new code
/// then holds the gift to the balance, so it never pays out or holds back
/// money that is not there, and tokens held still equal what is owed.
#[test]
fn a_gift_left_stale_by_a_rollback_never_exceeds_the_balance_after_upgrading_again() {
    let f = Fixture::with_code(
        Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        }),
        Some(V3_WASM),
    );
    let new_hash = f.e.upload(QuillTipTab);
    let old_hash =
        f.e.deployer()
            .upload_contract_wasm(soroban_sdk::Bytes::from_slice(&f.e, V3_WASM));
    upgrade_to(&f, &new_hash);
    let funder = Address::generate(&f.e);
    f.mint(&funder, MAX_BALANCE);
    f.auth(
        &f.admin,
        "grant_role",
        (funder.clone(), ROLE_GRANTOR, f.admin.clone()).into_val(&f.e),
    );
    f.client().grant_role(&funder, &ROLE_GRANTOR, &f.admin);
    f.open_grant_limits();
    let writer = Address::generate(&f.e);
    let gift = 5 * XLM;
    let grant = |reader: &Address, key: &ed25519_dalek::SigningKey| -> u32 {
        let pk = public_key(&f.e, key);
        let until = f.now() + 7 * DAY;
        let args = (
            funder.clone(),
            reader.clone(),
            gift,
            pk.clone(),
            until,
            gift,
        );
        f.auth_with_transfer(&funder, "grant_session", args.into_val(&f.e), gift);
        f.client()
            .grant_session(&funder, reader, &gift, &pk, &until, &gift)
    };
    // r1 tips 3 of its gift under the old code, then starts a withdrawal.
    let r1 = Address::generate(&f.e);
    let k1 = signing_key("stale-1");
    let id1 = grant(&r1, &k1);
    // r3 holds a gift only, and withdraws it under the old code.
    let r3 = Address::generate(&f.e);
    f.mint(&r3, MAX_BALANCE);
    grant(&r3, &signing_key("stale-3"));

    upgrade_to(&f, &old_hash);
    let s = f.settle(&vec1(&f.e, f.voucher(&r1, &writer, id1, &k1, 3 * XLM)));
    assert_eq!(s.gross, 3 * XLM);
    f.withdraw_start(&r1);
    f.withdraw_start(&r3);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&r3), gift);

    upgrade_to(&f, &new_hash);
    // The gift view never reads above the balance (r1: stored 5, balance 2).
    assert_eq!(f.client().gift(&r1), 2 * XLM);
    // r3 holds no balance: a new key for its stored gift has nothing to key.
    let pk = public_key(&f.e, &signing_key("stale-3-new"));
    let key = crate::GiftKey::New(pk, f.now() + DAY);
    f.auth(
        &funder,
        "grant_gift",
        (funder.clone(), r3.clone(), 0i128, key.clone()).into_val(&f.e),
    );
    assert_tab_err!(
        f.client().try_grant_gift(&funder, &r3, &0, &key),
        TabError::GrantNothingToKey
    );
    // r1: the 2 left were gift; the withdrawal pays nothing and keeps them.
    assert_eq!(f.withdraw(&r1), 0);
    assert_eq!(f.client().account(&r1).unwrap().balance, 2 * XLM);
    assert_eq!(f.client().gift(&r1), 2 * XLM);
    // r3: own money added after the stale gift is fully withdrawable.
    f.deposit(&r3, 10 * XLM);
    assert_eq!(f.client().gift(&r3), 0);
    f.withdraw_start(&r3);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&r3), 10 * XLM);
    // r4: granted 5, deposited 10, the older code paid out all 15, so the
    // stored gift is 5 on a balance of 0. Its live granted key then settles
    // nothing, and no writer is credited money that is not there.
    let r4 = Address::generate(&f.e);
    f.mint(&r4, MAX_BALANCE);
    let k4 = signing_key("stale-4");
    let id4 = grant(&r4, &k4);
    f.deposit(&r4, 10 * XLM);
    upgrade_to(&f, &old_hash);
    f.withdraw_start(&r4);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&r4), 15 * XLM);
    upgrade_to(&f, &new_hash);
    let writer4 = Address::generate(&f.e);
    let s = f.settle(&vec1(&f.e, f.voucher(&r4, &writer4, id4, &k4, gift)));
    assert_eq!((s.settled, s.gross), (0, 0));
    assert_eq!(f.client().claimable(&writer4), 0);
    assert_eq!(f.client().account(&r4).unwrap().balance, 0);
    assert_eq!(f.client().gift(&r4), 0);
    assert_eq!(
        f.balance(&f.tab),
        f.ledger_sum(
            &[r1.clone(), r3.clone(), r4.clone()],
            &[writer.clone(), writer4.clone(), f.treasury.clone()]
        )
    );
}
