//! `mint_eligible`: the `attester` role adds an attested Tab total to the
//! Core total and mints to the current Core author, without the author's
//! signature. Covers the threshold, the token and total checks and their
//! order, replay in both directions, the pause rule, the recipient, the role
//! rules, the upgrade from the code deployed on testnet, and the event, the
//! royalty and the entry lifetimes.

use quilltip_core::{QuillTipCore, QuillTipCoreClient};
use quilltip_shared::{DAY, TTL_EXTEND_TO, TTL_THRESHOLD};
use soroban_sdk::{
    testutils::{
        storage::{Instance, Persistent},
        Address as _, AuthorizedFunction, AuthorizedInvocation, EnvTestConfig, Events, Ledger,
    },
    token::StellarAssetClient,
    vec, Address, BytesN, Env, Error, Event, IntoVal, String, Symbol,
};
use stellar_access::access_control::AccessControlError;
use stellar_contract_utils::pausable::PausableError;
use stellar_tokens::non_fungible::{royalties::SetTokenRoyalty, sequential, Mint, NFTStorageKey};

use super::{
    article_id, assert_fails, auth_error, setup, setup_in, MockCoreError, Setup, BASE_URI,
    THRESHOLD,
};
use crate::{
    storage::{DataKey, NFTRoyaltiesStorageKey},
    ArticleNftMinted, NftError, QuillTipArticleNft, QuillTipArticleNftClient, ATTESTER_ROLE,
    ROYALTY_BPS,
};

/// Code of the article NFT deployed on testnet before `mint_eligible`
/// existed, read from the network. SHA-256
/// `8dd9df14445554b81ba0e4c6dcb58594dd811860a09f8d0b2ca90f347a1bbf0e`.
pub(super) const V3_WASM: &[u8] = include_bytes!("../../testdata/nft_v3_8dd9df14.wasm");

const XLM: i128 = 10_000_000;

fn attester_role(e: &Env) -> Symbol {
    Symbol::new(e, ATTESTER_ROLE)
}

impl Setup<'_> {
    /// The admin grants `attester` to a new address.
    fn grant_attester(&self) -> Address {
        let attester = Address::generate(&self.e);
        let role = attester_role(&self.e);
        self.allow(
            &self.admin,
            "grant_role",
            (attester.clone(), role.clone(), self.admin.clone()).into_val(&self.e),
        );
        self.nft.grant_role(&attester, &role, &self.admin);
        attester
    }

    fn allow_eligible(
        &self,
        attester: &Address,
        article: &BytesN<32>,
        token: &Address,
        tab_total: i128,
    ) {
        self.allow(
            attester,
            "mint_eligible",
            (attester.clone(), article.clone(), token.clone(), tab_total).into_val(&self.e),
        );
    }

    /// `mint_eligible` for `article` in the threshold token, signed by `attester`.
    fn eligible(&self, attester: &Address, article: &BytesN<32>, tab_total: i128) -> u32 {
        self.allow_eligible(attester, article, &self.xlm, tab_total);
        self.nft
            .mint_eligible(attester, article, &self.xlm, &tab_total)
    }

    /// The same call through `try_`, for an expected failure.
    fn try_eligible(
        &self,
        attester: &Address,
        article: &BytesN<32>,
        token: &Address,
        tab_total: i128,
    ) -> Result<Result<u32, soroban_sdk::ConversionError>, Result<Error, soroban_sdk::InvokeError>>
    {
        self.allow_eligible(attester, article, token, tab_total);
        self.nft
            .try_mint_eligible(attester, article, token, &tab_total)
    }

    fn next_token_id(&self) -> u32 {
        self.e
            .as_contract(&self.nft.address, || sequential::next_token_id(&self.e))
    }
}

// ------------------------------------------------------------ 1. threshold

#[test]
fn one_stroop_below_the_threshold_fails_and_exactly_at_it_mints() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, 30 * XLM);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, THRESHOLD - 30 * XLM - 1),
        NftError::BelowThreshold,
    );
    assert_eq!(s.nft.token_of_article(&s.article), None);
    assert_eq!(s.next_token_id(), 0);

    let token_id = s.eligible(&attester, &s.article, THRESHOLD - 30 * XLM);
    assert_eq!(token_id, 0);
    assert_eq!(s.nft.owner_of(&token_id), s.author);
    assert_eq!(s.nft.token_of_article(&s.article), Some(token_id));
    assert_eq!(s.nft.article_of_token(&token_id), s.article);
}

