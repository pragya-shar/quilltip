/** A first gift reserves its own connection's share of the UTC day's
 * practice principal in the same transaction as the global budgets.
 * The proof never leaves the request. The grant's link to its day’s counter
 * lasts until resolution or the retry of a gift the node did not queue. */
import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  HOLD_LIFE_MS,
  firstTipHoldsEnabled,
  holdIsLive,
  liveHoldOf,
} from './chain/firstTipHold'
import { openGate, type CallerGate } from './passkey/callerGate'
import { isLocalDeployment, passkeyConfig } from './passkey/config'

export const firstGate = v.optional(
  v.object({ caller: v.string(), at: v.number(), mac: v.string() })
)

export function localDeployment(): boolean {
  try {
    return isLocalDeployment(passkeyConfig(), process.env)
  } catch {
    return false
  }
}

const DAY = 86_400_000

type Reservation = {
  gate?: CallerGate
  retryHoldId?: Id<'firstTipHolds'>
  requestId?: string
  previous?: Doc<'practiceGrants'>
  reader: string
  sessionId?: Id<'authSessions'>
  devicePublicKey?: string
  chainEpoch: string
  tabContractId: string
  day: string
}

function unavailable(): never {
  throw new ConvexError({
    code: 'PRACTICE_NOT_READY',
    message: 'Practice money is unavailable.',
  })
}

async function chargeOf(ctx: MutationCtx, grantId: Id<'practiceGrants'>) {
  return ctx.db
    .query('practiceFirstCharges')
    .withIndex('by_grant', (q) => q.eq('grantId', grantId))
    .unique()
}

/** Choose one UTC day for the connection, principal and fees together.
 * A returning browser must still prove its connection. A scheduled ask
 * has no page and must instead prove it is for the original signed hold. */
export async function firstConnection(ctx: MutationCtx, args: Reservation) {
  const now = Date.now()
  const start = Math.floor(now / DAY) * DAY
  const scheduled =
    !!args.retryHoldId && !!process.env.PASSKEY_GATE_SECRET?.trim()
  let caller: string | undefined
  if (!scheduled) {
    const gate = await openGate(
      process.env,
      args.gate,
      localDeployment(),
      now,
      'practice-first'
    )
    if (!gate.ok) unavailable()
    if (gate.caller === null) return null // Local site and backend without a secret.
    caller = gate.caller
  }

  const prior = args.previous
  const charge =
    prior?.status === 'failed' ? await chargeOf(ctx, prior._id) : null
  const holds = firstTipHoldsEnabled()
  const requestId = holds ? args.requestId : undefined
  // Only a not-queued failure leaves a charge on a failed grant. The
  // page asks for the hold and gift concurrently, so its request ID may
  // be the only link until the signed hold reaches us.
  const samePress = requestId && requestId === charge?.requestId
  const holdId = args.retryHoldId ?? charge?.retryFor
  const hold =
    holds && prior && charge && (scheduled || samePress)
      ? holdId
        ? await ctx.db.get(holdId)
        : await liveHoldOf(ctx, prior.userId, now)
      : null
  // Only the page can supply a fresh proof after its hold ends or if
  // another press owns the live hold. A scheduled retry must always
  // prove the original signed hold and use its original counter.
  const livePress =
    samePress && hold && hold.requestId === requestId && holdIsLive(hold, now)
  if (scheduled || livePress) {
    if (
      !holds ||
      !prior ||
      !charge ||
      (scheduled && args.gate) ||
      prior.indexedAt !== undefined ||
      !prior.txHash ||
      prior.day !== charge.day ||
      !hold ||
      (charge.retryFor ? charge.retryFor !== hold._id : !charge.requestId) ||
      (charge.requestId && hold.requestId !== charge.requestId) ||
      (scheduled && (hold.status !== 'held' || !hold.signature)) ||
      !holdIsLive(hold, now) ||
      hold.userId !== prior.userId ||
      hold.reader !== prior.reader ||
      hold.reader !== args.reader ||
      !hold.sessionId ||
      hold.sessionId !== prior.sessionId ||
      hold.sessionId !== args.sessionId ||
      hold.devicePublicKey !== prior.devicePublicKey?.toLowerCase() ||
      hold.devicePublicKey !== args.devicePublicKey?.toLowerCase() ||
      hold.network !== 'TESTNET' ||
      hold.chainEpoch !== args.chainEpoch ||
      hold.tabContractId !== args.tabContractId ||
      Math.abs(hold.createdAt - prior.createdAt) > HOLD_LIFE_MS
    )
      unavailable()
    const row = await ctx.db.get(charge.connectionId)
    if (!row || row.day !== prior.day) unavailable()
    await ctx.db.delete(charge._id)
    return {
      day: prior.day,
      caller: row.caller,
      requestId: hold.requestId,
      retryFor: hold._id,
    }
  }
  if (!caller || !args.gate) unavailable()
  // The site, action and mutation can straddle midnight. Ask again
  // through the site for today's proof, without failing a signed hold.
  if (
    args.gate.at < start ||
    args.gate.at >= start + DAY ||
    args.day !== new Date(now).toISOString().slice(0, 10)
  ) {
    throw new ConvexError({
      code: 'PRACTICE_PENDING',
      message: 'Checking the new practice day.',
    })
  }
  // A new browser press supersedes the old link only on commit.
  if (charge) await ctx.db.delete(charge._id)
  return { day: args.day, caller, requestId }
}

