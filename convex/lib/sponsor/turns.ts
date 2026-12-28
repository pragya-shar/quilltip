/**
 * Whose turn it is to send from one of Quilltip's paying accounts.
 *
 * The network takes one transaction at a time from an account: a second one
 * sent before the first is in a ledger is refused. So when several people
 * open their accounts at once, or get their gifts, the sends go one after the
 * other, in the order they were asked for, each as soon as the one before is
 * over.
 *
 * - `askTurn`, in the mutation that claims a send: with nobody else there it
 *   goes on at once. Otherwise it waits here, and its turn starts its run.
 * - `leaveTurn`, in the mutation that records how a send ended: the next one
 *   starts in the same write.
 * - A turn is over after `TURN_MS` in any case, so a send that never gets into
 *   a ledger, or a run that died, holds up nobody for longer. A watch sees to
 *   it (`sendTurns.watch`), for a turn that somebody waits behind and for one
 *   that was waited for. A run that was lost before it claimed anything gets
 *   one more turn, behind the others.
 *
 * A turn says only when something is sent, never whether it may be: the
 * claims, the caps and the checks of each send are the same without it. A
 * send that is still on its way when its turn is over may land, and is
 * recorded then. The next one can be refused for it, as it can for a send
 * that takes no turn (a balance call, an article's registration): a deploy
 * then tries again by itself (`passkeyDeploy`), a gift is asked for again.
 *
 * A change of an account's passkeys (`passkeyBackup`) takes its turn here too,
 * and its rent when nobody else wants one. Their rows look like a deploy's of
 * that account, so that the release before them can read each row after a
 * rollback: its deploy finds the account open and does nothing. What a row
 * really is says its `ref` (`backupAsk`, `rentAsk`).
 */
import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'

/**
 * How long one send can keep its account: a send that lands takes about 6 s,
 * and the node forgets a transaction that four ledgers left out.
 */
export const TURN_MS = 20_000
/** Before the next send, when the node did not queue this one: half a ledger.
 * What is in the way would stop the next one too. */
export const NOT_QUEUED_PAUSE_MS = 2_500
/** Before every other send: a person who gets back into their account. */
export const RANK_RECOVERY = 0
export const RANK_NORMAL = 1

type Turn = Doc<'sendTurns'>
type Account = Turn['account']
export type TurnAsk = Pick<Turn, 'account' | 'ref' | 'run'> & { rank?: number }

const BACKUP = 'backup:'
const RENT = 'rent:'

/** What a change of an account's passkeys asks for. One that ends a passkey
 * goes before every other send: a person who gets back into their account. */
export const backupAsk = (
  op: Pick<Doc<'passkeyBackupOps'>, '_id' | 'parentId' | 'kind'>
): TurnAsk => ({
  account: 'sponsor',
  ref: `${BACKUP}${op._id}`,
  run: { kind: 'deploy', rowId: op.parentId },
  rank:
    op.kind === 'backup_remove' || op.kind === 'backup_expire'
      ? RANK_RECOVERY
      : RANK_NORMAL,
})

/** What a payment of an account's rent asks for (`takeFreeTurn`). */
export const rentAsk = (
  rowId: Id<'passkeyCredentials'>,
  userId: Id<'users'>
): TurnAsk => ({
  account: 'sponsor',
  ref: `${RENT}${userId}`,
  run: { kind: 'deploy', rowId },
})

/** The change a row is for, if it is for one. */
const opOf = (ctx: QueryCtx, ref: string) =>
  ref.startsWith(BACKUP)
    ? ctx.db.normalizeId('passkeyBackupOps', ref.slice(BACKUP.length))
    : null

const placeOf = (ctx: QueryCtx, ref: string) =>
  ctx.db
    .query('sendTurns')
    .withIndex('by_ref', (q) => q.eq('ref', ref))
    .unique()