// ------------------------------------------------------ 2. sources of total

#[test]
fn core_only_tab_only_and_combined_each_mint() {
    let s = setup();
    let attester = s.grant_attester();

    // Core only.
    s.set_total(&s.article, THRESHOLD);
    assert_eq!(s.eligible(&attester, &s.article, 0), 0);

    // Tab only: Core holds nothing for the article.
    let tab_only = article_id(&s.e, 2);
    s.core.set_author(&tab_only, &s.author);
    assert_eq!(s.eligible(&attester, &tab_only, THRESHOLD), 1);

    // Combined: 30 XLM through Core and 20 XLM through the Tab.
    let combined = article_id(&s.e, 3);
    s.core.set_author(&combined, &s.author);
    s.set_total(&combined, 30 * XLM);
    assert_eq!(s.eligible(&attester, &combined, 20 * XLM), 2);

    assert_eq!(s.nft.balance(&s.author), 3);
}

#[test]
fn a_tab_total_in_another_token_does_not_count_through_core() {
    let s = setup();
    let attester = s.grant_attester();
    let other_token = Address::generate(&s.e);
    // A Core total in a token other than the threshold token is not read.
    s.core
        .set_total(&s.article, &other_token, &(THRESHOLD * 100));
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, THRESHOLD - 1),
        NftError::BelowThreshold,
    );
}

// ------------------------------------------------- 3. token, total, article

#[test]
fn a_wrong_token_fails_with_wrong_token() {
    let s = setup();
    let attester = s.grant_attester();
    let other_token = Address::generate(&s.e);
    s.set_total(&s.article, THRESHOLD);
    assert_fails(
        s.try_eligible(&attester, &s.article, &other_token, THRESHOLD),
        NftError::WrongToken,
    );
    assert_eq!(s.nft.token_of_article(&s.article), None);
}

#[test]
fn a_negative_tab_total_fails_with_invalid_tab_total() {
    let s = setup();
    let attester = s.grant_attester();
    // A negative value would lower a Core total that reaches the threshold.
    s.set_total(&s.article, THRESHOLD + 1);
    for tab_total in [-1, i128::MIN] {
        assert_fails(
            s.try_eligible(&attester, &s.article, &s.xlm, tab_total),
            NftError::InvalidTabTotal,
        );
    }
    assert_eq!(s.nft.token_of_article(&s.article), None);
}

#[test]
fn an_overflowing_sum_fails_with_invalid_tab_total() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, 1);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, i128::MAX),
        NftError::InvalidTabTotal,
    );
    // The largest sum that fits mints.
    assert_eq!(s.eligible(&attester, &s.article, i128::MAX - 1), 0);
}

#[test]
fn an_unregistered_article_fails_with_the_core_error() {
    let s = setup();
    let attester = s.grant_attester();
    let unknown = article_id(&s.e, 9);
    assert_fails(
        s.try_eligible(&attester, &unknown, &s.xlm, THRESHOLD),
        Error::from_contract_error(MockCoreError::NotRegistered as u32),
    );
}

#[test]
fn checks_run_in_the_specified_order() {
    let s = setup();
    let attester = s.grant_attester();
    let unknown = article_id(&s.e, 9);
    let other_token = Address::generate(&s.e);

    // The token is checked before the Tab total and before Core is read.
    assert_fails(
        s.try_eligible(&attester, &unknown, &other_token, -1),
        NftError::WrongToken,
    );
    // The Tab total is checked before Core is read.
    assert_fails(
        s.try_eligible(&attester, &unknown, &s.xlm, -1),
        NftError::InvalidTabTotal,
    );
    // AlreadyMinted comes before the overflow and the threshold.
    s.mint_default();
    s.set_total(&s.article, 1);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, i128::MAX),
        NftError::AlreadyMinted,
    );
    s.set_total(&s.article, 0);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, 0),
        NftError::AlreadyMinted,
    );
    // The pause comes before the token check.
    s.allow(&s.pauser, "pause", (s.pauser.clone(),).into_val(&s.e));
    s.nft.pause(&s.pauser);
    assert_fails(
        s.try_eligible(&attester, &unknown, &other_token, -1),
        PausableError::EnforcedPause,
    );
}

// ---------------------------------------------------------------- 4. replay

