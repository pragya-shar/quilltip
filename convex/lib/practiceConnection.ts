/** A first gift reserves its own connection's share of the UTC day's
 * practice principal in the same transaction as the global budgets.
 * The proof never leaves the request. The grant's link to its day’s counter
 * lasts until resolution or the retry of a gift the node did not queue. */
import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
import {
  firstTipHoldsEnabled,
  holdIsLive,
  liveHoldOf,
} from './chain/firstTipHold'
import { openGate, type CallerGate } from './passkey/callerGate'
import { isLocalDeployment, passkeyConfig } from './passkey/config'

export const firstGate = v.optional(
  v.object({ caller: v.string(), at: v.number(), mac: v.string() })
)

function localDeployment(): boolean {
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
  previous?: Doc<'practiceGrants'>
  reader: string
  sessionId?: Id<'authSessions'>
  devicePublicKey?: string
  chainEpoch: string
  tabContractId: string
  day: string
  amount: bigint
  budget: bigint
  grantId: Id<'practiceGrants'>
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

/** A scheduled ask has no browser. Only the same still-signed press
 * can use the refunded grant's counter, never a different day's share.
 * The session and its credential were checked again in reserve. */
async function retryCaller(
  ctx: MutationCtx,
  args: Reservation,
  charge: Doc<'practiceFirstCharges'> | null,
  now: number
) {
  const prior = args.previous
  if (
    !firstTipHoldsEnabled() ||
    args.gate ||
    !args.retryHoldId ||
    !prior ||
    prior.status !== 'failed' ||
    prior.indexedAt !== undefined ||
    !prior.txHash ||
    prior.day !== args.day ||
    !charge ||
    charge.retryFor !== args.retryHoldId ||
    charge.day !== args.day
  )
    unavailable()
  const hold = await ctx.db.get(args.retryHoldId)
  if (
    !hold ||
    hold.status !== 'held' ||
    !hold.signature ||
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
    hold.day !== args.day
  )
    unavailable()
  const row = await ctx.db.get(charge.connectionId)
  if (!row || row.day !== args.day) unavailable()
  return row.caller
}

export async function reserveConnection(ctx: MutationCtx, args: Reservation) {
  const now = Date.now()
  const start = Math.floor(now / DAY) * DAY
  const prior =
    args.previous?.status === 'failed'
      ? await chargeOf(ctx, args.previous._id)
      : null
  let caller: string
  if (args.retryHoldId && process.env.PASSKEY_GATE_SECRET?.trim()) {
    caller = await retryCaller(ctx, args, prior, now)
  } else {
    const gate = await openGate(
      process.env,
      args.gate,
      localDeployment(),
      now,
      'practice-first'
    )
    if (!gate.ok) unavailable()
    if (gate.caller === null) return // Local site and local backend without a secret.
    if (!args.gate || args.gate.at < start || args.gate.at >= start + DAY)
      unavailable()
    caller = gate.caller
  }
  if (args.day !== new Date(now).toISOString().slice(0, 10)) unavailable()
  // A browser retry can win this race too, with a fresh proof. Consume
  // the old link only if the new reservation commits.
  if (prior?.retryFor) await ctx.db.delete(prior._id)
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
    throw new ConvexError({
      code: 'PRACTICE_CONNECTION_LIMIT',
      message: "This connection has reached today's practice money limit.",
      resetAt: start + DAY,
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
  if (!charge || charge.retryFor) return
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
          hold.day === grant.day
        ) {
          await ctx.db.patch(charge._id, { retryFor: hold._id })
          return
        }
      }
    }
  }
  await ctx.db.delete(charge._id)
}
