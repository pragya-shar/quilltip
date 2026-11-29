//! Grant limits: `set_grant_limits` (admin only) and their checks in
//! `grant_session` and `grant_gift`. Invariants:
//!
//! - L-1 With no limits set, every grant is refused (`GrantLimitsUnset`).
//! - L-2 Only the admin sets the limits; a grantor cannot. Each is positive.
//! - L-3 The grants of one grant day (`timestamp / 86_400`) never give more
//!   than `daily_cap` in all, whatever the order of the calls.
//! - L-4 The grants to one reader never give more than `reader_cap` in all.
//! - L-5 No granted key gets a `spend_limit` above `key_cap`.
//! - L-6 A refused grant writes nothing: no transfer, no count.
//! - L-7 The limits are read only by the grant entry points: lowering them
//!   never stops a granted tip from settling, a withdrawal or a revocation.
use super::grant::{
    event_fields, i128_of, new_key, revoke, tip, try_gift, try_gift_key, try_grant, GIFT,
};
use super::*;
use crate::contract::ROLE_GRANTOR;
use crate::{assert_tab_err, GrantDay, GrantLimits, TabError, GRANT_DAY_SECONDS};
use proptest::prelude::*;
use quilltip_shared::DAY;

/// A grantor, with no grant limits set.
fn grantor_only(f: &Fixture) -> Address {
    let funder = Address::generate(&f.e);
    f.mint(&funder, MAX_BALANCE * 4);
    f.auth(
        &f.admin,
        "grant_role",
        (funder.clone(), ROLE_GRANTOR, f.admin.clone()).into_val(&f.e),
    );
    f.client().grant_role(&funder, &ROLE_GRANTOR, &f.admin);
    funder
}

fn until(f: &Fixture) -> u32 {
    f.now() + DAY
}

/// A first grant of `amount` to a new reader, with a key capped at `cap`.
fn first(
    f: &Fixture,
    funder: &Address,
    amount: i128,
    cap: i128,
) -> (Address, super::grant::TryGrant) {
    let reader = Address::generate(&f.e);
    let key = signing_key(&std::format!("limits-{}", f.client().grant_day().given));
    let r = try_grant(f, funder, &reader, amount, &key, until(f), cap);
    (reader, r)
}

fn set_time(f: &Fixture, seconds: u64) {
    f.e.ledger().set_timestamp(seconds);
}

#[test]
fn l1_no_limits_refuse_every_grant() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    assert_eq!(f.client().grant_limits(), None);
    let (reader, r) = first(&f, &funder, GIFT, GIFT);
    assert_tab_err!(r, TabError::GrantLimitsUnset);
    let k = signing_key("limits-new");
    assert_tab_err!(
        try_gift_key(&f, &funder, &reader, 0, new_key(&f, &k, DAY)),
        TabError::GrantLimitsUnset
    );
    assert_tab_err!(
        try_gift(&f, &funder, &reader, GIFT),
        TabError::GrantLimitsUnset
    );
    // Nothing moved.
    assert_eq!(f.balance(&f.tab), 0);
    assert_eq!(f.client().granted_total(&reader), 0);
}

#[test]
fn l2_only_the_admin_sets_the_limits_and_each_is_positive() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    f.auth(
        &funder,
        "set_grant_limits",
        (GIFT, GIFT, GIFT).into_val(&f.e),
    );
    assert!(f
        .client()
        .try_set_grant_limits(&GIFT, &GIFT, &GIFT)
        .is_err());
    assert_eq!(f.client().grant_limits(), None);
    for (d, r, k) in [
        (0, 1, 1),
        (1, 0, 1),
        (1, 1, 0),
        (-1, 1, 1),
        (1, -1, 1),
        (1, 1, -1),
    ] {
        f.auth(&f.admin, "set_grant_limits", (d, r, k).into_val(&f.e));
        assert_tab_err!(
            f.client().try_set_grant_limits(&d, &r, &k),
            TabError::InvalidGrantLimits
        );
    }
    f.set_grant_limits(3 * GIFT, 2 * GIFT, GIFT);
    let fields = event_fields(&f, "grant_limits_set");
    assert_eq!(i128_of(&fields["daily_cap"]), 3 * GIFT);
    assert_eq!(i128_of(&fields["reader_cap"]), 2 * GIFT);
    assert_eq!(i128_of(&fields["key_cap"]), GIFT);
    assert_eq!(
        f.client().grant_limits(),
        Some(GrantLimits {
            daily_cap: 3 * GIFT,
            reader_cap: 2 * GIFT,
            key_cap: GIFT,
        })
    );
}