#[test]
fn a_second_mint_eligible_fails_with_already_minted() {
    let s = setup();
    let attester = s.grant_attester();
    let token_id = s.eligible(&attester, &s.article, THRESHOLD);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, THRESHOLD * 2),
        NftError::AlreadyMinted,
    );
    assert_eq!(s.nft.token_of_article(&s.article), Some(token_id));
    assert_eq!(s.nft.balance(&s.author), 1);
}

#[test]
fn mint_after_mint_eligible_fails_with_already_minted() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, THRESHOLD);
    s.eligible(&attester, &s.article, 0);
    s.allow(&s.author, "mint", (s.article.clone(),).into_val(&s.e));
    assert_fails(s.nft.try_mint(&s.article), NftError::AlreadyMinted);
    assert_eq!(s.nft.balance(&s.author), 1);
}

#[test]
fn mint_eligible_after_mint_fails_with_already_minted() {
    let s = setup();
    let attester = s.grant_attester();
    let token_id = s.mint_default();
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, THRESHOLD),
        NftError::AlreadyMinted,
    );
    assert_eq!(s.nft.token_of_article(&s.article), Some(token_id));
    assert_eq!(s.nft.balance(&s.author), 1);
}

// ------------------------------------------------------------ 5. concurrent

#[test]
fn two_attempts_in_one_ledger_mint_one_token() {
    let s = setup();
    let attester = s.grant_attester();
    let second = s.grant_attester();
    let ledger = s.e.ledger().sequence();
    assert_eq!(s.next_token_id(), 0);

    s.eligible(&attester, &s.article, THRESHOLD);
    assert_fails(
        s.try_eligible(&second, &s.article, &s.xlm, THRESHOLD),
        NftError::AlreadyMinted,
    );
    assert_eq!(s.e.ledger().sequence(), ledger);
    assert_eq!(s.next_token_id(), 1);
    assert_eq!(s.nft.balance(&s.author), 1);
    assert_fails(s.nft.try_article_of_token(&1), NftError::UnknownToken);
}

// ----------------------------------------------------------------- 6. pause

#[test]
fn while_paused_both_mints_fail_and_after_unpause_the_same_call_mints() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, THRESHOLD);
    s.allow(&s.pauser, "pause", (s.pauser.clone(),).into_val(&s.e));
    s.nft.pause(&s.pauser);

    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, 0),
        PausableError::EnforcedPause,
    );
    s.allow(&s.author, "mint", (s.article.clone(),).into_val(&s.e));
    assert_fails(s.nft.try_mint(&s.article), PausableError::EnforcedPause);
    assert_eq!(s.nft.token_of_article(&s.article), None);
    assert_eq!(s.next_token_id(), 0);
    assert_eq!(s.nft.balance(&s.author), 0);

    s.allow(&s.admin, "unpause", (s.admin.clone(),).into_val(&s.e));
    s.nft.unpause(&s.admin);
    assert_eq!(s.eligible(&attester, &s.article, 0), 0);
    assert_eq!(s.nft.owner_of(&0), s.author);
}

// ------------------------------------------------------------- 7. recipient