export async function reserveConnection(
  ctx: MutationCtx,
  args: {
    day: string
    caller: string
    requestId?: string
    retryFor?: Id<'firstTipHolds'>
    amount: bigint
    budget: bigint
    grantId: Id<'practiceGrants'>
  }
) {
  const { caller } = args
  const row = await ctx.db
    .query('practiceFirstConnections')
    .withIndex('by_day_caller', (q) =>
      q.eq('day', args.day).eq('caller', caller)
    )
    .unique()
  const used = BigInt(row?.reservedStroops ?? '0')
  const next = used + args.amount
  // One affordable grant still fits when the entire day's budget buys
  // fewer than four. The global checks already passed for this amount.
  if (used > BigInt(0) && next > args.budget / BigInt(4)) {
    // A held retry can still be using the previous day's counter.
    const resetAt = Date.parse(args.day) + DAY
    throw new ConvexError({
      code: 'PRACTICE_CONNECTION_LIMIT',
      message: 'This gift exceeds the practice money limit on this connection.',
      ...(resetAt > Date.now() ? { resetAt } : {}),
    })
  }
  const reservedStroops = next.toString()
  const connectionId =
    row?._id ??
    (await ctx.db.insert('practiceFirstConnections', {
      day: args.day,
      caller,
      reservedStroops,
    }))
  if (row) await ctx.db.patch(row._id, { reservedStroops })
  await ctx.db.insert('practiceFirstCharges', {
    day: args.day,
    grantId: args.grantId,
    connectionId,
    ...(args.requestId ? { requestId: args.requestId } : {}),
    ...(args.retryFor ? { retryFor: args.retryFor } : {}),
  })
}

/** Once the grant lands, or could have landed, its amount stays counted.
 * Delete the link on resolution so no reader history lives in the counter. */
export async function resolveConnection(
  ctx: MutationCtx,
  grant: Doc<'practiceGrants'>,
  outcome: 'unsent' | 'not-queued' | 'keep'
) {
  if (grant.kind !== 'session') return
  const charge = await chargeOf(ctx, grant._id)
  if (!charge) return
  if (outcome !== 'keep') {
    const row = await ctx.db.get(charge.connectionId)
    if (row) {
      // Another refunded grant may still have a hold on this counter.
      const rest = BigInt(row.reservedStroops) - BigInt(grant.amount)
      if (rest >= BigInt(0))
        await ctx.db.patch(row._id, { reservedStroops: rest.toString() })
      if (
        outcome === 'not-queued' &&
        firstTipHoldsEnabled() &&
        grant.sessionId
      ) {
        const hold = await liveHoldOf(ctx, grant.userId, Date.now())
        if (
          hold &&
          hold.sessionId === grant.sessionId &&
          hold.reader === grant.reader &&
          hold.devicePublicKey === grant.devicePublicKey?.toLowerCase() &&
          (!charge.retryFor || charge.retryFor === hold._id) &&
          (!charge.requestId || charge.requestId === hold.requestId)
        ) {
          await ctx.db.patch(charge._id, {
            retryFor: hold._id,
            requestId: hold.requestId,
          })
          return
        }
        // The matching hold may still be in flight. Never detach a link
        // already pinned to a specific hold, or attach a different press.
        if (!hold && !charge.retryFor && charge.requestId) return
      }
    }
  }
  await ctx.db.delete(charge._id)
}
