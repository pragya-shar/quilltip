import { ConvexError, v } from 'convex/values'
import type { Id } from '../_generated/dataModel'

/** Refusal code when an automatic write was prepared for a different account
 * than the caller signed in now. */
export const WRONG_ACCOUNT_CODE = 'WRONG_ACCOUNT'

/** Optional mutation argument naming the account an automatic write is for.
 * Omitted on deliberate presses and older clients so backends can roll out
 * before pages send it. */
export const forAccountArg = v.optional(v.string())

/**
 * First-line guard for mutations that a kept press or waiting flow starts
 * automatically: refuses with `WRONG_ACCOUNT` before rate limits, counters,
 * scheduled jobs, or reads/writes whenever `forAccount` is supplied and
 * disagrees with the authenticated caller.
 */
export function assertForAccount(
  callerId: Id<'users'>,
  forAccount: string | undefined
): void {
  if (forAccount !== undefined && forAccount !== callerId) {
    throw new ConvexError({ code: WRONG_ACCOUNT_CODE })
  }
}