/** The one that has the account's turn: at most one. */
const holderOf = (ctx: QueryCtx, account: Account) =>
  ctx.db
    .query('sendTurns')
    .withIndex('by_line', (q) => q.eq('account', account).gt('heldAt', 0))
    .first()

/** The next one that waits. */
const nextOf = (ctx: QueryCtx, account: Account) =>
  ctx.db
    .query('sendTurns')
    .withIndex('by_line', (q) =>
      q.eq('account', account).eq('heldAt', undefined)
    )
    .first()

const leftOf = (place: Turn, now: number) =>
  place.heldAt === undefined ? 0 : place.heldAt + TURN_MS - now

/** Whether `ref` waits for its turn. */
export async function waitsForTurn(
  ctx: QueryCtx,
  ref: string
): Promise<boolean> {
  const place = await placeOf(ctx, ref)
  return place !== null && place.heldAt === undefined
}

async function startRun(ctx: MutationCtx, turn: Turn, inMs: number) {
  const { run } = turn
  const opId = opOf(ctx, turn.ref)
  if (opId) {
    await ctx.scheduler.runAfter(
      inMs,
      internal.passkeyBackup.followUpBackupOp,
      { opId, turn: turn.askedAt }
    )
    return
  }
  if (run.kind === 'gift') {
    await ctx.scheduler.runAfter(inMs, internal.practice.sendWhenDeployed, {
      grantId: run.grantId,
      attempt: 0,
    })
    return
  }
  await ctx.scheduler.runAfter(inMs, internal.passkeyDeploy.deploy, {
    rowId: run.rowId,
    ...(run.takeover !== undefined
      ? { takeover: run.takeover, contractId: turn.ref }
      : {}),
  })
}

/** Gives the turn to the first one that waits, if any does. */
async function startNext(ctx: MutationCtx, account: Account, pauseMs = 0) {
  const next = await nextOf(ctx, account)
  if (!next) return
  await ctx.db.patch(next._id, {
    heldAt: Date.now(),
    waited: true,
    watched: true,
  })
  await startRun(ctx, next, pauseMs)
  await ctx.scheduler.runAfter(TURN_MS, internal.sendTurns.watch, {
    turn: next._id,
  })
}

/**
 * Asks for the account's turn, for a send that is claimed in this same
 * mutation. `turn`: it has the turn, and goes on. Not: it waits, and its run
 * is started when its turn comes; nothing is claimed or sent now. Asked
 * again, by whichever run, it keeps its place and its time.
 *
 * `held` names the turn for a change of an account's passkeys, whose run can
 * end without a send and then gives the turn back (`giveBackTurn`). Whoever
 * claims has a new name for it: a run that came to nothing meanwhile cannot
 * end the turn that another run sends in.
 */
export async function askTurn(
  ctx: MutationCtx,
  ask: TurnAsk
): Promise<
  { turn: true; waited: boolean; held: number } | { turn: false; waited: true }
> {
  const now = Date.now()
  const { rank = RANK_NORMAL, ...rest } = ask
  let mine = await placeOf(ctx, ask.ref)
  if (mine && leftOf(mine, now) > 0) {
    let held = mine.askedAt
    if (opOf(ctx, mine.ref)) {
      held = Math.max(now, held + 1)
      await ctx.db.patch(mine._id, { askedAt: held })
    }
    return { turn: true, waited: mine.waited === true, held }
  }
  const holder = await holderOf(ctx, ask.account)
  const left = holder ? leftOf(holder, now) : 0
  if (holder && left <= 0) {
    // Its turn ran out with nobody behind it to watch it.
    await ctx.db.delete(holder._id)
    if (mine?._id === holder._id) mine = null
  }
  const place = { ...rest, rank, askedAt: now }
  if (left <= 0 && !(await nextOf(ctx, ask.account))) {
    await ctx.db.insert('sendTurns', { ...place, heldAt: now })
    return { turn: true, waited: false, held: now }
  }
  if (!mine) await ctx.db.insert('sendTurns', place)
  if (holder && left > 0) {
    if (!holder.watched) {
      await ctx.db.patch(holder._id, { watched: true })
      await ctx.scheduler.runAfter(left, internal.sendTurns.watch, {
        turn: holder._id,
      })
    }
  } else await startNext(ctx, ask.account)
  return { turn: false, waited: true }
}

