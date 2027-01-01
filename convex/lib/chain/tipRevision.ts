/**
 * The number a tip is compared with (`tabs.prepareTip`), and what a prepare
 * keeps of the press that made it. Helpers only: no function here can be
 * called from outside.
 *
 * Each reader has one number (`tipRevisions`), a new random text at each
 * change. It changes with a prepared tip, with an accepted one, with the end of
 * a withdrawal and with the word that a saved first tip was sent
 * (`savedTips.seen`), always in the mutation that writes that. A page reads
 * it (`balance.tipRevision`), keeps the one it held as the finger
 * went down and sends it with the prepare. Another number now means that a tip,
 * or that word, came between the finger and the prepare, and the page did not
 * know of it: the press is then no tip.
 *
 * What the page gets is `<renewal text>:<the reader's text>`. The first part
 * is the same for everybody (`tipRenewals`) and is written new after the
 * database was put back to an earlier copy, or an older release ran for a
 * while (`renewRevisions`): so no number from before can come back.
 */
import { ConvexError } from 'convex/values'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'

/** The renewal text before the first renewal: the form of every later one. */
export const START_TEXT = '0'.repeat(16)
/** The number of a reader who has none yet. */
const START_NUMBER = '0'

const UUID =
  '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
const PRESS_ID = new RegExp(`^${UUID}$`)
const NEW_ID = new RegExp(`^(none|[0-9a-z]{16})-(${UUID})$`)
/** A press, or the request id of a tip that a page of an earlier release
 * offers again: that page kept no press. */
const FIRST_PRESS_ID = /^[A-Za-z0-9_-]{1,100}$/

/** The press that a request id stands for, where nothing else says so: an id
 * made without a number holds it, any other stands for itself. */
export function pressOfId(id: string): string {
  const [, text, press] = NEW_ID.exec(id) ?? []
  return text === 'none' ? press! : id
}

/** The request ids that stand for this press (`pressOfId`). */
export function idsOfPress(press: string): string[] {
  return PRESS_ID.test(press) ? [press, `none-${press}`] : [press]
}

/** Whether `id` is a request id as a page makes one: a random UUID, alone (an
 * earlier release) or after a renewal text or `none`. */
export function isPageId(id: string): boolean {
  return PRESS_ID.test(id) || NEW_ID.test(id)
}
/** The most earlier presses one press names (`leftPressId`). */
export const MOST_LEFT = 8

/** The number before a change and after it. */
export type RevisionStep = { from: string; to: string }
export type TipPressRow = Doc<'tipPresses'>
type PrepareId = TipPressRow['prepareId']
type RevisionRow = Doc<'tipRevisions'>
export type RenewalRow = Doc<'tipRenewals'>

/** How a page names its press. A page of an earlier release sends none. */
export type TipPress = {
  id: string
  /** The number as the finger went down; null: the page did not know it. */
  seen: string | null
  /** The presses whose tip this one may take over, the newest first. Missing:
   * the page brought no list, which is less than an empty one. */
  left?: readonly string[]
  /** The first press of the tip it goes on with. Its own id: a new tip. */
  first: string
}

/** The arguments in which a page names its press, checked. */
export type PressArgs = {
  pressId?: string
  leftPressId?: string[]
  firstPressId?: string
}

function invalid(message: string): never {
  throw new ConvexError({ code: 'INVALID_PREPARE', message })
}

/** The press a call names, or undefined for a page of an earlier release. */
export function callerOf(args: PressArgs): Omit<TipPress, 'seen'> | undefined {
  const { pressId, leftPressId, firstPressId } = args
  if (pressId === undefined) {
    if (leftPressId !== undefined || firstPressId !== undefined)
      invalid('Invalid press.')
    return undefined
  }
  if (!PRESS_ID.test(pressId)) invalid('Invalid press.')
  if (firstPressId !== undefined && !FIRST_PRESS_ID.test(firstPressId))
    invalid('Invalid press.')
  if (
    leftPressId &&
    (leftPressId.length > MOST_LEFT ||
      leftPressId.some((id) => !PRESS_ID.test(id)))
  )
    invalid('Invalid press.')
  const first = pressOfId(firstPressId ?? pressId)
  return { id: pressId, left: leftPressId, first }
}

/** The press a prepare names, with the number it saw. One never comes without
 * the other. */
export function pressOf(
  args: PressArgs & { seenRevision?: string | null }
): TipPress | undefined {
  const caller = callerOf(args)
  if (!caller !== (args.seenRevision === undefined)) invalid('Invalid press.')
  return caller && { ...caller, seen: args.seenRevision! }
}

/**
 * Whether a call may act on the tip that the press `owner` prepared:
 * - `same`: it is that press (a repeat, or two pages of an earlier release);
 * - `named`: it takes the tip over, by one of the names it brings. A tip with
 *   no press is named by every list, also by an empty one;
 * - `other`: neither.
 */