/// The NFT against the real Core: after `propose_author` and `accept_author`
/// the NFT goes to the new author, never to the attester or the old author.
#[test]
fn after_an_author_change_on_core_the_new_author_receives_the_nft() {
    let e = Env::default();
    e.mock_all_auths();
    let admin = Address::generate(&e);
    let pauser = Address::generate(&e);
    let upgrader = Address::generate(&e);
    let treasury = Address::generate(&e);
    let token = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let core_id = e.register(
        QuillTipCore,
        (
            &admin,
            &pauser,
            &upgrader,
            &treasury,
            &token,
            1_000_000_i128,
        ),
    );
    let nft_id = e.register(
        QuillTipArticleNft,
        (
            &admin,
            &pauser,
            &upgrader,
            &core_id,
            &token,
            THRESHOLD,
            String::from_str(&e, BASE_URI),
        ),
    );
    let core = QuillTipCoreClient::new(&e, &core_id);
    let nft = QuillTipArticleNftClient::new(&e, &nft_id);
    let old_author = Address::generate(&e);
    let new_author = Address::generate(&e);
    let tipper = Address::generate(&e);
    let attester = Address::generate(&e);
    nft.grant_role(&attester, &attester_role(&e), &admin);

    let article = core.register_article(
        &old_author,
        &article_id(&e, 7),
        &BytesN::from_array(&e, &[0xAB; 32]),
        &None,
        &vec![&e],
    );
    StellarAssetClient::new(&e, &token).mint(&tipper, &THRESHOLD);
    core.tip(
        &tipper,
        &article,
        &token,
        &(30 * XLM),
        &None,
        &BytesN::from_array(&e, &[1; 16]),
    );
    core.propose_author(&article, &new_author, &(e.ledger().sequence() + 100));
    core.accept_author(&article);
    assert_eq!(core.article_author(&article), new_author);

    // Only the attester signs this call.
    e.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &attester,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &nft_id,
            fn_name: "mint_eligible",
            args: (attester.clone(), article.clone(), token.clone(), 20 * XLM).into_val(&e),
            sub_invokes: &[],
        },
    }]);
    let token_id = nft.mint_eligible(&attester, &article, &token, &(20 * XLM));
    assert_eq!(
        e.auths(),
        std::vec![(
            attester.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    nft_id.clone(),
                    Symbol::new(&e, "mint_eligible"),
                    (attester.clone(), article.clone(), token.clone(), 20 * XLM).into_val(&e),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
    assert_eq!(nft.owner_of(&token_id), new_author);
    assert_eq!(nft.balance(&new_author), 1);
    assert_eq!(nft.balance(&old_author), 0);
    assert_eq!(nft.balance(&attester), 0);
    assert_eq!(nft.royalty_info(&token_id, &10_000).0, new_author);
}

#[test]
fn the_attester_never_receives_the_nft() {
    let s = setup();
    let attester = s.grant_attester();
    let token_id = s.eligible(&attester, &s.article, THRESHOLD);
    assert_eq!(s.nft.owner_of(&token_id), s.author);
    assert_eq!(s.nft.balance(&attester), 0);
    assert_eq!(s.nft.royalty_info(&token_id, &10_000).0, s.author);
}

#[test]
fn the_attester_alone_authorises_and_the_author_does_not_sign() {
    let s = setup();
    let attester = s.grant_attester();
    s.eligible(&attester, &s.article, THRESHOLD);
    assert_eq!(
        s.e.auths(),
        std::vec![(
            attester.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    s.nft.address.clone(),
                    Symbol::new(&s.e, "mint_eligible"),
                    (
                        attester.clone(),
                        s.article.clone(),
                        s.xlm.clone(),
                        THRESHOLD
                    )
                        .into_val(&s.e),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}

// ----------------------------------------------------------------- 8. roles

#[test]
fn a_caller_without_the_attester_role_fails() {
    let s = setup();
    s.set_total(&s.article, THRESHOLD);
    let stranger = Address::generate(&s.e);
    for who in [
        stranger,
        s.author.clone(),
        s.admin.clone(),
        s.pauser.clone(),
        s.upgrader.clone(),
    ] {
        assert_fails(
            s.try_eligible(&who, &s.article, &s.xlm, 0),
            AccessControlError::Unauthorized,
        );
    }
    assert_eq!(s.nft.token_of_article(&s.article), None);
}

#[test]
fn an_attester_without_its_signature_fails() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, THRESHOLD);
    s.no_auth();
    assert_fails(
        s.nft.try_mint_eligible(&attester, &s.article, &s.xlm, &0),
        auth_error(),
    );
    // Another address signs the attester's call.
    s.allow(
        &s.admin,
        "mint_eligible",
        (attester.clone(), s.article.clone(), s.xlm.clone(), 0_i128).into_val(&s.e),
    );
    assert_fails(
        s.nft.try_mint_eligible(&attester, &s.article, &s.xlm, &0),
        auth_error(),
    );
    // The attester signed different arguments.
    s.allow_eligible(&attester, &s.article, &s.xlm, 1);
    assert_fails(
        s.nft.try_mint_eligible(&attester, &s.article, &s.xlm, &0),
        auth_error(),
    );
    assert_eq!(s.nft.token_of_article(&s.article), None);
}

#[test]
fn only_the_admin_grants_and_revokes_attester() {
    let s = setup();
    let role = attester_role(&s.e);
    let attester = s.grant_attester();
    assert!(s.nft.has_role(&attester, &role).is_some());

    // Neither an attester nor another role holder can grant it.
    let next = Address::generate(&s.e);
    for who in [
        attester.clone(),
        s.pauser.clone(),
        s.upgrader.clone(),
        s.author.clone(),
    ] {
        s.allow(
            &who,
            "grant_role",
            (next.clone(), role.clone(), who.clone()).into_val(&s.e),
        );
        assert_fails(
            s.nft.try_grant_role(&next, &role, &who),
            AccessControlError::Unauthorized,
        );
        s.allow(
            &who,
            "revoke_role",
            (attester.clone(), role.clone(), who.clone()).into_val(&s.e),
        );
        if who != attester {
            assert_fails(
                s.nft.try_revoke_role(&attester, &role, &who),
                AccessControlError::Unauthorized,
            );
        }
    }
    assert!(s.nft.has_role(&next, &role).is_none());

    // The admin revokes it; the former attester is then refused.
    s.allow(
        &s.admin,
        "revoke_role",
        (attester.clone(), role.clone(), s.admin.clone()).into_val(&s.e),
    );
    s.nft.revoke_role(&attester, &role, &s.admin);
    assert!(s.nft.has_role(&attester, &role).is_none());
    s.set_total(&s.article, THRESHOLD);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, 0),
        AccessControlError::Unauthorized,
    );
    assert_eq!(s.nft.token_of_article(&s.article), None);
}

#[test]
fn the_administration_of_attester_cannot_be_delegated() {
    let s = setup();
    let role = attester_role(&s.e);
    let pauser_role = Symbol::new(&s.e, crate::PAUSER_ROLE);
    s.allow(
        &s.admin,
        "set_role_admin",
        (role.clone(), pauser_role.clone()).into_val(&s.e),
    );
    assert_fails(
        s.nft.try_set_role_admin(&role, &pauser_role),
        AccessControlError::Unauthorized,
    );
    assert_eq!(s.nft.get_role_admin(&role), None);

    // Other roles keep the OpenZeppelin rule: the admin sets their role admin.
    let other = Symbol::new(&s.e, "reviewer");
    s.allow(
        &s.admin,
        "set_role_admin",
        (other.clone(), pauser_role.clone()).into_val(&s.e),
    );
    s.nft.set_role_admin(&other, &pauser_role);
    assert_eq!(s.nft.get_role_admin(&other), Some(pauser_role));
}

#[test]
fn a_role_admin_of_attester_set_under_the_deployed_code_is_inert_after_the_upgrade() {
    let s = setup_in(
        Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        }),
        Some(V3_WASM),
    );
    let role = attester_role(&s.e);
    let pauser_role = Symbol::new(&s.e, crate::PAUSER_ROLE);

    // Under the deployed code the admin can hand `attester` to `pauser`, and
    // the pauser then grants it.
    s.allow(
        &s.admin,
        "set_role_admin",
        (role.clone(), pauser_role.clone()).into_val(&s.e),
    );
    s.nft.set_role_admin(&role, &pauser_role);
    let delegated = Address::generate(&s.e);
    s.allow(
        &s.pauser,
        "grant_role",
        (delegated.clone(), role.clone(), s.pauser.clone()).into_val(&s.e),
    );
    s.nft.grant_role(&delegated, &role, &s.pauser);
    assert!(s.nft.has_role(&delegated, &role).is_some());

    let hash = s.e.upload(QuillTipArticleNft);
    s.allow(
        &s.upgrader,
        "upgrade",
        (hash.clone(), s.upgrader.clone()).into_val(&s.e),
    );
    s.nft.upgrade(&hash, &s.upgrader);

    // The stored role admin remains, and has no effect.
    assert_eq!(s.nft.get_role_admin(&role), Some(pauser_role.clone()));
    let next = Address::generate(&s.e);
    s.allow(
        &s.pauser,
        "grant_role",
        (next.clone(), role.clone(), s.pauser.clone()).into_val(&s.e),
    );
    assert_fails(
        s.nft.try_grant_role(&next, &role, &s.pauser),
        AccessControlError::Unauthorized,
    );
    s.allow(
        &s.pauser,
        "revoke_role",
        (delegated.clone(), role.clone(), s.pauser.clone()).into_val(&s.e),
    );
    assert_fails(
        s.nft.try_revoke_role(&delegated, &role, &s.pauser),
        AccessControlError::Unauthorized,
    );
    assert!(s.nft.has_role(&next, &role).is_none());
    assert!(s.nft.has_role(&delegated, &role).is_some());
    // Nor can the admin set it again.
    s.allow(
        &s.admin,
        "set_role_admin",
        (role.clone(), pauser_role.clone()).into_val(&s.e),
    );
    assert_fails(
        s.nft.try_set_role_admin(&role, &pauser_role),
        AccessControlError::Unauthorized,
    );

    // The admin grants and revokes.
    s.allow(
        &s.admin,
        "grant_role",
        (next.clone(), role.clone(), s.admin.clone()).into_val(&s.e),
    );
    s.nft.grant_role(&next, &role, &s.admin);
    assert!(s.nft.has_role(&next, &role).is_some());
    s.allow(
        &s.admin,
        "revoke_role",
        (delegated.clone(), role.clone(), s.admin.clone()).into_val(&s.e),
    );
    s.nft.revoke_role(&delegated, &role, &s.admin);
    assert!(s.nft.has_role(&delegated, &role).is_none());
}

