import { ConvexError, v } from 'convex/values'
import type { Id } from '../_generated/dataModel'

/** Refusal code when a write was prepared for a different account than the
 * caller signed in now, or omits a required account name. */
export const WRONG_ACCOUNT_CODE = 'WRONG_ACCOUNT'

/** Optional mutation/action argument naming the account a write is for.
 * Kept optional in validators so older pages reach the handler and get a
 * typed ConvexError refusal instead of a raw argument validation error. */
export const forAccountArg = v.optional(v.string())

/**
 * Guard when `forAccount` is optional (e.g., updates to a row that already
 * enforces `row.authorId === callerId`): refuses with `WRONG_ACCOUNT` whenever
 * `forAccount` is supplied and disagrees with `callerId` (including `""`).
 */
export function assertForAccount(
  callerId: Id<'users'>,
  forAccount: string | undefined
): void {
  if (forAccount !== undefined && forAccount !== callerId) {
    throw new ConvexError({ code: WRONG_ACCOUNT_CODE })
  }
}

/**
 * Strict first-line guard for mutations and actions that must always carry the
 * intended account (`forAccount` stays `v.optional(v.string())` in the
 * validator so older pages reach the handler and get a typed refusal instead
 * of a raw argument validation error they might retry). Refuses before any
 * count, row, job, or send whenever `forAccount` is missing, empty, or does
 * not match `callerId`. Pass `missingCode` only when an older page needs a
 * specific typed code it already stops retrying on when `forAccount` is absent.
 */
export function requireForAccount(
  callerId: Id<'users'>,
  forAccount: string | undefined,
  missingCode: string = WRONG_ACCOUNT_CODE
): void {
  if (forAccount === undefined) {
    throw new ConvexError({ code: missingCode })
  }
  if (forAccount !== callerId) {
    throw new ConvexError({ code: WRONG_ACCOUNT_CODE })
  }
}
