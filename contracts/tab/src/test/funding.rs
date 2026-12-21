use super::*;
use crate::{storage::TabKey, TabError::*};
use soroban_sdk::{testutils::storage::Temporary as _, xdr::ScVal};

#[derive(Clone)]
struct Add {
    session: bool,
    unlock: u32,
    deadline: u32,
    reference: BytesN<32>,
    amount: i128,
    pk: BytesN<32>,
}

impl Add {
    fn new(f: &Fixture, session: bool, tag: u8) -> Self {
        let deadline = f.now() + 120;
        let mut bytes = [tag; 32];
        bytes[..4].copy_from_slice(&deadline.to_be_bytes());
        Self {
            session,
            unlock: 0,
            deadline,
            reference: BytesN::from_array(&f.e, &bytes),
            amount: XLM,
            pk: root(&f.e, 1),
        }
    }

    fn authorize(&self, f: &Fixture, r: &Address) {
        self.authorize_terms(f, r, f.now() + 500, XLM, Some(self.amount));
    }

    fn authorize_terms(
        &self,
        f: &Fixture,
        r: &Address,
        until: u32,
        limit: i128,
        transfer: Option<i128>,
    ) {
        let (name, args) = if self.session {
            (
                "open_session_checked",
                (
                    r,
                    self.amount,
                    &self.pk,
                    until,
                    limit,
                    self.unlock,
                    &self.reference,
                    self.deadline,
                )
                    .into_val(&f.e),
            )
        } else {
            (
                "deposit_checked",
                (r, self.amount, self.unlock, &self.reference, self.deadline).into_val(&f.e),
            )
        };
        if let Some(amount) = transfer {
            f.auth_with_transfer(r, name, args, amount);
        } else {
            f.auth(r, name, args);
        }
    }

    fn invoke(&self, f: &Fixture, r: &Address) -> Result<Option<u32>, Option<crate::TabError>> {
        let result = if self.session {
            f.client()
                .try_open_session_checked(
                    r,
                    &self.amount,
                    &self.pk,
                    &(f.now() + 500),
                    &XLM,
                    &self.unlock,
                    &self.reference,
                    &self.deadline,
                )
                .map(|id| Some(id.unwrap()))
        } else {
            f.client()
                .try_deposit_checked(
                    r,
                    &self.amount,
                    &self.unlock,
                    &self.reference,
                    &self.deadline,
                )
                .map(|v| {
                    v.unwrap();
                    None
                })
        };
        result.map_err(|e| e.ok().and_then(|err| tab_error(&err)))
    }

    fn refuse(&self, f: &Fixture, r: &Address, expected: Option<crate::TabError>) {
        let state = || {
            let acct = f.client().account(r);
            let id = acct.as_ref().map_or(0, |a| a.next_key_id);
            (
                f.balance(r),
                f.balance(&f.tab),
                f.client().gift(r),
                acct,
                f.client().session_key(r, &id),
                f.e.as_contract(&f.tab, || {
                    f.e.storage()
                        .temporary()
                        .has(&TabKey::Funding(r.clone(), self.reference.clone()))
                }),
            )
        };
        let before = state();
        self.authorize(f, r);
        let error = self.invoke(f, r).unwrap_err();
        if expected.is_some() {
            assert_eq!(error, expected);
        }
        assert!(f.tab_events().is_empty());
        assert_eq!(state(), before);
    }
}

