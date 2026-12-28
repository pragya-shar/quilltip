/**
 * Whether a saved first tip may still be sent (`convex/savedTips.ts`). Run
 * before the account is made, before the first gift and at the acceptance,
 * and by every pass of the queue. Three answers:
 * - it ends unsent, with the reason the reader is told;
 * - it waits: nothing about the tip is wrong, something is not ready now;
 * - it may go on.
 *
 * In place of the ten-minute passkey session a first gift needs while the
 * reader is on the page, every step asks for all of this again: the browser
 * session that signed the tip is still signed in, the passkey that opened it
 * is still the account's one signer, and quick tips were not turned off since.
 * The passkey approved this one gift for this one tip when it was saved. A
 * later sign-in on another device takes nothing of that away.
 */
import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { currentAnchor } from '../../chain/articles'
import { notFirstTip } from '../../firstTips'
import { passkeyAccountOf } from '../passkey/accountOf'
import { isBackupIntakeClosed } from '../passkey/backupCut'
import { verifiedStellarAddress } from '../walletVerification'
import { readerEnded } from './savedReader'
import {
  savedTipsEnabled,
  type SavedEndReason,
  type SavedRow,
} from './savedTip'
import {
  requireTabChain,
  tabAccountForReader,
  type TabChain,
} from './tabLedger'
import { cachedChainConfig, tabReadyForOperation } from './tabReadiness'

export type SavedCheck =
  | { end: SavedEndReason }
  | { wait: string }
  | { chain: TabChain; config: Doc<'chainConfig'> }

function chainOrNull(): TabChain | null {
  try {
    return requireTabChain()
  } catch {
    return null
  }
}

/** The part about the article: still there, the same text, the same payout. */
async function articleEnded(
  ctx: QueryCtx,
  row: SavedRow,
  chain: TabChain
): Promise<SavedEndReason | { wait: string } | null> {
  const article = await ctx.db.get(row.articleId)
  if (!article || !article.published) return 'article-gone'
  // Any save moves `updatedAt`; only another text ends the tip.
  if (article.updatedAt !== row.articleUpdatedAt) {
    try {
      if ((await currentAnchor(article)).contentHash !== row.textHash)
        return 'text-changed'
    } catch {
      return 'text-changed'
    }
  }
  const registered = (
    await ctx.db
      .query('chainArticles')
      .withIndex('by_article', (q) => q.eq('articleId', row.articleId))
      .take(20)
  ).find((a) => a.chainEpoch === chain.chainEpoch)
  if (!registered) return 'reset'
  if (
    registered.articleKey !== row.articleKey ||
    registered.contentHash !== row.contentHash
  )
    return 'text-changed'
  if (
    registered.authorAddress !== row.writerAddress ||
    registered.splits.length > 1 ||
    registered.splits.some((s) => s.recipient !== row.writerAddress)
  )
    return 'payout-changed'
  const author = await ctx.db.get(article.authorId)
  if (
    !author ||
    verifiedStellarAddress(author, chain.passphrase) !== row.writerAddress
  )
    return 'payout-changed'
  if (registered.status !== 'REGISTERED') return { wait: 'article' }
  return null
}

/** Whether the tip can no longer be the first tip of the reader's account. */
async function otherStart(
  ctx: QueryCtx,
  row: SavedRow,
  chain: TabChain
): Promise<boolean> {
  const grants = await ctx.db
    .query('practiceGrants')
    .withIndex('by_user', (q) => q.eq('userId', row.userId))
    .collect()
  if (
    grants.some(
      (g) =>
        g.kind === 'session' && g.status !== 'failed' && g._id !== row.grantId
    )
  )
    return true
  // An account on the Tab that this tip's own gift did not open.
  if (
    !row.grantId &&
    (await tabAccountForReader(ctx, {
      readerAddress: row.reader,
      tabContractId: chain.tabContractId,
      chainEpoch: chain.chainEpoch,
    }))
  )
    return true
  return notFirstTip(ctx, {
    userId: row.userId,
    reader: row.reader,
    devicePublicKey: row.devicePublicKey,
    tabContractId: chain.tabContractId,
    chainEpoch: chain.chainEpoch,
  })
}

/** Every check above, in the order the reasons are told. */
export async function checkSavedTip(
  ctx: QueryCtx,
  row: SavedRow,
  now: number
): Promise<SavedCheck> {
  if (now >= row.expiresAt) return { end: 'expired' }
  if (!savedTipsEnabled()) return { end: 'other' }
  const reader = await readerEnded(ctx, row, now)
  if (reader) return { end: reader }
  if (await isBackupIntakeClosed(ctx, row.userId)) return { wait: 'recovery' }
  const chain = chainOrNull()
  if (!chain) return { wait: 'chain' }
  if (
    chain.network !== row.network ||
    chain.chainEpoch !== row.chainEpoch ||
    chain.tabContractId !== row.tabContractId
  )
    return { end: 'reset' }
  const account = await passkeyAccountOf(ctx, row.userId, chain.passphrase)
  if (account?.contractId !== row.reader) return { end: 'account' }
  const verified = verifiedStellarAddress(
    await ctx.db.get(row.userId),
    chain.passphrase
  )
  if (verified && verified !== row.reader) return { end: 'account' }
  const article = await articleEnded(ctx, row, chain)
  if (typeof article === 'string') return { end: article }
  if (article) return article
  if (await otherStart(ctx, row, chain)) return { end: 'account' }
  const config = await cachedChainConfig(ctx)
  if (
    !config ||
    config.chainEpoch !== chain.chainEpoch ||
    !config.minTip ||
    !tabReadyForOperation(process.env, config, now)
  )
    return { wait: 'tab' }
  return { chain, config }
}
