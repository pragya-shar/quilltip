/** A first gift reserves its own connection's share of the UTC day's
 * practice principal in the same transaction as the global budgets.
 * The proof never leaves the request. Only a pending grant needs a link
 * to its day's counter, to release a definitely unsent reservation. */
import { ConvexError, v } from 'convex/values'
import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx } from '../_generated/server'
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

export async function reserveConnection(
  ctx: MutationCtx,
  args: {
    gate?: CallerGate
    day: string
    amount: bigint
    budget: bigint
    grantId: Id<'practiceGrants'>
  }
) {
  const now = Date.now()
  const gate = await openGate(
    process.env,
    args.gate,
    localDeployment(),
    now,
    'practice-first'
  )
  // Even a valid, fresh proof cannot carry yesterday's key into today's
  // budget. Do not accept an ask whose reservation crossed midnight.
  const start = Math.floor(now / DAY) * DAY
  if (
    !gate.ok ||
    (args.gate &&
      (args.gate.at < start ||
        args.gate.at >= start + DAY ||
        args.day !== new Date(now).toISOString().slice(0, 10)))
  ) {
    throw new ConvexError({
      code: 'PRACTICE_NOT_READY',
      message: 'Practice money is unavailable.',
    })
  }
  const caller = gate.caller
  if (caller === null) return // Local site and local backend without a secret.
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
  outcome: 'unsent' | 'keep'
) {
  if (grant.kind !== 'session') return
  const charge = await ctx.db
    .query('practiceFirstCharges')
    .withIndex('by_grant', (q) => q.eq('grantId', grant._id))
    .unique()
  if (!charge) return
  if (outcome === 'unsent') {
    const row = await ctx.db.get(charge.connectionId)
    if (row) {
      const rest = BigInt(row.reservedStroops) - BigInt(grant.amount)
      if (rest === BigInt(0)) await ctx.db.delete(row._id)
      else if (rest > BigInt(0))
        await ctx.db.patch(row._id, { reservedStroops: rest.toString() })
    }
  }
  await ctx.db.delete(charge._id)
}