#[test]
fn checked_add_matches_only_the_reviewed_wait() {
    for session in [false, true] {
        let f = Fixture::quiet();
        let r = Address::generate(&f.e);
        let funder = grant::grantor(&f);
        grant::grant(&f, &funder, &r, XLM, &key_for(&r), XLM);
        f.mint(&r, 6 * XLM);
        f.deposit(&r, XLM);
        let mut add = Add::new(&f, session, 1);
        f.withdraw_start(&r);
        add.refuse(&f, &r, Some(WithdrawalChanged));
        add.unlock = f.client().account(&r).unwrap().withdraw_unlock;
        f.deposit(&r, XLM);
        add.refuse(&f, &r, Some(WithdrawalChanged));
        f.advance(1);
        f.withdraw_start(&r);
        add.refuse(&f, &r, Some(WithdrawalChanged));
        add.unlock = f.client().account(&r).unwrap().withdraw_unlock;
        add.authorize(&f, &r);
        assert_eq!(add.invoke(&f, &r), Ok(session.then_some(1)));
        let data = grant::event_fields(&f, "funding_applied");
        assert_eq!(data.len(), if session { 4 } else { 3 });
        assert_eq!(data["expected_unlock"], ScVal::U32(add.unlock));
        assert_eq!(data["last_valid"], ScVal::U32(add.deadline));
        assert_eq!(grant::i128_of(&data["amount"]), XLM);
        assert_eq!(
            data.get("key_id"),
            session.then_some(ScVal::U32(1)).as_ref()
        );
        assert_eq!(f.tab_events().len(), if session { 4 } else { 3 });
        let acct = f.client().account(&r).unwrap();
        assert_eq!(
            (acct.balance, acct.withdraw_unlock, f.client().gift(&r)),
            (4 * XLM, 0, XLM)
        );
        assert_eq!(f.balance(&r), 3 * XLM);
        assert_eq!(f.balance(&f.tab), 4 * XLM);
    }
}

#[test]
fn shared_reference_lasts_through_deadline_and_cannot_be_extended() {
    for session in [false, true] {
        let f = Fixture::quiet();
        f.e.ledger().set_min_temp_entry_ttl(2);
        let (r, _, _) = f.reader(XLM, XLM);
        let mut add = Add::new(&f, session, 1);
        let last = Add::new(&f, session, 2);
        add.authorize(&f, &r);
        add.invoke(&f, &r).unwrap();
        let key = TabKey::Funding(r.clone(), add.reference.clone());
        f.e.as_contract(&f.tab, || {
            assert!(f.e.storage().temporary().get_ttl(&key) >= 120)
        });
        add.refuse(&f, &r, Some(FundingAlreadyApplied));
        add.session = !session;
        f.advance(120);
        add.refuse(&f, &r, Some(FundingAlreadyApplied));
        last.authorize(&f, &r);
        last.invoke(&f, &r).unwrap();
        let other = Address::generate(&f.e);
        f.mint(&other, XLM);
        add.authorize(&f, &other);
        add.invoke(&f, &other).unwrap();
        f.advance(1);
        f.e.as_contract(&f.tab, || assert!(!f.e.storage().temporary().has(&key)));
        add.refuse(&f, &r, Some(InvalidFundingDeadline));
        add.deadline += 1;
        add.refuse(&f, &r, Some(InvalidFundingReference));
    }
}

#[test]
fn malformed_paused_and_failed_adds_leave_no_effects() {
    for session in [false, true] {
        let f = Fixture::quiet();
        let r = Address::generate(&f.e);
        let add = Add::new(&f, session, 1);
        Add::new(&f, session, 0).refuse(&f, &r, Some(InvalidFundingReference));
        Add {
            deadline: add.deadline + 1,
            ..add.clone()
        }
        .refuse(&f, &r, Some(InvalidFundingDeadline));
        for amount in [-1, 0] {
            Add {
                amount,
                ..add.clone()
            }
            .refuse(&f, &r, Some(InvalidAmount));
        }
        if session {
            Add {
                pk: root(&f.e, 0),
                ..add.clone()
            }
            .refuse(&f, &r, Some(InvalidKey));
        }
        add.refuse(&f, &r, None);
        f.mint(&r, 3 * XLM);
        f.pause();
        add.refuse(&f, &r, None);
        f.unpause();
        add.authorize(&f, &r);
        assert!(Add {
            amount: 2 * XLM,
            ..add.clone()
        }
        .invoke(&f, &r)
        .is_err());
        add.authorize(&f, &r);
        assert!(Add::new(&f, session, 2).invoke(&f, &r).is_err());
        add.authorize(&f, &r);
        add.invoke(&f, &r).unwrap();
        assert_eq!(f.balance(&r), 2 * XLM);
    }
}

