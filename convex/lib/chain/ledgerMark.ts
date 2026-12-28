/**
 * The ledger clock for answers a page keeps open.
 *
 * `chainCursor` is written each minute, so each open page whose answer read
 * it was asked again each minute, for a ledger that page counts on by itself.
 * Such an answer reads the mark: a small copy, written in the same mutation
 * as the cursor, about every ten minutes. Near a moment the ledger decides (a
 * device key's end, a withdrawal's unlock) it reads the cursor, as before.
 *
 * For answers only. Whatever accepts, signs or pays reads the cursor
 * (`currentLedgerEstimate`).
 */
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { ChainEnv } from './env'
import { LEDGER_SECONDS } from './tabLedger'

/**
 * How long a mark that still tells the ledger is left alone: half a minute
 * under ten, so the tenth run of the job writes it, early or late.
 */
export const MARK_MS = 9.5 * 60_000
/** A mark this many ledgers (about 3 minutes) off is written at once. */
export const MARK_DRIFT_LEDGERS = 36
/**
 * About 25 minutes. A page is asked again at each mark, so at least once
 * between this distance and the moment itself, with room for a late job.
 */
export const NEAR_LEDGERS = 300

/** `sequence` was the network's ledger at `closedAt` (ms). */
export type LedgerView = {
  sequence: number
  closedAt: number
  /** The event job waits for an operator: keys and balances may be behind. */
  stopped: boolean
}

type Chain = Pick<ChainEnv, 'network' | 'chainEpoch'>

/** The ledger now, counted on from the last one read. */
export const countedOn = (
  view: Pick<LedgerView, 'sequence' | 'closedAt'>,
  now: number
): number =>
  view.sequence +
  Math.floor(Math.max(0, now - view.closedAt) / (LEDGER_SECONDS * 1000))

const isStopped = (status: Doc<'chainCursor'>['status']): boolean =>
  status === 'BEHIND_RETENTION' || status === 'RESET_DETECTED'

const markOf = (ctx: QueryCtx, network: Doc<'ledgerMarks'>['network']) =>
  ctx.db
    .query('ledgerMarks')
    .withIndex('by_network', (q) => q.eq('network', network))
    .first()

/**
 * Called wherever `chainCursor` is written, with the row as written. The mark
 * follows at once when the network, the stop or the ledger is not what a page
 * would count on to; else once it is `MARK_MS` old.
 */
export async function markLedger(
  ctx: MutationCtx,
  cursor: Pick<
    Doc<'chainCursor'>,
    'network' | 'chainEpoch' | 'latestLedger' | 'status' | 'updatedAt'
  >
): Promise<void> {
  const next = {
    network: cursor.network,
    chainEpoch: cursor.chainEpoch,
    latestLedger: cursor.latestLedger,
    readAt: cursor.updatedAt,
    stopped: isStopped(cursor.status),
  }
  const mark = await markOf(ctx, cursor.network)
  if (!mark) {
    await ctx.db.insert('ledgerMarks', next)
    return
  }
  const expected = countedOn(
    { sequence: mark.latestLedger, closedAt: mark.readAt },
    next.readAt
  )
  if (
    mark.chainEpoch !== next.chainEpoch ||
    mark.stopped !== next.stopped ||
    next.readAt - mark.readAt >= MARK_MS ||
    Math.abs(next.latestLedger - expected) > MARK_DRIFT_LEDGERS
  )
    await ctx.db.replace(mark._id, next)
}

/** The ledger as the cursor has it. An answer that reads it is asked again
 * each minute. Null: unknown. */
export async function cursorLedger(
  ctx: QueryCtx,
  chain: Chain
): Promise<LedgerView | null> {
  const cursor = await ctx.db
    .query('chainCursor')
    .withIndex('by_network', (q) => q.eq('network', chain.network))
    .first()
  if (!cursor || cursor.chainEpoch !== chain.chainEpoch) return null
  if (cursor.latestLedger <= 0) return null
  return {
    sequence: cursor.latestLedger,
    closedAt: cursor.updatedAt,
    stopped: isStopped(cursor.status),
  }
}

/** The ledger as the mark has it, or the cursor before the first mark. */
export async function markedLedger(
  ctx: QueryCtx,
  chain: Chain
): Promise<LedgerView | null> {
  const mark = await markOf(ctx, chain.network)
  if (!mark) return cursorLedger(ctx, chain)
  if (mark.chainEpoch !== chain.chainEpoch || mark.latestLedger <= 0)
    return null
  return {
    sequence: mark.latestLedger,
    closedAt: mark.readAt,
    stopped: mark.stopped,
  }
}

/** Whether one of `ends` (ledgers) is close, ahead or just behind. */
export function nearAnEnd(
  view: LedgerView,
  ends: readonly number[],
  now: number
): boolean {
  const ledger = countedOn(view, now)
  return ends.some((end) => Math.abs(end - ledger) <= NEAR_LEDGERS)
}
