import { Password } from '@convex-dev/auth/providers/Password'
import { convexAuth } from '@convex-dev/auth/server'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import type { Id } from './_generated/dataModel'
import { markWaitlistJoined } from './waitlist'
import { classifyNewAccount } from './lib/internalAccounts'
import { accountEmail, normalizeEmail } from './lib/email'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import { passwordMeetsRule as meetsSharedRule } from '../lib/validations/password-rules'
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
export const SIGN_UP_RATE_LIMITED = 'SIGN_UP_RATE_LIMITED'
export const INVALID_CREDENTIALS = 'INVALID_CREDENTIALS'
export const TOO_MANY_ATTEMPTS = 'TOO_MANY_ATTEMPTS'

// Sign-up refusals per normalized email: only answers for an email that
// already has an account (or is being created), never a new account's
// answer, so nobody can keep a free address from being registered. A
// refusal already says the email is in use, so its count tells nothing more.
// There is no count across all emails: it would let one caller stop every
// sign-up. A new email is bounded by what it costs: each one creates a real
// account (one hash and its writes), and the hold below covers two at once.
// Convex functions do not see the caller's address.
export const SIGN_UP_PER_EMAIL_LIMIT = 5
export const SIGN_UP_PER_EMAIL_WINDOW_MS = 60 * 60 * 1000

/** Same rules the sign-up and reset forms show, and no NUL character. */
function passwordMeetsRule(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !value.includes('\u0000') &&
    meetsSharedRule(value)
  )
}

// The library's account creation is a separate step after `beginSignUp`, so
// sign-up holds a new email until it finishes. Creation is one mutation; the
// hold only outlasts it when the action stops before it can release it.
export const SIGN_UP_CLAIM_MS = 60 * 1000

/** The hold on one account id (the email as given), in `rateLimits`. */
function claimKey(email: string) {
  return `sign-up-claim:${email}`
}

/**
 * Sign-up hands Convex Auth its password behind this prefix, which marks the
 * call as create-only. `hashSecret` removes it, so the stored hash is the
 * password's own; `verifySecret` never accepts it. So sign-up only ever
 * creates an account: for an id that already has one, the library's create
 * step (`createAccountFromCredentialsImpl` in `@convex-dev/auth`) refuses,
 * whatever the password. No password can start with the prefix, because
 * the rule refuses NUL.
 */
export const CREATE_ONLY_PREFIX = '\u0000create-only\u0000'

/** The secret sign-up passes to Convex Auth for `password`. */
export function signUpSecret(password: string): string {
  return CREATE_ONLY_PREFIX + password
}

function isCreateOnly(secret: string): boolean {
  return secret.startsWith(CREATE_ONLY_PREFIX)
}

function withoutCreateOnly(secret: string): string {
  return isCreateOnly(secret) ? secret.slice(CREATE_ONLY_PREFIX.length) : secret
}

/**
 * Before a sign-up: says whether a password account exists for this email,
 * by the account id Convex Auth uses (the email as given). An email in use
 * is answered as such, whatever the password; signing in to it goes through
 * sign-in. Only these answers are counted.
 *
 * The library creates the account in a later, separate transaction. A new
 * id is held here, in this transaction, until `endSignUp`, so a second
 * sign-up for the same id in the meantime is answered as in use.
 */
export const beginSignUp = internalMutation({
  args: { email: v.string() },
  returns: v.union(v.literal('new'), v.literal('in-use'), v.literal('limited')),
  handler: async (ctx, { email }) => {
    const refuse = async () => {
      const perEmail = await consumeFixedWindow(
        ctx,
        `sign-up:${normalizeEmail(email) ?? 'invalid'}`,
        SIGN_UP_PER_EMAIL_LIMIT,
        SIGN_UP_PER_EMAIL_WINDOW_MS
      )
      return perEmail.ok ? ('in-use' as const) : ('limited' as const)
    }
    // Exactly the stored id. Sign-up passes the email already in its account
    // form (`accountEmail`), which is how every stored id is written; ids
    // stored before that are brought to it by `applyEmailNormalization`.
    // Pinned by "an account stored in mixed case is found by its own id"
    // (scripts/beta/signup-existing-email.test.ts).
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndAccountId', (q) =>
        q.eq('provider', 'password').eq('providerAccountId', email)
      )
      .unique()
    if (account) return await refuse()
    const now = Date.now()
    const claim = await ctx.db
      .query('rateLimits')
      .withIndex('by_key', (q) => q.eq('key', claimKey(email)))
      .unique()
    if (claim && now - claim.windowStart < SIGN_UP_CLAIM_MS) {
      return await refuse()
    }
    if (claim) await ctx.db.patch(claim._id, { windowStart: now, count: 1 })
    else {
      await ctx.db.insert('rateLimits', {
        key: claimKey(email),
        windowStart: now,
        count: 1,
      })
    }
    return 'new'
  },
})

