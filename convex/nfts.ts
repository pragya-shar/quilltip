import { v } from 'convex/values'
import { verifiedTipFilter } from './lib/verifiedTips'
import { query } from './_generated/server'
import { getAuthUserId } from './lib/liveSession'
import { verifiedStellarAddress } from './lib/walletVerification'
import type { Doc, Id } from './_generated/dataModel'
import type { QueryCtx } from './_generated/server'
import { userForAddress } from './lib/chain/nftStore'

/**
 * An NFT row as the public reads return it: named fields, without the tip
 * amounts a row may carry (`totalTipsAtMint` on v1 rows, cents of the
 * article's tips at mint; `totalAtMintBaseUnits` on v2 rows). Readers see
 * that an article was tipped, never how much. Without the account ids of the
 * holder and the minter either: next to the address of the same row they tie
 * a wallet to whoever has that id, which the profile read gives for any name.
 */
function publicNft(nft: Doc<'articleNFTs'>) {
  return {
    _id: nft._id,
    _creationTime: nft._creationTime,
    articleId: nft.articleId,
    tokenId: nft.tokenId,
    contractAddress: nft.contractAddress,
    metadataUrl: nft.metadataUrl,
    ownerAddress: nft.ownerAddress,
    txHash: nft.txHash,
    chainVerifiedAt: nft.chainVerifiedAt,
    network: nft.network,
    chainEpoch: nft.chainEpoch,
    chainArticleKey: nft.chainArticleKey,
    minterAddress: nft.minterAddress,
    mintEventId: nft.mintEventId,
    mintLedger: nft.mintLedger,
    ownerEventId: nft.ownerEventId,
    tipThreshold: nft.tipThreshold,
    mintedAt: nft.mintedAt,
    updatedAt: nft.updatedAt,
    ...versionFields(nft),
  }
}

/**
 * Version label for NFT rows. v2 rows come from the article NFT contract;
 * every other row is a database-only v1 record (docs/architecture/v2/
 * 06-app-integration.md, section 6.9).
 */
function versionFields(nft: Doc<'articleNFTs'>) {
  const v2 = nft.contractVersion === 'v2'
  return {
    contractVersion: v2 ? ('v2' as const) : ('v1' as const),
    recordLabel: v2 ? null : ('v1 record' as const),
  }
}

/**
 * The Quilltip user who owns the row now. v2 ownership is by address: the
 * user whose verified address is `ownerAddress`. v1 rows use `currentOwner`.
 */
async function ownerUserId(
  ctx: QueryCtx,
  nft: Doc<'articleNFTs'>
): Promise<Id<'users'> | undefined> {
  if (nft.contractVersion !== 'v2') return nft.currentOwner
  return nft.ownerAddress ? userForAddress(ctx, nft.ownerAddress) : undefined
}

/** Whether this account has a published article: its name and its payout
 * address are public then. A reader's are not. */
async function isPublicWriter(
  ctx: QueryCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const published = await ctx.db
    .query('articles')
    .withIndex('by_author_published', (q) =>
      q.eq('authorId', userId).eq('published', true)
    )
    .first()
  return published !== null
}

/** The holder, where the holder is public. A reader who holds a collectible
 * is shown by the address on the ledger, never by name. */
async function publicHolder(
  ctx: QueryCtx,
  nft: Doc<'articleNFTs'>
): Promise<Doc<'users'> | null> {
  const id = await ownerUserId(ctx, nft)
  return id && (await isPublicWriter(ctx, id)) ? ctx.db.get(id) : null
}

/**
 * The next four have no page. Each read a list of collectibles without an end
 * for any caller, and gave the writer's handle as it was at the last save of
 * the article. They answer an empty list, in the shape a tab opened long ago
 * expects, and read nothing. Remove them when they are no longer called.
 */
export const getNFTsByOwner = query({
  args: {
    ownerId: v.optional(v.id('users')),
  },
  handler: async () => [],
})

