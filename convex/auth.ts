import { Password } from '@convex-dev/auth/providers/Password'
import { convexAuth } from '@convex-dev/auth/server'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import { internalMutation, type MutationCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { markWaitlistJoined } from './waitlist'
import { classifyNewAccount } from './lib/internalAccounts'
import { normalizeEmail } from './lib/email'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { passwordMeetsRule } from '../lib/validations/password-rules'
import {
  RESET_UNAVAILABLE,
  ResendPasswordReset,
  passwordResetConfigured,
} from './lib/passwordResetEmail'

export const PASSWORD_RESET_RATE_LIMITED = 'PASSWORD_RESET_RATE_LIMITED'
export const PASSWORD_RESET_INVALID_CODE = 'PASSWORD_RESET_INVALID_CODE'

// Sign-up and sign-in answer with these codes. A production deployment
// replaces the text of a plain error with a generic one, so the forms read
// codes (lib/auth/authErrors.ts), never error text.
export const EMAIL_IN_USE = 'EMAIL_IN_USE'
export const INVALID_CREDENTIALS = 'INVALID_CREDENTIALS'
export const TOO_MANY_ATTEMPTS = 'TOO_MANY_ATTEMPTS'

// Sign-up answers EMAIL_IN_USE for an email that has a password account,
// whatever the password; the sheet's create form then signs in. Those
// answers are counted per email (case and spaces folded): within the count,
// each costs one password hash, as creating an account does, so both take
// the same time; past it, the answer comes without the hash. An answer for
// a new account is never counted, so no one can keep a free address from
// signing up.
export const SIGN_UP_IN_USE_PER_EMAIL = 5
export const SIGN_UP_IN_USE_WINDOW_MS = 60 * 60 * 1000

async function countInUse(ctx: MutationCtx, email: string): Promise<boolean> {
  const key = normalizeEmail(email) ?? 'invalid'
  const counted = await consumeFixedWindow(
    ctx,
    `sign-up:${key}`,
    SIGN_UP_IN_USE_PER_EMAIL,
    SIGN_UP_IN_USE_WINDOW_MS
  )
  return counted.ok
}

/**
 * Before a sign-up: whether a password account exists for this email (the
 * account id Convex Auth uses: the email exactly as given). For one that
 * does, the answer is counted, and `in-use` says the hash is within the
 * count.
 */
export const beginSignUp = internalMutation({
  args: { email: v.string() },
  returns: v.union(
    v.literal('new'),
    v.literal('in-use'),
    v.literal('in-use-uncounted')
  ),
  handler: async (ctx, { email }) => {
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndAccountId', (q) =>
        q.eq('provider', 'password').eq('providerAccountId', email)
      )
      .unique()
    if (!account) return 'new'
    return (await countInUse(ctx, email)) ? 'in-use' : 'in-use-uncounted'
  },
})

/** An account made for this email between the check and the creation:
 * counted as an in-use answer. */
export const noteSignUpInUse = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    await countInUse(ctx, email)
    return null
  },
})

/** The library's sign-in failures, as codes. */
const SIGN_IN_FAILURES: Record<string, string> = {
  InvalidAccountId: INVALID_CREDENTIALS,
  InvalidSecret: INVALID_CREDENTIALS,
  TooManyFailedAttempts: TOO_MANY_ATTEMPTS,
}

const password = Password({
  // Profile mapping for user creation
  profile(params) {
    const now = Date.now()
    const handle = `q${crypto.randomUUID().replaceAll('-', '').slice(0, 19)}`
    return {
      email: params.email as string,
      name: params.name as string,
      // Generated here, not taken from the request, so signup cannot claim
      // a handle that belongs to someone (including an earlier handle).
      // Writers choose their own handle later from their profile.
      username: handle,
      usernameLower: handle.toLowerCase(),
      createdAt: now,
      updatedAt: now,
    }
  },
  // Same rules the sign-up and reset forms show.
  validatePasswordRequirements(value) {
    if (typeof value !== 'string' || !passwordMeetsRule(value)) {
      throw new ConvexError('INVALID_PASSWORD')
    }
  },
  reset: ResendPasswordReset,
  // Email verification is not enabled yet.
})