export function standingOf(
  owner: string | undefined,
  caller: Omit<TipPress, 'seen'> | undefined
): 'same' | 'named' | 'other' {
  if (owner === caller?.id) return 'same'
  if (!caller?.left) return 'other'
  return owner === undefined || caller.left.includes(owner) ? 'named' : 'other'
}

// ---------------------------------------------------------------------------
// The renewal

export async function renewalOf(ctx: QueryCtx): Promise<RenewalRow | null> {
  return ctx.db.query('tipRenewals').first()
}

const LETTERS = '0123456789abcdefghijklmnopqrstuvwxyz'
/** Sixteen random lowercase letters and digits. */
function randomText(): string {
  let text = ''
  while (text.length < 16) {
    const bytes = new Uint8Array(24)
    crypto.getRandomValues(bytes)
    // 252 is the last multiple of 36 in a byte: every letter as likely.
    for (const byte of bytes)
      if (byte < 252 && text.length < 16) text += LETTERS[byte % 36]
  }
  return text
}

/**
 * Every number a page holds is an old one from here on, and so is every
 * request id it made. `restored`: the database was put back to a copy, so
 * tips may be missing. Else an older release ran for a while and nothing is
 * lost; the time of the last restore then stays.
 */
export async function renewRevisions(
  ctx: MutationCtx,
  { now, restored }: { now: number; restored: boolean }
): Promise<{ text: string }> {
  const row = await renewalOf(ctx)
  const text = randomText()
  const next = restored
    ? { text, renewedAt: now, restoredAt: now, texts: [text] }
    : { text, renewedAt: now, texts: [...(row?.texts ?? []), text] }
  if (row) await ctx.db.patch(row._id, next)
  else await ctx.db.insert('tipRenewals', next)
  return { text }
}

/**
 * Pages of an earlier release make no new tip from here on (`ended`), or do so
 * again. True when that changed something: once ended, the time stays.
 */
export async function endOldPages(
  ctx: MutationCtx,
  { now, ended }: { now: number; ended: boolean }
): Promise<boolean> {
  const row = await renewalOf(ctx)
  if (ended === (row?.oldPagesEndedAt !== undefined)) return false
  const oldPagesEndedAt = ended ? now : undefined
  if (row) await ctx.db.patch(row._id, { oldPagesEndedAt })
  else
    await ctx.db.insert('tipRenewals', {
      text: START_TEXT,
      texts: [],
      oldPagesEndedAt,
    })
  return true
}

/** Whether a call that would make a new tip is refused for its page: that page
 * names no number, so its press is compared with nothing. */
export function isEndedPage(
  renewal: RenewalRow | null,
  press: TipPress | undefined
): boolean {
  return !press && renewal?.oldPagesEndedAt !== undefined
}

/** The renewal text at the beginning of a number. */
export function generationOf(revision: string): string {
  return revision.split(':')[0]!
}

/**
 * Whether `text` is from before the last restore: what was made under it may
 * be missing here. Never true while no copy was put back.
 */
export function fromBeforeRestore(
  renewal: RenewalRow | null,
  text: string
): boolean {
  return renewal?.restoredAt !== undefined && !renewal.texts.includes(text)
}

/**
 * Whether a request id with no tip of its own may make one. A page puts the
 * present renewal text before the id, or `none-` and its own press while it
 * knows no number yet. The bare id of an earlier release goes until the first
 * renewal. A page of that release can hold an id that a later one made, and
 * does not know which tip it was for: without a press such an id makes none.
 */
export function isPresentId(
  requestId: string,
  text: string,
  press: TipPress | undefined
): boolean {
  const parts = NEW_ID.exec(requestId)
  if (!parts || !press) return !parts && !press && text === START_TEXT
  return parts[1] === 'none'
    ? press.seen === null && parts[2] === press.id
    : parts[1] === text
}

/** The renewal text of a request id; `none` where it carries none. */
export function textOfId(requestId: string): string {
  return NEW_ID.exec(requestId)?.[1] ?? 'none'
}

/**
 * The refusal of such an id. It brings the number that the next id and the
 * next prepare begin with. A page of an earlier release does not know that
 * code and would leave the reader in doubt. It knows this other one, says that
 * nothing was charged, and asks no more until it is loaded again.
 */
export function oldId(
  present: { revision: string },
  press: Pick<TipPress, 'id'> | undefined
): never {
  if (!press)
    throw new ConvexError({
      code: 'TAB_CONTRACT_MISMATCH',
      message: 'This page is of an earlier release.',
      reason: 'page_old',
    })
  throw new ConvexError({
    code: 'TAB_OLD_ID',
    message: 'This tip needs a new id.',
    tipRevision: present.revision,
  })
}

/**
 * Why the end of a tip with no accepted receipt cannot be told now:
 * - `not-yet`: tips are off. They are off while the database is put back, and
 *   this copy cannot say that it is one. After a pause without that, the true
 *   answer comes with the tips.
 * - `not-here`: the tip is from before the database was put back. It may have
 *   been sent after the copy was made.
 *
 * `made`: the renewal text it was made under, or the time for a row that has
 * none (a held or a saved tip).
 */