#[test]
fn l3_the_daily_cap_holds_at_its_edge_and_resets_on_the_next_grant_day() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    f.set_grant_limits(2 * GIFT, 10 * GIFT, 10 * GIFT);
    set_time(&f, 5 * GRANT_DAY_SECONDS);
    let (_, a) = first(&f, &funder, GIFT, GIFT);
    assert!(a.is_ok());
    let (_, b) = first(&f, &funder, GIFT, GIFT);
    assert!(b.is_ok());
    assert_eq!(
        f.client().grant_day(),
        GrantDay {
            day: 5,
            given: 2 * GIFT
        }
    );
    // One unit over the cap, on the last second of the day.
    set_time(&f, 6 * GRANT_DAY_SECONDS - 1);
    let (_, c) = first(&f, &funder, MIN_DEPOSIT, MIN_DEPOSIT);
    assert_tab_err!(c, TabError::GrantDailyCapReached);
    // The next grant day starts at 0.
    set_time(&f, 6 * GRANT_DAY_SECONDS);
    assert_eq!(f.client().grant_day(), GrantDay { day: 6, given: 0 });
    let (_, d) = first(&f, &funder, 2 * GIFT, GIFT);
    assert!(d.is_ok());
    assert_eq!(f.client().grant_day().given, 2 * GIFT);
}

#[test]
fn l4_the_reader_cap_holds_at_its_edge_across_days() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    f.set_grant_limits(10 * GIFT, 2 * GIFT, 10 * GIFT);
    let (reader, r) = first(&f, &funder, GIFT, GIFT);
    assert!(r.is_ok());
    set_time(&f, GRANT_DAY_SECONDS);
    assert!(try_gift(&f, &funder, &reader, GIFT).is_ok());
    assert_eq!(f.client().granted_total(&reader), 2 * GIFT);
    set_time(&f, 2 * GRANT_DAY_SECONDS);
    assert_tab_err!(
        try_gift(&f, &funder, &reader, MIN_DEPOSIT),
        TabError::GrantReaderCapReached
    );
    // Another reader has its own total.
    let (_, other) = first(&f, &funder, 2 * GIFT, GIFT);
    assert!(other.is_ok());
}

#[test]
fn l5_no_granted_key_gets_a_spend_limit_above_the_key_cap() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    f.set_grant_limits(100 * GIFT, 100 * GIFT, GIFT);
    // `grant_session`: a cap one unit above `key_cap` is refused; at it, taken.
    let (_, over) = first(&f, &funder, 2 * GIFT, GIFT + 1);
    assert_tab_err!(over, TabError::GrantKeyCapExceeded);
    let (reader, at) = first(&f, &funder, GIFT, GIFT);
    assert!(at.is_ok());
    // A raise past `key_cap` is refused.
    assert_tab_err!(
        try_gift(&f, &funder, &reader, 1),
        TabError::GrantKeyCapExceeded
    );
    // A new key is capped at the whole gift: refused once the gift is above
    // `key_cap`, taken at it.
    let k = signing_key("limits-new-key");
    assert!(try_gift_key(&f, &funder, &reader, 0, new_key(&f, &k, DAY)).is_ok());
    let k2 = signing_key("limits-new-key-2");
    let r = try_gift_key(&f, &funder, &reader, GIFT, new_key(&f, &k2, DAY));
    assert_tab_err!(r, TabError::GrantKeyCapExceeded);
}

#[test]
fn l6_a_refused_grant_writes_nothing() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    // Only the day's budget is in reach.
    f.set_grant_limits(GIFT, 10 * GIFT, 10 * GIFT);
    let (reader, a) = first(&f, &funder, GIFT, GIFT);
    assert!(a.is_ok());
    let held = f.balance(&f.tab);
    let funds = f.balance(&funder);
    let day = f.client().grant_day();
    let (other, b) = first(&f, &funder, MIN_DEPOSIT, MIN_DEPOSIT);
    assert_tab_err!(b, TabError::GrantDailyCapReached);
    assert_tab_err!(
        try_gift(&f, &funder, &reader, MIN_DEPOSIT),
        TabError::GrantDailyCapReached
    );
    assert_eq!(f.balance(&f.tab), held);
    assert_eq!(f.balance(&funder), funds);
    assert_eq!(f.client().grant_day(), day);
    assert_eq!(f.client().granted_total(&other), 0);
    assert_eq!(f.client().granted_total(&reader), GIFT);
    assert_eq!(f.client().account(&other), None);
    // A new key with no money counts nothing.
    let k = signing_key("limits-free-key");
    assert!(try_gift_key(&f, &funder, &reader, 0, new_key(&f, &k, DAY)).is_ok());
    assert_eq!(f.client().grant_day(), day);
    assert_eq!(f.client().granted_total(&reader), GIFT);
}

