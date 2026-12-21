//! The NFT against the real Core contract (`quilltip-core`), not the mock.
//! Core and token setup use `mock_all_auths`; every NFT call under test
//! authorises exactly one invocation with `mock_auths`.

use quilltip_core::{QuillTipCore, QuillTipCoreClient};
use soroban_sdk::{
    testutils::{Address as _, MockAuth, MockAuthInvoke},
    token::StellarAssetClient,
    vec, Address, BytesN, Env, IntoVal, String,
};

use super::{article_id, assert_fails, auth_error, BASE_URI, THRESHOLD};
use crate::{NftError, QuillTipArticleNft, QuillTipArticleNftClient};

const MIN_TIP: i128 = 1_000_000;

struct RealCore<'a> {
    e: Env,
    core: QuillTipCoreClient<'a>,
    nft: QuillTipArticleNftClient<'a>,
    token: Address,
    author: Address,
    pauser: Address,
    upgrader: Address,
    admin: Address,
    tipper: Address,
    article: BytesN<32>,
}

fn setup<'a>() -> RealCore<'a> {
    setup_in(Env::default(), None)
}

fn setup_in<'a>(e: Env, wasm: Option<&[u8]>) -> RealCore<'a> {
    e.mock_all_auths();
    let admin = Address::generate(&e);
    let pauser = Address::generate(&e);
    let upgrader = Address::generate(&e);
    let treasury = Address::generate(&e);
    let issuer = Address::generate(&e);
    let token = e.register_stellar_asset_contract_v2(issuer).address();
    let core_id = e.register(
        QuillTipCore,
        (&admin, &pauser, &upgrader, &treasury, &token, MIN_TIP),
    );
    let args = (
        &admin,
        &pauser,
        &upgrader,
        &core_id,
        &token,
        THRESHOLD,
        String::from_str(&e, BASE_URI),
    );
    let nft_id = match wasm {
        Some(bytes) => e.register(bytes, args),
        None => e.register(QuillTipArticleNft, args),
    };
    let core = QuillTipCoreClient::new(&e, &core_id);
    let nft = QuillTipArticleNftClient::new(&e, &nft_id);

    let author = Address::generate(&e);
    let tipper = Address::generate(&e);
    StellarAssetClient::new(&e, &token).mint(&tipper, &(10 * THRESHOLD));
    let article = core.register_article(
        &author,
        &article_id(&e, 7),
        &BytesN::from_array(&e, &[0xAB; 32]),
        &None,
        &vec![&e],
    );
    RealCore {
        e,
        core,
        nft,
        token,
        author,
        pauser,
        upgrader,
        admin,
        tipper,
        article,
    }
}

impl RealCore<'_> {
    fn tip(&self, amount: i128, n: u8) {
        self.e.mock_all_auths();
        let mut client_ref = [0u8; 16];
        client_ref[15] = n;
        self.core.tip(
            &self.tipper,
            &self.article,
            &self.token,
            &amount,
            &None,
            &BytesN::from_array(&self.e, &client_ref),
        );
    }

    fn allow_mint(&self, who: &Address, article: &BytesN<32>) {
        self.e.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &self.nft.address,
                fn_name: "mint",
                args: (article.clone(),).into_val(&self.e),
                sub_invokes: &[],
            },
        }]);
    }
}

#[test]
fn mint_uses_the_real_core_author_and_total() {
    let s = setup();
    s.tip(THRESHOLD - MIN_TIP, 1);
    assert_eq!(
        s.core.article_total(&s.article, &s.token),
        THRESHOLD - MIN_TIP
    );
    s.allow_mint(&s.author, &s.article);
    assert_fails(s.nft.try_mint(&s.article), NftError::BelowThreshold);

    s.tip(MIN_TIP, 2);
    s.allow_mint(&s.author, &s.article);
    let token_id = s.nft.mint(&s.article);
    assert_eq!(s.nft.owner_of(&token_id), s.author);
    assert_eq!(s.nft.token_of_article(&s.article), Some(token_id));
    assert_eq!(
        s.nft.royalty_info(&token_id, &1_000),
        (s.author.clone(), 100)
    );

    s.allow_mint(&s.author, &s.article);
    assert_fails(s.nft.try_mint(&s.article), NftError::AlreadyMinted);
}