// ConvexCredentials keeps the real authorize in `options`, which Convex Auth
// merges over the provider when it materializes it.
type CredentialsOptions = {
  authorize: NonNullable<typeof password.authorize>
  crypto?: { hashSecret: (secret: string) => Promise<string> }
}
const passwordOptions = (password as unknown as { options: CredentialsOptions })
  .options
const baseAuthorize = passwordOptions.authorize

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    {
      ...password,
      options: {
        ...passwordOptions,
        // Reset requests answer the same way for every email, so the response
        // never reveals whether an account exists.
        authorize: async (
          params: Parameters<typeof baseAuthorize>[0],
          ctx: Parameters<typeof baseAuthorize>[1]
        ) => {
          if (params.flow === 'reset-verification') {
            try {
              return await baseAuthorize(params, ctx)
            } catch (error) {
              // One answer for unknown emails, wrong, used or expired codes.
              if (error instanceof ConvexError) throw error
              throw new ConvexError(PASSWORD_RESET_INVALID_CODE)
            }
          }
          if (params.flow === 'signUp') {
            // The rule first: a password that breaks it gets the same answer
            // for every email.
            const secret = params.password
            if (typeof secret !== 'string' || !passwordMeetsRule(secret))
              throw new ConvexError('INVALID_PASSWORD')
            const email = typeof params.email === 'string' ? params.email : ''
            const state = await ctx.runMutation(internal.auth.beginSignUp, {
              email,
            })
            if (state !== 'new') {
              // An email in use: EMAIL_IN_USE, whatever the password. Within
              // the count, after one hash, as a new account costs.
              if (state === 'in-use')
                await passwordOptions.crypto?.hashSecret(secret)
              throw new ConvexError(EMAIL_IN_USE)
            }
            try {
              return await baseAuthorize(params, ctx)
            } catch (error) {
              if (error instanceof ConvexError) throw error
              // The library's own "already exists": an account was made for
              // this email after the check. Counted and coded the same way.
              if (
                error instanceof Error &&
                /already exists/.test(error.message)
              ) {
                await ctx.runMutation(internal.auth.noteSignUpInUse, { email })
                throw new ConvexError(EMAIL_IN_USE)
              }
              throw error
            }
          }
          if (params.flow === 'signIn') {
            try {
              return await baseAuthorize(params, ctx)
            } catch (error) {
              if (error instanceof ConvexError) throw error
              const code =
                error instanceof Error ? SIGN_IN_FAILURES[error.message] : null
              // One code for an unknown email and a wrong password.
              if (code) throw new ConvexError(code)
              throw error
            }
          }
          if (params.flow !== 'reset') return baseAuthorize(params, ctx)
          if (!passwordResetConfigured()) {
            throw new ConvexError(RESET_UNAVAILABLE)
          }
          const allowed: boolean = await ctx.runMutation(
            internal.passwordReset.consumeRequest,
            { email: String(params.email ?? '') }
          )
          if (!allowed) throw new ConvexError(PASSWORD_RESET_RATE_LIMITED)
          try {
            return await baseAuthorize(params, ctx)
          } catch (error) {
            // Unknown email: log, answer as usual. Delivery is scheduled
            // separately, so it cannot change this response or its timing.
            console.warn('[passwordReset] request not sent', {
              reason: error instanceof Error ? error.message : 'unknown',
            })
            return null
          }
        },
      },
    } as typeof password,
  ],
  callbacks: {
    async afterUserCreatedOrUpdated(ctx, { userId, existingUserId, profile }) {
      await afterAccountCreatedOrUpdated(ctx as unknown as MutationCtx, {
        userId: userId as Id<'users'>,
        existingUserId: (existingUserId ?? null) as Id<'users'> | null,
        email: profile.email,
      })
    },
  },
})

/**
 * Runs after Convex Auth writes an account. Only a new account is handled:
 * sign-in and password reset pass `existingUserId` and change nothing here.
 */
export async function afterAccountCreatedOrUpdated(
  ctx: MutationCtx,
  args: {
    userId: Id<'users'>
    existingUserId: Id<'users'> | null
    email: string | undefined
  }
) {
  if (args.existingUserId) return
  // A new account closes the matching waitlist entry, if any.
  await markWaitlistJoined(ctx, args.userId, args.email)
  // Internal (staff) accounts by email domain, for usage metrics.
  await classifyNewAccount(ctx, args.userId, args.email)
}