export const getNFTsByOwnerPaginated = query({
  args: {
    ownerId: v.id('users'),
    page: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (_ctx, args) => emptyPage(args),
})

export const getUserMintedNFTs = query({
  args: {
    userId: v.optional(v.id('users')),
  },
  handler: async () => [],
})

export const getUserMintedNFTsPaginated = query({
  args: {
    userId: v.id('users'),
    page: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (_ctx, args) => emptyPage(args),
})

function emptyPage(args: { page?: number; limit?: number }) {
  return {
    nfts: [],
    total: 0,
    page: Math.max(args.page ?? 1, 1),
    limit: Math.min(Math.max(args.limit ?? 9, 1), 50),
    totalPages: 0,
  }
}

// Get NFT by article. An unpublished article answers its author only.
export const getNFTByArticle = query({
  args: {
    articleId: v.id('articles'),
  },
  handler: async (ctx, args) => {
    const article = await ctx.db.get(args.articleId)
    if (!article) return null
    const isAuthor = (await getAuthUserId(ctx)) === article.authorId
    if (!article.published && !isAuthor) return null

    // Get existing NFT if it exists. A v2 row wins over a v1 record.
    const rows = await ctx.db
      .query('articleNFTs')
      .withIndex('by_article', (q) => q.eq('articleId', args.articleId))
      .take(20)
    const nft =
      rows
        .filter((row) => row.contractVersion === 'v2')
        .sort((a, b) => b.mintedAt - a.mintedAt)[0] ??
      rows[0] ??
      null

    // Get total tips for the article
    const tips = await ctx.db
      .query('tips')
      .withIndex('by_article', (q) => q.eq('articleId', args.articleId))
      .filter(verifiedTipFilter)
      .collect()

    const totalTipsUsd = tips.reduce((sum, tip) => sum + tip.amountUsd, 0)
    const totalTipsCents = Math.round(totalTipsUsd * 100)
    const thresholdCents = 1000 // $10 threshold in cents

    if (nft) {
      // NFT exists - return full NFT data with status
      const owner = await publicHolder(ctx, nft)

      // Count transfers
      const transfers = await ctx.db
        .query('nftTransfers')
        .withIndex('by_nft', (q) => q.eq('nftId', nft._id))
        .collect()

      // Calculate rarity based on total tips at mint. It places the
      // article's tip total in a band ($15, $25, $50, $100), so only the
      // article's author gets it; everyone else gets null.
      let rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary' =
        'common'
      const tipAmount = nft.totalTipsAtMint || totalTipsCents
      if (tipAmount >= 10000)
        rarity = 'legendary' // $100+
      else if (tipAmount >= 5000)
        rarity = 'epic' // $50+
      else if (tipAmount >= 2500)
        rarity = 'rare' // $25+
      else if (tipAmount >= 1500) rarity = 'uncommon' // $15+

      return {
        ...publicNft(nft),
        // Add status fields
        isMinted: true as const,
        isEligible: true,
        tipThreshold: thresholdCents,
        owner:
          (nft.contractVersion === 'v2' ? nft.ownerAddress : undefined) ||
          verifiedStellarAddress(owner) ||
          owner?.username ||
          'Unknown',
        mintedAt: new Date(nft.mintedAt).toISOString(),
        transferCount: transfers.length,
        rarity: isAuthor ? rarity : null,
        ownerInfo: owner
          ? {
              id: owner._id,
              name: owner.name,
              username: owner.username,
              avatar: owner.avatar,
              stellarAddress: verifiedStellarAddress(owner),
            }
          : null,
      }
    } else {
      // No NFT - return status for minting
      const isEligible = totalTipsCents >= thresholdCents

      return {
        isMinted: false as const,
        isEligible,
        tipThreshold: thresholdCents,
        transferCount: 0,
        rarity: 'common' as const,
      }
    }
  },
})