#[test]
fn only_the_real_core_author_can_mint() {
    let s = setup();
    s.tip(THRESHOLD, 1);
    s.allow_mint(&s.tipper, &s.article);
    assert_fails(s.nft.try_mint(&s.article), auth_error());
}

#[test]
fn an_unregistered_article_fails_with_the_core_error() {
    let s = setup();
    let unknown = article_id(&s.e, 9);
    s.allow_mint(&s.author, &unknown);
    assert_fails(
        s.nft.try_mint(&unknown),
        soroban_sdk::Error::from_contract_error(quilltip_core::CoreError::NotRegistered as u32),
    );
}

mod sales {
    use super::*;
    use crate::{test::eligible::V3_WASM, ArticleSold, Sale};
    use soroban_sdk::{testutils::Events, token::Client, Event};
    use stellar_tokens::non_fungible::Transfer;

    fn resale(s: &RealCore, funds: i128) -> Sale {
        s.tip(THRESHOLD, 1);
        s.allow_mint(&s.author, &s.article);
        let token_id = s.nft.mint(&s.article);
        let seller = Address::generate(&s.e);
        let buyer = Address::generate(&s.e);
        s.e.mock_all_auths();
        StellarAssetClient::new(&s.e, &s.token).mint(&buyer, &funds);
        s.nft.transfer(&s.author, &seller, &token_id);
        s.e.mock_auths(&[]);
        Sale {
            token_id,
            article_ref: article_id(&s.e, 7),
            content_hash: article_id(&s.e, 0xAB),
            content_version: 1,
            seller,
            buyer,
            asset: s.token.clone(),
            price: 10_000_000,
            valid_until: s.e.ledger().sequence() + 5,
        }
    }

    fn allow(s: &RealCore, sale: &Sale, seller: bool, buyer: bool, payments: usize) {
        let pay = |to: &Address, amount: i128| MockAuthInvoke {
            contract: &sale.asset,
            fn_name: "transfer",
            args: (&sale.buyer, to, amount).into_val(&s.e),
            sub_invokes: &[],
        };
        let subs = [pay(&sale.seller, 9_000_000), pay(&s.author, 1_000_000)];
        let sell = MockAuthInvoke {
            contract: &s.nft.address,
            fn_name: "sell",
            args: (sale.clone(),).into_val(&s.e),
            sub_invokes: &[],
        };
        let buy = MockAuthInvoke {
            contract: &s.nft.address,
            fn_name: "sell",
            args: (sale.clone(),).into_val(&s.e),
            sub_invokes: &subs[..payments],
        };
        let mut auths = std::vec![];
        if seller {
            auths.push(MockAuth {
                address: &sale.seller,
                invoke: &sell,
            });
        }
        if buyer {
            auths.push(MockAuth {
                address: &sale.buyer,
                invoke: &buy,
            });
        }
        s.e.mock_auths(&auths);
    }