#[test]
fn l7_lowering_the_limits_never_stops_settling_withdrawing_or_revoking() {
    let f = Fixture::new();
    let funder = grantor_only(&f);
    f.set_grant_limits(10 * GIFT, 10 * GIFT, 10 * GIFT);
    let reader = Address::generate(&f.e);
    let key = signing_key("limits-l7");
    let id = try_grant(&f, &funder, &reader, GIFT, &key, until(&f), GIFT)
        .expect("grant")
        .expect("id");
    f.mint(&reader, MAX_BALANCE);
    f.deposit(&reader, 3 * XLM);
    // The admin lowers every limit to its least value.
    f.set_grant_limits(1, 1, 1);
    let writer = Address::generate(&f.e);
    let s = tip(&f, &reader, &writer, id, &key, GIFT);
    assert_eq!((s.settled, s.gross), (1, GIFT));
    revoke(&f, &reader, id);
    f.withdraw_start(&reader);
    f.advance(crate::WITHDRAW_DELAY);
    assert_eq!(f.withdraw(&reader), 3 * XLM);
}

#[derive(Clone, Debug)]
enum Op {
    /// A first grant to a new reader.
    First(i128),
    /// A gift to reader `n` (raising its first key).
    Gift(usize, i128),
    /// Seconds forward.
    Wait(u64),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        (MIN_DEPOSIT..=3 * XLM).prop_map(Op::First),
        (0usize..4, MIN_DEPOSIT..=3 * XLM).prop_map(|(r, a)| Op::Gift(r, a)),
        (0u64..=GRANT_DAY_SECONDS / 2).prop_map(Op::Wait),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    /// L-3, L-4, L-6: whatever the order, the day's grants never pass
    /// `daily_cap`, a reader's never pass `reader_cap`, and the contract's
    /// counts equal the sum of the grants that landed.
    #[test]
    fn l3_l4_no_call_order_passes_the_caps(ops in prop::collection::vec(op(), 1..24)) {
        let f = Fixture::quiet();
        let funder = grantor_only(&f);
        let daily = 5 * XLM;
        let per_reader = 4 * XLM;
        f.set_grant_limits(daily, per_reader, 100 * XLM);
        let mut readers: std::vec::Vec<Address> = std::vec::Vec::new();
        let mut totals: std::vec::Vec<i128> = std::vec::Vec::new();
        let mut by_day: std::collections::BTreeMap<u64, i128> = Default::default();
        let mut now: u64 = 0;
        for (i, o) in ops.into_iter().enumerate() {
            let day = now / GRANT_DAY_SECONDS;
            match o {
                Op::First(amount) => {
                    let reader = Address::generate(&f.e);
                    let key = signing_key(&std::format!("prop-limits-{i}"));
                    let r = try_grant(&f, &funder, &reader, amount, &key, until(&f), amount);
                    if matches!(r, Ok(Ok(_))) {
                        *by_day.entry(day).or_default() += amount;
                        readers.push(reader);
                        totals.push(amount);
                    }
                }
                Op::Gift(n, amount) => {
                    if let Some(reader) = readers.get(n % readers.len().max(1)).cloned() {
                        let idx = n % readers.len();
                        if matches!(try_gift(&f, &funder, &reader, amount), Ok(Ok(_))) {
                            *by_day.entry(day).or_default() += amount;
                            totals[idx] += amount;
                        }
                    }
                }
                Op::Wait(s) => {
                    now += s;
                    set_time(&f, now);
                }
            }
            for given in by_day.values() {
                prop_assert!(*given <= daily);
            }
            for (idx, reader) in readers.iter().enumerate() {
                prop_assert!(totals[idx] <= per_reader);
                prop_assert_eq!(f.client().granted_total(reader), totals[idx]);
            }
            let today = now / GRANT_DAY_SECONDS;
            prop_assert_eq!(
                f.client().grant_day().given,
                by_day.get(&today).copied().unwrap_or(0)
            );
        }
    }
}
