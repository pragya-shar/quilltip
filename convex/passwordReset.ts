import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction, internalMutation } from './_generated/server'
import { emailKey, normalizeEmail } from './lib/email'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { deliverResetEmail } from './lib/passwordResetEmail'

// Limits on reset requests. They apply whether or not an account exists, so
// they reveal nothing about which emails have accounts. Wrong codes are
// limited separately by Convex Auth (failed sign-in attempts per hour).
export const RESET_PER_EMAIL_LIMIT = 3
export const RESET_PER_EMAIL_WINDOW_MS = 60 * 60 * 1000
export const RESET_GLOBAL_LIMIT = 50
export const RESET_GLOBAL_WINDOW_MS = 10 * 60 * 1000

export const consumeRequest = internalMutation({
  args: { email: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    // An address is counted under its lookup key, as sign-up's refusals
    // are; anything that is not an address (by `normalizeEmail`'s shape and
    // length check, at most 254 characters) shares the one 'invalid' count.
    const email = normalizeEmail(args.email) ? emailKey(args.email) : 'invalid'
    const perEmail = await consumeFixedWindow(
      ctx,
      `password-reset:${email}`,
      RESET_PER_EMAIL_LIMIT,
      RESET_PER_EMAIL_WINDOW_MS
    )
    if (!perEmail.ok) return false
    const global = await consumeFixedWindow(
      ctx,
      'password-reset:global',
      RESET_GLOBAL_LIMIT,
      RESET_GLOBAL_WINDOW_MS
    )
    return global.ok
  },
})

/**
 * Sends a reset code to the email of the account with this stored id (the
 * address as entered), never to the address typed to ask for it. Nothing is
 * sent when no account has exactly this id.
 *
 * The job carries the stored id as `to`, the shape earlier code queued and
 * accepts (`{ to, code }`; its reset ran only for an exact stored id, so its
 * `to` is that id too). A job queued on one side of a deploy or a rollback
 * therefore runs on the other: a job that failed argument validation would
 * print its arguments, the code among them, to the deployment's log.
 * `accountId` is the same id as one earlier release of this line queued it.
 */
export const sendResetEmail = internalAction({
  args: {
    to: v.optional(v.string()),
    accountId: v.optional(v.string()),
    code: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const accountId = args.to ?? args.accountId
    if (accountId === undefined) return null
    try {
      const to = await ctx.runQuery(internal.auth.resetDeliveryAddress, {
        accountId,
      })
      if (to === null) return null
      await deliverResetEmail(to, args.code)
    } catch (error) {
      // Never log the code or the address.
      console.warn('[passwordReset] email not sent', {
        reason: error instanceof Error ? error.message : 'unknown',
      })
    }
    return null
  },
})