#[test]
fn the_admin_must_sign_an_attester_grant_or_revoke() {
    let s = setup();
    let role = attester_role(&s.e);
    let attester = s.grant_attester();
    let next = Address::generate(&s.e);
    s.no_auth();
    assert_fails(s.nft.try_grant_role(&next, &role, &s.admin), auth_error());
    assert_fails(
        s.nft.try_revoke_role(&attester, &role, &s.admin),
        auth_error(),
    );
    // Another address signs the admin's call.
    s.allow(
        &s.pauser,
        "grant_role",
        (next.clone(), role.clone(), s.admin.clone()).into_val(&s.e),
    );
    assert_fails(s.nft.try_grant_role(&next, &role, &s.admin), auth_error());
    assert!(s.nft.has_role(&next, &role).is_none());
    assert!(s.nft.has_role(&attester, &role).is_some());
}

#[test]
fn an_attester_may_renounce_its_role() {
    let s = setup();
    let role = attester_role(&s.e);
    let attester = s.grant_attester();
    s.allow(
        &attester,
        "renounce_role",
        (role.clone(), attester.clone()).into_val(&s.e),
    );
    s.nft.renounce_role(&role, &attester);
    assert!(s.nft.has_role(&attester, &role).is_none());
}

// --------------------------------------------------------------- 9. upgrade