/**
 * `ref` is over, or is not to be sent now: it leaves the line, and the next
 * one starts, after `pauseMs`, if it had the turn.
 */
export async function leaveTurn(
  ctx: MutationCtx,
  ref: string,
  pauseMs = 0
): Promise<void> {
  const place = await placeOf(ctx, ref)
  if (!place) return
  await ctx.db.delete(place._id)
  if (place.heldAt !== undefined) await startNext(ctx, place.account, pauseMs)
}

/**
 * The run of a turn ends without a send: that one turn is over, and no other.
 * Nothing changes when the turn has a new name since (`askTurn`), is over, or
 * is still to come.
 */
export async function giveBackTurn(
  ctx: MutationCtx,
  ref: string,
  held: number
): Promise<void> {
  const place = await placeOf(ctx, ref)
  if (place?.heldAt !== undefined && place.askedAt === held)
    await leaveTurn(ctx, ref)
}

/**
 * Takes the account's turn for a send that can wait for hours, and only when
 * nobody has it and nobody waits. It never stands in the line: without a turn
 * nothing is claimed or sent, and it is asked for again later.
 */
export async function takeFreeTurn(
  ctx: MutationCtx,
  { account, ref, run, rank = RANK_NORMAL }: TurnAsk
): Promise<boolean> {
  const now = Date.now()
  const holder = await holderOf(ctx, account)
  if (holder && leftOf(holder, now) > 0) return false
  // The end of a turn that somebody waits behind is its watch's.
  if (await nextOf(ctx, account)) return false
  if (holder) await ctx.db.delete(holder._id)
  await ctx.db.insert('sendTurns', {
    ...{ account, ref, run, rank },
    askedAt: now,
    heldAt: now,
  })
  return true
}

/** Whether the run of a turn claimed nothing: it was lost, and nothing else
 * may send for it any more. */
async function neverStarted(ctx: QueryCtx, { run, ref }: Turn) {
  const opId = opOf(ctx, ref)
  if (opId) {
    // `queued`: approved and paid for, and never sent.
    const op = await ctx.db.get(opId)
    return op?.open === true && op.status === 'queued'
  }
  if (run.kind === 'gift') {
    const gift = await ctx.db.get(run.grantId)
    return gift?.status === 'pending' && !gift.txHash && !gift.signClaim
  }
  const account = (await ctx.db.get(run.rowId))?.account
  if (account?.contractId !== ref) return false
  // A run that takes a stopped attempt over: that attempt still holds the
  // account, as `claimDeploy` asks of it.
  if (run.takeover !== undefined)
    return (
      account.stage === 'deploying' &&
      account.attempts === run.takeover &&
      account.waitingUntil === undefined
    )
  return (
    account.stage === 'pending' ||
    (account.stage === 'failed' && account.retrying === true)
  )
}

/** The end of a watched turn: over, if it was not left meanwhile. */
export async function endTurn(ctx: MutationCtx, turn: Turn['_id']) {
  const place = await ctx.db.get(turn)
  if (!place) return
  const { account, ref, run, rank } = place
  await ctx.db.delete(turn)
  const again = !place.again && (await neverStarted(ctx, place))
  // By kind only: nothing here names a person.
  const kind = opOf(ctx, ref)
    ? 'backup'
    : ref.startsWith(RENT)
      ? 'rent'
      : run.kind
  console.warn('[sendTurns] SEND_TURN_OVER', { kind, again })
  if (again)
    await ctx.db.insert('sendTurns', {
      ...{ account, ref, run, rank, again },
      askedAt: Date.now(),
    })
  await startNext(ctx, account)
}