/** Releases the hold `beginSignUp` took, whatever the sign-up's outcome. */
export const endSignUp = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    const claim = await ctx.db
      .query('rateLimits')
      .withIndex('by_key', (q) => q.eq('key', claimKey(email)))
      .unique()
    if (claim) await ctx.db.delete(claim._id)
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
  // The library checks the secret sign-up gives it (`signUpSecret`): the
  // rule applies to the password behind the prefix.
  validatePasswordRequirements(value) {
    if (!passwordMeetsRule(withoutCreateOnly(value))) {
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
  crypto: {
    hashSecret: (secret: string) => Promise<string>
    verifySecret: (secret: string, hash: string) => Promise<boolean>
  }
}
const passwordOptions = (password as unknown as { options: CredentialsOptions })
  .options

/** The library's scrypt, with the create-only rule of `CREATE_ONLY_PREFIX`. */
const createOnlyCrypto: CredentialsOptions['crypto'] = {
  hashSecret: (secret) =>
    passwordOptions.crypto.hashSecret(withoutCreateOnly(secret)),
  verifySecret: async (secret, hash) =>
    isCreateOnly(secret)
      ? false
      : passwordOptions.crypto.verifySecret(secret, hash),
}
const baseAuthorize = passwordOptions.authorize

export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    {
      ...password,
      options: {
        ...passwordOptions,
        crypto: createOnlyCrypto,
        // Reset requests answer the same way for every email, so the response
        // never reveals whether an account exists.
        authorize: async (
          given: Parameters<typeof baseAuthorize>[0],
          ctx: Parameters<typeof baseAuthorize>[1]
        ) => {
          // Every flow names the account by `accountEmail`: sign-up stores it
          // so (through `profile`, which the library calls with these
          // params), and sign-in, reset and reset-verification look it up so.
          const params =
            typeof given.email === 'string'
              ? { ...given, email: accountEmail(given.email) }
              : given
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
            // for every email and does not spend the count.
            const secret = params.password
            if (!passwordMeetsRule(secret)) {
              throw new ConvexError('INVALID_PASSWORD')
            }
            const email = typeof params.email === 'string' ? params.email : ''
            const state = await ctx.runMutation(internal.auth.beginSignUp, {
              email,
            })
            if (state !== 'new') {
              // Sign-up only ever makes new accounts. Both refusals take one
              // hash, as a new account costs, so they take the same time.
              await passwordOptions.crypto.hashSecret(secret)
              throw new ConvexError(
                state === 'limited' ? SIGN_UP_RATE_LIMITED : EMAIL_IN_USE
              )
            }
            try {
              return await baseAuthorize(
                { ...params, password: signUpSecret(secret) },
                ctx
              )
            } catch (error) {
              // Only if another sign-up created the account after the hold
              // ran out (an action stopped for longer than SIGN_UP_CLAIM_MS):
              // the create-only secret (`CREATE_ONLY_PREFIX`) makes the
              // library refuse with a plain error; answer with the code.
              if (
                !(error instanceof ConvexError) &&
                error instanceof Error &&
                error.message.endsWith(' already exists')
              ) {
                throw new ConvexError(EMAIL_IN_USE)
              }
              throw error
            } finally {
              await ctx.runMutation(internal.auth.endSignUp, { email })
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

/** A password account whose stored email id is not in account form. */
type EmailRewrite = {
  accountId: Id<'authAccounts'>
  userId: Id<'users'>
  from: string
  to: string
}

/** What `applyEmailNormalization` would do, read from the whole table. */
async function emailNormalizationPlan(ctx: QueryCtx) {
  const accounts = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndAccountId', (q) => q.eq('provider', 'password'))
    .collect()
  const byForm = new Map<string, typeof accounts>()
  for (const account of accounts) {
    const form = accountEmail(account.providerAccountId)
    byForm.set(form, [...(byForm.get(form) ?? []), account])
  }
  const rewrite: EmailRewrite[] = []
  const decide: {
    to: string
    accounts: { accountId: string; from: string }[]
  }[] = []
  for (const [to, group] of byForm) {
    if (group.length > 1) {
      // Two accounts for one address: each may hold money, articles and a
      // handle, so a person decides. Nothing in the group is rewritten.
      decide.push({
        to,
        accounts: group.map((a) => ({
          accountId: a._id,
          from: a.providerAccountId,
        })),
      })
      continue
    }
    const account = group[0]!
    if (account.providerAccountId !== to)
      rewrite.push({
        accountId: account._id,
        userId: account.userId,
        from: account.providerAccountId,
        to,
      })
  }
  return { accounts: accounts.length, rewrite, decide }
}

/**
 * The email normalization, as a dry run: which password accounts would be
 * rewritten to their account form, and which addresses have more than one
 * account and are left for a person to decide. Writes nothing.
 */
export const planEmailNormalization = internalQuery({
  args: {},
  handler: async (ctx) => emailNormalizationPlan(ctx),
})

/**
 * Rewrites one account, in one transaction: its stored email id and its
 * user's email to the account form, and drops its open reset codes. Only an
 * account the plan names as a rewrite, judged again here; anything else is
 * left as it is. Sessions are keyed by user and session, not by email, so
 * a signed-in person stays signed in.
 */
export const applyEmailNormalization = internalMutation({
  args: { accountId: v.id('authAccounts') },
  returns: v.union(v.literal('rewritten'), v.literal('left')),
  handler: async (ctx, { accountId }) => {
    const plan = await emailNormalizationPlan(ctx)
    const step = plan.rewrite.find((r) => r.accountId === accountId)
    if (!step) return 'left'
    await ctx.db.patch(step.accountId, { providerAccountId: step.to })
    const user = await ctx.db.get(step.userId)
    if (
      user &&
      typeof user.email === 'string' &&
      accountEmail(user.email) === step.to
    )
      await ctx.db.patch(step.userId, { email: step.to })
    const codes = await ctx.db
      .query('authVerificationCodes')
      .withIndex('accountId', (q) => q.eq('accountId', step.accountId))
      .collect()
    for (const code of codes) await ctx.db.delete(code._id)
    return 'rewritten'
  },
})
