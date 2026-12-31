/**
 * The shares that the contract paid a direct tip with.
 *
 * Core pays every recipient in the tip's own transaction, with the split that
 * stood at that moment. An author can change it before the tip is credited, and
 * the stored article follows the newest change. So the credit asks which split
 * stood at the tip's own event. `Tipped` says only how many recipients there
 * were: the answer must have that many, or there is none.
 */
import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { splitsOf } from './articleEvents'
import { currentChainEpoch } from './env'
import { EventDecodeError } from './events'

export type Split = { recipient: string; bps: number }

export type TipSplit =
  /** Empty: the author was the only recipient. */
  | { state: 'known'; splits: Split[] }
  /** The indexer has not read the tip's ledger yet. */
  | { state: 'waiting' }
  /** The stored events do not say it, and no later one will. */
  | { state: 'unknown' }

type PaidTip = Pick<
  Doc<'tips'>,
  | 'chainEpoch'
  | 'clientRef'
  | 'onChainArticleKey'
  | 'chainArticleKey'
  | 'onChainSplitCount'
  | 'stellarLedger'
  | 'stellarTxId'
>

/**
 * The most `splits_set` events read to go back to a tip. They are not indexed
 * by article, and anybody can write some for an article of their own.
 */
export const SPLIT_CHANGES_READ = 200

/** The tip's own event. Another tipper may use the same `client_ref`, so it is
 * looked up in the tip's transaction. */
async function eventOf(ctx: QueryCtx, tip: PaidTip) {
  const { chainEpoch, clientRef, stellarTxId } = tip
  if (!clientRef || !stellarTxId) return null
  for await (const event of ctx.db
    .query('chainEvents')
    .withIndex('by_tx', (q) => q.eq('txHash', stellarTxId)))
    if (
      event.type === 'tipped' &&
      event.clientRef === clientRef &&
      event.chainEpoch === chainEpoch
    )
      return event
  return null
}

/** Whether the indexer has read past the tip, so that its event would be here.
 * One that stopped, or that lost ledgers, says nothing until it is repaired.
 * It reads no earlier epoch any more. */
async function readPast(ctx: QueryCtx, tip: PaidTip): Promise<boolean> {
  if (tip.stellarLedger === undefined) return true
  if (tip.chainEpoch !== currentChainEpoch()) return true
  for await (const cursor of ctx.db.query('chainCursor'))
    if (cursor.chainEpoch === tip.chainEpoch)
      return (
        cursor.status !== 'BEHIND_RETENTION' &&
        cursor.status !== 'RESET_DETECTED' &&
        cursor.lastLedger > tip.stellarLedger
      )
  return false
}

/** The article of the tip's epoch: its key stays the same after a reset. */
async function articleOf(ctx: QueryCtx, tip: PaidTip) {
  const key = tip.onChainArticleKey ?? tip.chainArticleKey
  if (!key) return null
  for await (const article of ctx.db
    .query('chainArticles')
    .withIndex('by_article_key', (q) => q.eq('articleKey', key)))
    if (article.chainEpoch === tip.chainEpoch) return article
  return null
}

/** The newest event of `type` that names the article's split, from ledger
 * `from` on and before the tip. Null when there is none, `undefined` past the
 * limit. */
async function lastBefore(
  ctx: QueryCtx,
  type: 'splits_set' | 'article_registered',
  article: Doc<'chainArticles'>,
  tip: Doc<'chainEvents'>,
  ledgers: { from: number; to: number }
): Promise<Doc<'chainEvents'> | null | undefined> {
  let read = 0
  let last: Doc<'chainEvents'> | null = null
  for await (const event of ctx.db
    .query('chainEvents')
    .withIndex('by_type_ledger', (q) =>
      q.eq('type', type).gte('ledger', ledgers.from).lte('ledger', ledgers.to)
    )
    .order('desc')) {
    // Events of one ledger can be stored in any order: all of them are asked.
    if (last && event.ledger < last.ledger) return last
    read += 1
    if (read > SPLIT_CHANGES_READ) return undefined
    if (
      event.chainEpoch === tip.chainEpoch &&
      event.contractId === tip.contractId &&
      event.topics[1] === article.articleKey &&
      event.eventId < tip.eventId &&
      (!last || event.eventId > last.eventId)
    )
      last = event
  }
  return last
}

/** The split of `article` as it stood before `tip`; null when nothing says. */
async function splitBefore(
  ctx: QueryCtx,
  article: Doc<'chainArticles'>,
  tip: Doc<'chainEvents'>
): Promise<Split[] | null> {
  // Nothing has changed the article since the tip.
  if (article.lastEventId && article.lastEventId < tip.eventId)
    return article.splits
  const from = article.registeredLedger
  if (from === undefined) return null
  const changed = await lastBefore(ctx, 'splits_set', article, tip, {
    from,
    to: tip.ledger,
  })
  if (changed === undefined) return null
  const event =
    changed ??
    (await lastBefore(ctx, 'article_registered', article, tip, {
      from,
      to: from,
    }))
  if (!event) return null
  try {
    return splitsOf((event.data as { splits?: unknown } | null)?.splits)
  } catch (error) {
    if (error instanceof EventDecodeError) return null
    throw error
  }
}

/** The split that `tip` was paid with. `author` is the one its event names. */
export async function splitAtTip(
  ctx: QueryCtx,
  tip: PaidTip,
  author: string
): Promise<TipSplit> {
  if (tip.onChainSplitCount === 0) return { state: 'known', splits: [] }
  const event = await eventOf(ctx, tip)
  if (!event)
    return { state: (await readPast(ctx, tip)) ? 'unknown' : 'waiting' }
  // Rows from before the count was kept ask the event.
  const count =
    tip.onChainSplitCount ??
    (event.data as { split_count?: unknown } | null)?.split_count
  if (count === 0) return { state: 'known', splits: [] }
  const article = await articleOf(ctx, tip)
  const splits = article && (await splitBefore(ctx, article, event))
  if (!splits || splits.length !== count) return { state: 'unknown' }
  // The first recipient is always the author, also after an author change.
  const [first, ...others] = splits
  return {
    state: 'known',
    splits: [{ ...first!, recipient: author }, ...others],
  }
}