/// Old state under the new code. The test registers the code deployed on
/// testnet, mints with it, upgrades in place to this crate's code through
/// `upgrade` (no constructor, no `migrate`), grants `attester`, mints with
/// `mint_eligible`, and then rolls back to the old code.
#[test]
fn state_from_the_deployed_code_survives_an_upgrade_and_a_rollback() {
    let s = setup_in(
        Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        }),
        Some(V3_WASM),
    );
    // A legacy mint by the author under the old code.
    let legacy = s.mint_default();
    let name = s.nft.name();
    let symbol = s.nft.symbol();
    let schema = s.nft.schema_version();
    // The old code has no `mint_eligible`.
    let attester = Address::generate(&s.e);
    let other = article_id(&s.e, 2);
    s.core.set_author(&other, &s.author);
    s.allow_eligible(&attester, &other, &s.xlm, THRESHOLD);
    assert!(s
        .nft
        .try_mint_eligible(&attester, &other, &s.xlm, &THRESHOLD)
        .is_err());

    let new_hash = s.e.upload(QuillTipArticleNft);
    let old_hash =
        s.e.deployer()
            .upload_contract_wasm(soroban_sdk::Bytes::from_slice(&s.e, V3_WASM));
    let upgrade_to = |hash: &BytesN<32>| {
        s.allow(
            &s.upgrader,
            "upgrade",
            (hash.clone(), s.upgrader.clone()).into_val(&s.e),
        );
        s.nft.upgrade(hash, &s.upgrader);
    };
    upgrade_to(&new_hash);

    // Everything the old code wrote reads the same.
    assert_eq!(s.nft.token_of_article(&s.article), Some(legacy));
    assert_eq!(s.nft.article_of_token(&legacy), s.article);
    assert_eq!(s.nft.owner_of(&legacy), s.author);
    assert_eq!(s.nft.balance(&s.author), 1);
    assert_eq!(
        s.nft.royalty_info(&legacy, &10_000),
        (s.author.clone(), 1_000)
    );
    assert_eq!(s.nft.threshold(), (s.xlm.clone(), THRESHOLD));
    assert_eq!((s.nft.name(), s.nft.symbol()), (name, symbol));
    assert_eq!(s.nft.schema_version(), schema);
    assert_eq!(s.nft.get_admin(), Some(s.admin.clone()));

    // The admin grants `attester`, and `mint_eligible` mints the next token.
    let role = attester_role(&s.e);
    s.allow(
        &s.admin,
        "grant_role",
        (attester.clone(), role.clone(), s.admin.clone()).into_val(&s.e),
    );
    s.nft.grant_role(&attester, &role, &s.admin);
    let minted = s.eligible(&attester, &other, THRESHOLD);
    assert_eq!(minted, legacy + 1);
    assert_eq!(s.nft.owner_of(&minted), s.author);
    assert_fails(
        s.try_eligible(&attester, &s.article, &s.xlm, THRESHOLD),
        NftError::AlreadyMinted,
    );

    // Rollback: the old code reads every token.
    upgrade_to(&old_hash);
    for (article, token_id) in [(&s.article, legacy), (&other, minted)] {
        assert_eq!(s.nft.token_of_article(article), Some(token_id));
        assert_eq!(s.nft.article_of_token(&token_id), article.clone());
        assert_eq!(s.nft.owner_of(&token_id), s.author);
        assert_eq!(s.nft.royalty_info(&token_id, &10_000).0, s.author);
    }
    assert_eq!(s.nft.balance(&s.author), 2);
}