#[test]
fn registration_failure_after_transfer_restores_wait_and_reference() {
    let f = Fixture::quiet();
    let (r, _, _) = f.reader(XLM, XLM);
    f.withdraw_start(&r);
    let mut account = f.client().account(&r).unwrap();
    account.next_key_id = u32::MAX;
    f.e.as_contract(&f.tab, || crate::storage::set_account(&f.e, &r, &account));
    let mut add = Add::new(&f, true, 1);
    add.unlock = account.withdraw_unlock;
    add.refuse(&f, &r, Some(Overflow));
    add.session = false;
    add.authorize(&f, &r);
    assert_eq!(add.invoke(&f, &r), Ok(None));
}

#[test]
fn reviewed_terms_and_exact_transfer_are_required() {
    for session in [false, true] {
        let f = Fixture::quiet();
        let (r, _, _) = f.reader(XLM, XLM);
        let add = Add::new(&f, session, 1);
        let before = f.client().account(&r);
        let mut different = add.clone();
        different.unlock = 1;
        different.authorize(&f, &r);
        assert!(add.invoke(&f, &r).is_err());
        if session {
            different = add.clone();
            different.pk = root(&f.e, 9);
            different.authorize(&f, &r);
            assert!(add.invoke(&f, &r).is_err());
        }
        for transfer in [None, Some(2 * XLM)] {
            add.authorize_terms(&f, &r, f.now() + 500, XLM, transfer);
            assert!(add.invoke(&f, &r).is_err());
        }
        if session {
            for (until, limit) in [(f.now() + 501, XLM), (f.now() + 500, 2 * XLM)] {
                add.authorize_terms(&f, &r, until, limit, Some(XLM));
                assert!(add.invoke(&f, &r).is_err());
            }
        }
        let stranger = Address::generate(&f.e);
        add.authorize(&f, &stranger);
        assert!(add.invoke(&f, &r).is_err());
        assert_eq!(f.client().account(&r), before);
        add.authorize(&f, &r);
        add.invoke(&f, &r).unwrap();
    }
}

#[test]
fn absent_account_has_no_wait_to_cancel() {
    for session in [false, true] {
        let f = Fixture::quiet();
        let r = Address::generate(&f.e);
        f.mint(&r, XLM);
        assert_eq!(f.client().account(&r), None);
        let mut add = Add::new(&f, session, 1);
        add.unlock = f.now() + crate::WITHDRAW_DELAY;
        add.refuse(&f, &r, Some(WithdrawalChanged));
        add.unlock = 0;
        add.authorize(&f, &r);
        assert_eq!(add.invoke(&f, &r), Ok(session.then_some(0)));
        assert_eq!(f.client().account(&r).unwrap().balance, XLM);
    }
}

#[test]
fn unlocked_but_uncollected_wait_still_requires_exact_consent() {
    for session in [false, true] {
        let f = Fixture::quiet();
        let r = Address::generate(&f.e);
        f.mint(&r, 2 * XLM);
        f.deposit(&r, XLM);
        f.withdraw_start(&r);
        let unlock = f.client().account(&r).unwrap().withdraw_unlock;
        f.advance(crate::WITHDRAW_DELAY + 1);
        assert!(f.now() > unlock);
        let mut add = Add::new(&f, session, 1);
        add.refuse(&f, &r, Some(WithdrawalChanged));
        add.unlock = unlock - 1;
        add.refuse(&f, &r, Some(WithdrawalChanged));
        add.unlock = unlock;
        add.authorize(&f, &r);
        assert_eq!(add.invoke(&f, &r), Ok(session.then_some(0)));
        let account = f.client().account(&r).unwrap();
        assert_eq!((account.withdraw_unlock, account.balance), (0, 2 * XLM));
    }
}
