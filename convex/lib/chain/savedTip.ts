/**
 * A newcomer's saved first tip (`convex/savedTips.ts`): the switch, its life,
 * and the reader's own row. The rules that end one are in `savedChecks.ts`,
 * the money kept for them in `../savedShare.ts`.
 *
 * It signs the same receipt as a held first tip (`firstTipHold.ts`): key 0,
 * seq 1, cumulative before 0. The two are otherwise separate: a hold lives
 * ten minutes and waits for a gift already asked, a saved tip lives seven
 * days and waits for the network's fee to come down.
 */
import type { Infer } from 'convex/values'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { savedEndReason } from '../../schema/savedTips'
import { isPageId } from './tipRevision'

const MINUTE_MS = 60_000
/** Days a signed tip waits, at most. */
export const SAVED_DAYS = 7
export const SAVED_LIFE_MS = SAVED_DAYS * 24 * 60 * MINUTE_MS
/** A saved tip not signed within this time ends. */
export const UNSIGNED_LIFE_MS = 10 * MINUTE_MS
/** Tips one user may save per UTC day. */
export const SAVES_PER_DAY = 5
/** No deploy and no gift is started this close to the end of a tip's life. */
export const LAST_START_MS = 15 * MINUTE_MS
/** Longer than any run: an action ends after ten minutes. */
export const RUN_MS = 12 * MINUTE_MS
/** The wait after the first try that could not finish, and the longest one. */
export const RETRY_MS = 10 * MINUTE_MS
export const RETRY_MAX_MS = 120 * MINUTE_MS

export type SavedRow = Doc<'savedTips'>
export type SavedEndReason = Infer<typeof savedEndReason>

/**
 * True when `FIRST_TIP_SAVED_ENABLED=true` on this deployment. Off by
 * default: no tip is offered to be saved, saved or sent, and every tip still
 * waiting ends unsent at the next run of the queue.
 */
export function savedTipsEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.FIRST_TIP_SAVED_ENABLED?.trim() === 'true'
}

/**
 * Whether `id` is a saved tip's request id: the page's random UUID in full,
 * alone or after the text a page puts before it. It is asked before any read:
 * whoever knows the id can end the tip (`savedTips.signedOut`), so no tip is
 * saved under an id that could be guessed.
 */
export function isSavedTipId(id: string): boolean {
  return isPageId(id)
}

/** How long a tip waits after its `tries`th try that could not finish. */
export function retryDelayMs(tries: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, tries - 1))
}

/** Whether a signed tip still waits at `now`, by its own row alone. */
export function isWaiting(
  row: Pick<SavedRow, 'status' | 'expiresAt'>,
  now: number
): boolean {
  return row.status === 'saved' && now < row.expiresAt
}

/** The user's saved tips from the newest on: at most a few days' worth. */
export function savedTipsOf(ctx: QueryCtx, userId: Id<'users'>) {
  return ctx.db
    .query('savedTips')
    .withIndex('by_user_created', (q) => q.eq('userId', userId))
    .order('desc')
    .take(SAVES_PER_DAY * 2)
}

/** The one of these, from the newest on, whose end the reader is told
 * (`savedTips.mine`): the newest that was signed. A tip that was never signed
 * is nothing the reader was told of. */
export function toldTipOf(rows: readonly SavedRow[]): SavedRow | undefined {
  return rows.find((row) => row.signedAt !== undefined)
}

/** Whether a saved tip is for this article, amount and line. */
export function isSavedChoice(
  row: Pick<SavedRow, 'articleId' | 'amountCents' | 'highlight'>,
  choice: {
    articleId: Id<'articles'>
    amountCents: number
    highlight?: { text: string; startOffset: number; endOffset: number } | null
  }
): boolean {
  return (
    row.articleId === choice.articleId &&
    row.amountCents === choice.amountCents &&
    row.highlight?.text === choice.highlight?.text &&
    row.highlight?.startOffset === choice.highlight?.startOffset &&
    row.highlight?.endOffset === choice.highlight?.endOffset
  )
}

/**
 * The user's signed tip that waits, if any: there is at most one, and it is
 * the newest (`savedTips.save` refuses while one waits).
 */
export async function waitingTipOf(
  ctx: QueryCtx,
  userId: Id<'users'>,
  now: number
): Promise<SavedRow | null> {
  return (
    (await savedTipsOf(ctx, userId)).find((row) => isWaiting(row, now)) ?? null
  )
}

/**
 * Ends a tip unsent. Its signature is deleted in the same write: from here on
 * nobody can send it, and the row only says what happened.
 */
export async function endSavedTip(
  ctx: MutationCtx,
  row: SavedRow,
  reason: SavedEndReason,
  now: number
): Promise<void> {
  if (row.status !== 'unsigned' && row.status !== 'saved') return
  await ctx.db.patch(row._id, {
    status: 'ended',
    reason,
    endedAt: now,
    signature: undefined,
    runningUntil: undefined,
    updatedAt: now,
  })
}

/** The first gift of a saved tip failed: another may be asked for it. */
export async function giftFailedForTip(
  ctx: MutationCtx,
  grant: Pick<Doc<'practiceGrants'>, '_id' | 'savedTipId'>,
  now: number
): Promise<void> {
  if (!grant.savedTipId) return
  const row = await ctx.db.get(grant.savedTipId)
  if (row?.grantId === grant._id)
    await ctx.db.patch(row._id, { grantId: undefined, updatedAt: now })
}
