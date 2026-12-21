//! A paid transfer requires both parties to sign the same terms. Only the
//! collectible changes hands. Core authorship and payment splits stay put.
use quilltip_shared::ids;
use soroban_sdk::{
    contractclient, contractevent, contracttype, panic_with_error, token, Address, BytesN, Env,
    Map, MuxedAddress, Symbol, TryFromVal, Val,
};
use stellar_contract_utils::pausable;
use stellar_tokens::non_fungible::{royalties::NonFungibleRoyalties, NonFungibleToken};

use crate::{storage, NftError, QuillTipArticleNft};

#[contracttype]
#[derive(Clone)]
pub struct Sale {
    pub token_id: u32,
    pub article_ref: BytesN<32>,
    pub content_hash: BytesN<32>,
    pub content_version: u32,
    pub seller: Address,
    pub buyer: Address,
    pub asset: Address,
    pub price: i128,
    pub valid_until: u32,
}

#[contractevent(data_format = "map")]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArticleSold {
    #[topic]
    pub token_id: u32,
    #[topic]
    pub article_id: BytesN<32>,
    pub content_hash: BytesN<32>,
    pub content_version: u32,
    pub seller: Address,
    pub buyer: Address,
    pub asset: Address,
    pub price: i128,
    pub author: Address,
    pub royalty: i128,
}

// Read only the edition fields of Core's ArticleRecord. Core's min_tip
// rejects an unknown or disabled payment contract.
#[contractclient(name = "MarketCoreClient")]
pub trait MarketCore {
    fn get_article(e: Env, article_id: BytesN<32>) -> Option<Map<Symbol, Val>>;
    fn min_tip(e: Env, token: Address) -> i128;
    fn paused(e: Env) -> bool;
}

pub fn settle(e: &Env, sale: Sale) {
    pausable::when_not_paused(e);
    if sale.price <= 0
        || sale.price % 10 != 0
        || sale.price > i128::from(i64::MAX)
        || sale.buyer == sale.seller
        || e.ledger().sequence() > sale.valid_until
    {
        panic_with_error!(e, NftError::InvalidSale);
    }
    let core = MarketCoreClient::new(e, &storage::core(e));
    if core.paused() || sale.price < core.min_tip(&sale.asset) {
        panic_with_error!(e, NftError::InvalidSale);
    }
    let id = QuillTipArticleNft::article_of_token(e, sale.token_id);
    let (author, royalty) = QuillTipArticleNft::royalty_info(e, sale.token_id, sale.price);
    // An author change before mint can make the mint-time recipient differ
    // from the original registrant. Such a token needs a rights decision.
    if ids::article_id(e, &author, &sale.article_ref) != id || royalty != sale.price / 10 {
        panic_with_error!(e, NftError::InvalidProvenance);
    }
    if sale.buyer == author {
        panic_with_error!(e, NftError::RoyaltyReceiverCannotBuy);
    }
    let record = core
        .get_article(&id)
        .unwrap_or_else(|| panic_with_error!(e, NftError::InvalidProvenance));
    let field = |key| record.get(Symbol::new(e, key));
    let hash = field("content_hash").and_then(|v| BytesN::<32>::try_from_val(e, &v).ok());
    let version = field("content_version").and_then(|v| u32::try_from_val(e, &v).ok());
    if hash.as_ref() != Some(&sale.content_hash) || version != Some(sale.content_version) {
        panic_with_error!(e, NftError::InvalidProvenance);
    }

    sale.buyer.require_auth();
    // OpenZeppelin checks the current owner and requires seller auth here.
    // The entire call, including the transfer, rolls back on either failed payment.
    QuillTipArticleNft::transfer(e, sale.seller.clone(), sale.buyer.clone(), sale.token_id);
    let payment = token::Client::new(e, &sale.asset);
    payment.transfer(
        &sale.buyer,
        MuxedAddress::from(sale.seller.clone()),
        &(sale.price - royalty),
    );
    payment.transfer(&sale.buyer, MuxedAddress::from(author.clone()), &royalty);
    ArticleSold {
        token_id: sale.token_id,
        article_id: id,
        content_hash: sale.content_hash,
        content_version: sale.content_version,
        seller: sale.seller,
        buyer: sale.buyer,
        asset: sale.asset,
        price: sale.price,
        author,
        royalty,
    }
    .publish(e);
}