    #[test]
    fn pays_original_author_and_seller_once_without_moving_article_rights() {
        let s = setup();
        let sale = resale(&s, 10_000_000);
        let tk = Client::new(&s.e, &s.token);
        let earned = tk.balance(&s.author);
        let before = s.core.get_article(&s.article).unwrap();
        for (seller, buyer, payments) in [(false, true, 2), (true, false, 0), (true, true, 1)] {
            allow(&s, &sale, seller, buyer, payments);
            assert!(s.nft.try_sell(&sale).is_err());
            assert_eq!(tk.balance(&sale.buyer), sale.price);
            assert_eq!(tk.balance(&sale.seller), 0);
            assert_eq!(s.nft.owner_of(&sale.token_id), sale.seller);
        }
        allow(&s, &sale, true, true, 2);
        s.nft.sell(&sale);
        let id = &s.nft.address;
        assert_eq!(
            s.e.events().all().filter_by_contract(id),
            [
                Transfer {
                    from: sale.seller.clone(),
                    to: sale.buyer.clone(),
                    token_id: sale.token_id
                }
                .to_xdr(&s.e, id),
                ArticleSold {
                    token_id: sale.token_id,
                    article_id: s.article.clone(),
                    content_hash: sale.content_hash.clone(),
                    content_version: 1,
                    seller: sale.seller.clone(),
                    buyer: sale.buyer.clone(),
                    asset: s.token.clone(),
                    price: sale.price,
                    author: s.author.clone(),
                    royalty: 1_000_000
                }
                .to_xdr(&s.e, id)
            ]
        );
        assert_eq!(tk.balance(&sale.buyer), 0);
        assert_eq!(tk.balance(&sale.seller), 9_000_000);
        assert_eq!(tk.balance(&s.author), earned + 1_000_000);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.buyer);
        assert_eq!(s.core.get_article(&s.article).unwrap(), before);
        allow(&s, &sale, true, true, 2);
        assert!(s.nft.try_sell(&sale).is_err());
        assert_eq!(tk.balance(&s.author), earned + 1_000_000);
    }

    #[test]
    fn sells_a_collectible_minted_by_the_deployed_code_after_upgrade() {
        legacy_sale(None);
    }

    #[test]
    #[ignore = "needs QUILLTIP_WASM_DIR with the optimized quilltip_article_nft.wasm"]
    fn sells_a_legacy_collectible_after_upgrade_to_release_wasm() {
        let dir = std::env::var("QUILLTIP_WASM_DIR").expect("set QUILLTIP_WASM_DIR");
        let wasm = std::fs::read(std::path::Path::new(&dir).join("quilltip_article_nft.wasm"))
            .expect("read the built article NFT");
        legacy_sale(Some(&wasm));
    }

    fn legacy_sale(new_wasm: Option<&[u8]>) {
        use soroban_sdk::{testutils::EnvTestConfig, Bytes};
        let s = setup_in(
            Env::new_with_config(EnvTestConfig {
                capture_snapshot_at_drop: false,
            }),
            Some(V3_WASM),
        );
        // Both the author's mint and the transfer to the seller run on the
        // deployed code. The old contract has no sell entry point.
        let sale = resale(&s, 10_000_000);
        let before = s.core.get_article(&s.article).unwrap();
        let tk = Client::new(&s.e, &s.token);
        let earned = tk.balance(&s.author);
        allow(&s, &sale, true, true, 2);
        assert!(s.nft.try_sell(&sale).is_err());
        let hash = match new_wasm {
            Some(bytes) => {
                s.e.deployer()
                    .upload_contract_wasm(Bytes::from_slice(&s.e, bytes))
            }
            None => s.e.upload(QuillTipArticleNft),
        };
        s.e.mock_auths(&[MockAuth {
            address: &s.upgrader,
            invoke: &MockAuthInvoke {
                contract: &s.nft.address,
                fn_name: "upgrade",
                args: (hash.clone(), s.upgrader.clone()).into_val(&s.e),
                sub_invokes: &[],
            },
        }]);
        s.nft.upgrade(&hash, &s.upgrader);
        assert_eq!(s.nft.schema_version(), 1);
        assert_eq!(s.nft.token_of_article(&s.article), Some(sale.token_id));
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.seller);
        assert_eq!(
            s.nft.royalty_info(&sale.token_id, &sale.price),
            (s.author.clone(), 1_000_000)
        );
        allow(&s, &sale, true, true, 2);
        s.nft.sell(&sale);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.buyer);
        assert_eq!(tk.balance(&sale.buyer), 0);
        assert_eq!(tk.balance(&sale.seller), 9_000_000);
        assert_eq!(tk.balance(&s.author), earned + 1_000_000);
        assert_eq!(tk.balance(&s.nft.address), 0);
        assert_eq!(s.core.get_article(&s.article).unwrap(), before);
    }

    #[test]
    fn failed_royalty_rolls_back_sale_and_first_payment() {
        let s = setup();
        let sale = resale(&s, 9_999_999);
        allow(&s, &sale, true, true, 2);
        assert!(s.nft.try_sell(&sale).is_err());
        let tk = Client::new(&s.e, &s.token);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.seller);
        assert_eq!(tk.balance(&sale.buyer), 9_999_999);
        assert_eq!(tk.balance(&sale.seller), 0);
    }

    #[test]
    fn rejects_stale_terms_and_unverified_provenance() {
        use soroban_sdk::testutils::Ledger;
        let s = setup();
        let sale = resale(&s, 10_000_000);
        let buyback = Sale {
            buyer: s.author.clone(),
            ..sale.clone()
        };
        allow(&s, &buyback, true, true, 2);
        assert_fails(s.nft.try_sell(&buyback), NftError::RoyaltyReceiverCannotBuy);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.seller);
        for price in [-10, 0, 10, 10_000_001, i128::MAX] {
            assert_fails(
                s.nft.try_sell(&Sale {
                    price,
                    ..sale.clone()
                }),
                NftError::InvalidSale,
            );
        }
        assert_fails(
            s.nft.try_sell(&Sale {
                article_ref: article_id(&s.e, 8),
                ..sale.clone()
            }),
            NftError::InvalidProvenance,
        );
        assert_fails(
            s.nft.try_sell(&Sale {
                asset: Address::generate(&s.e),
                ..sale.clone()
            }),
            soroban_sdk::Error::from_contract_error(
                quilltip_core::CoreError::TokenNotAllowed as u32,
            ),
        );
        s.e.mock_all_auths();
        s.core
            .update_content(&s.article, &article_id(&s.e, 5), &None);
        allow(&s, &sale, true, true, 2);
        assert_fails(s.nft.try_sell(&sale), NftError::InvalidProvenance);
        s.e.ledger().set_sequence_number(sale.valid_until + 1);
        assert_fails(s.nft.try_sell(&sale), NftError::InvalidSale);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.seller);
    }

    #[test]
    fn pause_on_either_contract_stops_a_sale_until_resumed() {
        let s = setup();
        let sale = resale(&s, 10_000_000);
        s.e.mock_all_auths();
        s.core.pause(&s.pauser);
        allow(&s, &sale, true, true, 2);
        assert_fails(s.nft.try_sell(&sale), NftError::InvalidSale);
        s.e.mock_all_auths();
        s.core.unpause(&s.admin);
        s.nft.pause(&s.pauser);
        allow(&s, &sale, true, true, 2);
        assert!(s.nft.try_sell(&sale).is_err());
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.seller);
        s.e.mock_all_auths();
        s.nft.unpause(&s.admin);
        allow(&s, &sale, true, true, 2);
        s.nft.sell(&sale);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.buyer);
    }

    #[test]
    fn sale_after_an_author_change_pays_the_original_registrant() {
        let s = setup_in(
            Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
                capture_snapshot_at_drop: false,
            }),
            None,
        );
        let sale = resale(&s, 10_000_000);
        let replacement = Address::generate(&s.e);
        s.e.mock_all_auths();
        s.core
            .propose_author(&s.article, &replacement, &(s.e.ledger().sequence() + 50));
        s.core.accept_author(&s.article);
        assert_eq!(s.core.article_author(&s.article), replacement);

        let tk = Client::new(&s.e, &s.token);
        let earned = tk.balance(&s.author);
        allow(&s, &sale, true, true, 2);
        s.nft.sell(&sale);

        assert_eq!(tk.balance(&s.author) - earned, 1_000_000);
        assert_eq!(tk.balance(&replacement), 0);
        assert_eq!(tk.balance(&sale.seller), 9_000_000);
        assert_eq!(tk.balance(&sale.buyer), 0);
        assert_eq!(s.nft.owner_of(&sale.token_id), sale.buyer);
        assert_eq!(s.core.article_author(&s.article), replacement);
    }

    #[test]
    fn reassignment_before_mint_cannot_redirect_original_author_royalties() {
        let s = setup();
        s.tip(THRESHOLD, 1);
        let replacement = Address::generate(&s.e);
        s.e.mock_all_auths();
        s.core
            .propose_author(&s.article, &replacement, &(s.e.ledger().sequence() + 50));
        s.core.accept_author(&s.article);
        s.allow_mint(&replacement, &s.article);
        let token_id = s.nft.mint(&s.article);
        let sale = Sale {
            token_id,
            article_ref: article_id(&s.e, 7),
            content_hash: article_id(&s.e, 0xAB),
            content_version: 1,
            seller: replacement,
            buyer: s.tipper.clone(),
            asset: s.token.clone(),
            price: 10_000_000,
            valid_until: s.e.ledger().sequence() + 5,
        };
        allow(&s, &sale, true, true, 2);
        assert_fails(s.nft.try_sell(&sale), NftError::InvalidProvenance);
    }
}