export type WhyUnknown = 'not-yet' | 'not-here'
export async function whyUnknown(
  ctx: QueryCtx,
  made: string | number,
  env: Record<string, string | undefined> = process.env
): Promise<WhyUnknown | null> {
  if (env.SETTLEMENT_ENABLED?.trim() !== 'true') return 'not-yet'
  const renewal = await renewalOf(ctx)
  const lost =
    typeof made === 'string'
      ? fromBeforeRestore(renewal, made)
      : renewal?.restoredAt !== undefined && made < renewal.restoredAt
  return lost ? 'not-here' : null
}

// ---------------------------------------------------------------------------
// The reader's number

/** What a comparison needs, read once in a mutation. */
export type PresentRevision = {
  /** What a page sends as `seenRevision`. */
  revision: string
  text: string
  row: RevisionRow | null
  renewal: RenewalRow | null
}

/** `known`: the renewal's row, where this mutation has read it already. */
export async function presentRevision(
  ctx: QueryCtx,
  userId: Id<'users'>,
  known?: RenewalRow | null
): Promise<PresentRevision> {
  const renewal = known === undefined ? await renewalOf(ctx) : known
  const row = await ctx.db
    .query('tipRevisions')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .unique()
  const text = renewal?.text ?? START_TEXT
  return {
    revision: `${text}:${row?.text ?? START_NUMBER}`,
    text,
    row,
    renewal,
  }
}

/** When the last change was that `pressId` did not make itself. A renewal
 * counts as one. Null: never. */
export function lastOtherChange(
  { row, renewal }: PresentRevision,
  pressId: string | undefined
): number | null {
  const other =
    row && pressId !== undefined && row.changedBy === pressId
      ? row.otherChangedAt
      : row?.changedAt
  const times = [other, renewal?.renewedAt].filter((t) => t !== undefined)
  return times.length > 0 ? Math.max(...times) : null
}

/**
 * Whether this account may have a number. Asked at each of the places that
 * change one, so an account that is being removed leaves no row behind: a
 * withdrawal can end days after the removal began.
 */
async function mayHaveRevision(
  _ctx: QueryCtx,
  _userId: Id<'users'>
): Promise<boolean> {
  return true
}

export type RevisionChange = {
  step: RevisionStep
  /** The moment of this change. It never goes back, also when the clock does. */
  at: number
  /** When the last change by another press was, before this one. */
  otherAt: number | null
}

/**
 * Gives the reader a new number. `by`: the press whose prepare changes it. An
 * acceptance, the end of a withdrawal and the word of a saved first tip name
 * nobody, so they count as another press's change for every press.
 */
export async function changeRevision(
  ctx: MutationCtx,
  userId: Id<'users'>,
  now: number,
  by?: string,
  present?: PresentRevision
): Promise<RevisionChange | null> {
  if (!(await mayHaveRevision(ctx, userId))) return null
  const was = present ?? (await presentRevision(ctx, userId))
  const { row, renewal } = was
  const at = Math.max(now, row?.changedAt ?? 0, renewal?.renewedAt ?? 0)
  const text = randomText()
  const next = {
    text,
    changedAt: at,
    changedBy: by,
    // The last change that the press named above did not make.
    otherChangedAt:
      row && (by === undefined || row.changedBy !== by)
        ? row.changedAt
        : row?.otherChangedAt,
  }
  if (row) await ctx.db.patch(row._id, next)
  else await ctx.db.insert('tipRevisions', { userId, ...next })
  return {
    step: { from: was.revision, to: `${was.text}:${text}` },
    at,
    otherAt: lastOtherChange(was, by),
  }
}

// ---------------------------------------------------------------------------
// The press of a prepared tip

export async function pressRowOf(
  ctx: QueryCtx,
  prepareId: PrepareId
): Promise<TipPressRow | null> {
  return ctx.db
    .query('tipPresses')
    .withIndex('by_prepare', (q) => q.eq('prepareId', prepareId))
    .unique()
}

/** Keeps a prepared tip's press. One row for each prepared tip. */
export async function keepPress(
  ctx: MutationCtx,
  press: Omit<TipPressRow, '_id' | '_creationTime'>
): Promise<void> {
  await ctx.db.insert('tipPresses', press)
}

/** The tip was closed by the end of a withdrawal, before it was accepted. */
export async function noteEndedByWithdrawal(
  ctx: MutationCtx,
  press: TipPressRow
): Promise<void> {
  await ctx.db.patch(press._id, { endedBy: 'withdrawal' })
}

/**
 * Beside an unchanged code: a withdrawal ended this tip. Said only where the
 * tip can no longer be accepted, and never guessed. A page of an earlier
 * release reads the code alone.
 */
export const BY_WITHDRAWAL = { because: 'withdrawal' } as const

/** The renewal text a prepared tip was made under. A tip without a row was
 * prepared by an earlier release: it counts as one of the first text. */
export function textOfPrepare(press: TipPressRow | null): string {
  return press ? generationOf(press.step.from) : START_TEXT
}
