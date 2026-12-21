import { v } from 'convex/values'
import { findPasswordAccount } from './auth'
import { internal } from './_generated/api'
import { internalAction, internalMutation } from './_generated/server'
import { emailKey, normalizeEmail } from './lib/email'
import { consumeFixedWindow, peekFixedWindow } from './lib/fixedWindowLimit'
import { deliverResetEmail } from './lib/passwordResetEmail'

// Bound unknown-address writes only. The delivery reservation uses the
// original global key so a rollout cannot grant a second mail allowance.
export const RESET_INTAKE_LIMIT = 300
export const RESET_PER_EMAIL_LIMIT = 3
export const RESET_PER_EMAIL_WINDOW_MS = 60 * 60 * 1000
export const RESET_DELIVERY_LIMIT = 50
const WINDOW_MS = 10 * 60 * 1000

export const consumeRequest = internalMutation({
  args: { email: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args): Promise<string | null> => {
    // Older stored addresses can exceed today's sign-up length limit.
    // Keep their shared fallback counter without changing lookup eligibility.
    const key = normalizeEmail(args.email) ? emailKey(args.email) : 'invalid'
    const address = [
      `password-reset:${key}`,
      RESET_PER_EMAIL_LIMIT,
      RESET_PER_EMAIL_WINDOW_MS,
    ] as const
    if (!(await peekFixedWindow(ctx, ...address)).ok) return null

    // One transaction: an unknown address cannot reserve mail, and a full
    // intake counter cannot stop delivery to an existing account.
    const { account } = await findPasswordAccount(ctx, args.email)
    if (!account || !(await ctx.db.get(account.userId))) {
      const intake = await consumeFixedWindow(
        ctx,
        'password-reset:intake',
        RESET_INTAKE_LIMIT,
        WINDOW_MS
      )
      if (intake.ok) await consumeFixedWindow(ctx, ...address)
      return null
    }

    // Reserve before asking the provider to replace a working code.
    if (!(await consumeFixedWindow(ctx, ...address)).ok) return null
    const delivery = await consumeFixedWindow(
      ctx,
      'password-reset:global',
      RESET_DELIVERY_LIMIT,
      WINDOW_MS
    )
    return delivery.ok ? account.providerAccountId : null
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
