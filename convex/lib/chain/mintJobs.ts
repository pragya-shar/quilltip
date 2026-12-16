/**
 * An automatic collectible's job when the article's NFT is indexed
 * (docs/architecture/v2/06-app-integration.md, section 6.3).
 *
 * The indexed mint event is the only proof that an article is minted, whoever
 * minted it, so it closes the job in every state. The NFT event handler calls
 * this with or without the switch: an envelope that was sent before the
 * switch was removed still ends as `created`.
 */
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { NftAutoMint } from './mintPolicy'

export async function autoMintJob(
  ctx: QueryCtx,
  args: { network: 'TESTNET'; chainEpoch: string; articleKey: string }
): Promise<NftAutoMint | null> {
  return ctx.db
    .query('nftAutoMints')
    .withIndex('by_article', (q) =>
      q
        .eq('network', args.network)
        .eq('chainEpoch', args.chainEpoch)
        .eq('articleKey', args.articleKey)
    )
    .unique()
}

/** Closes `job` with the indexed NFT of its article. */
export async function closeWithNft(
  ctx: MutationCtx,
  job: NftAutoMint,
  nft: Doc<'articleNFTs'>,
  now: number
): Promise<void> {
  if (job.state === 'created' && !job.checkDue) return
  await ctx.db.patch(job._id, {
    state: 'created',
    heldReason: undefined,
    retryAt: 0,
    checkDue: false,
    // Another transaction minted: this job's envelope may still use the
    // minter's sequence until it expires.
    sequenceOpen: job.sequenceOpen && job.txHash !== nft.txHash,
    nftId: nft._id,
    tokenId: Number(nft.tokenId),
    updatedAt: now,
  })
}

/** For the indexed `article_nft_minted` event. */
export async function closeIndexedAutoMint(
  ctx: MutationCtx,
  nft: Doc<'articleNFTs'>,
  now: number
): Promise<void> {
  if (nft.network !== 'TESTNET' || !nft.chainEpoch || !nft.chainArticleKey) {
    return
  }
  const job = await autoMintJob(ctx, {
    network: nft.network,
    chainEpoch: nft.chainEpoch,
    articleKey: nft.chainArticleKey,
  })
  if (job && job.nftContractId === nft.contractAddress) {
    await closeWithNft(ctx, job, nft, now)
  }
}