// ----------------------------------------------------------------- 10. event

#[test]
fn mint_eligible_events_carry_the_core_and_tab_totals() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, 30 * XLM);
    let token_id = s.eligible(&attester, &s.article, 20 * XLM);
    let id = &s.nft.address;
    assert_eq!(
        s.e.events().all().filter_by_contract(id),
        [
            Mint {
                to: s.author.clone(),
                token_id,
            }
            .to_xdr(&s.e, id),
            SetTokenRoyalty {
                receiver: s.author.clone(),
                token_id,
                basis_points: ROYALTY_BPS,
            }
            .to_xdr(&s.e, id),
            ArticleNftMinted {
                article_id: s.article.clone(),
                author: s.author.clone(),
                token_id,
                total_at_mint: 30 * XLM,
                tab_total: 20 * XLM,
            }
            .to_xdr(&s.e, id),
        ]
    );
    assert_eq!(
        s.nft.royalty_info(&token_id, &10_000),
        (s.author.clone(), 1_000)
    );
}

#[test]
fn mint_eligible_extends_every_entry_it_writes() {
    let s = setup();
    let attester = s.grant_attester();
    s.set_total(&s.article, THRESHOLD);
    let instance_ttl = || {
        s.e.as_contract(&s.nft.address, || s.e.storage().instance().get_ttl())
    };
    // Keep the stand-in Core live across the wait.
    s.e.as_contract(&s.core.address, || {
        s.e.storage().instance().extend_ttl(200 * DAY, 200 * DAY)
    });
    let start = s.e.ledger().sequence();
    // A read renews the attester membership (90 days from the read).
    s.e.ledger().set_sequence_number(start + 60 * DAY);
    assert!(s.nft.has_role(&attester, &attester_role(&s.e)).is_some());
    // 95 days after the grant the instance is below the renewal threshold.
    s.e.ledger().set_sequence_number(start + 95 * DAY);
    assert!(instance_ttl() < TTL_THRESHOLD);

    let token_id = s.eligible(&attester, &s.article, 0);
    let persistent_ttl = |key: &dyn Fn() -> soroban_sdk::Val| -> u32 {
        s.e.as_contract(&s.nft.address, || {
            s.e.storage().persistent().get_ttl(&key())
        })
    };
    let e = &s.e;
    for ttl in [
        persistent_ttl(&|| DataKey::MintedArticle(s.article.clone()).into_val(e)),
        persistent_ttl(&|| DataKey::TokenArticle(token_id).into_val(e)),
        persistent_ttl(&|| NFTStorageKey::Owner(token_id).into_val(e)),
        persistent_ttl(&|| NFTStorageKey::Balance(s.author.clone()).into_val(e)),
        persistent_ttl(&|| NFTRoyaltiesStorageKey::TokenRoyalty(token_id).into_val(e)),
    ] {
        assert_eq!(ttl, TTL_EXTEND_TO);
    }
    assert_eq!(instance_ttl(), TTL_EXTEND_TO);
}

#[test]
fn the_new_error_codes_are_in_the_nft_range() {
    assert_eq!(NftError::WrongToken as u32, 77);
    assert_eq!(NftError::InvalidTabTotal as u32, 78);
    for code in [77, 78] {
        assert!(quilltip_shared::errors::NFT.contains(code));
    }
}
