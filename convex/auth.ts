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
import type { Doc, Id } from './_generated/dataModel'
import { markWaitlistJoined } from './waitlist'
import { classifyNewAccount } from './lib/internalAccounts'
import { deliveryEmail, emailKey } from './lib/email'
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

// Sign-up refusals per lookup key (`emailKey`): only answers for an email that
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

/** The hold on one lookup key (`emailKey`), in `rateLimits`, so sign-ups
 * under two spellings of one address hold the same key. */
function claimKey(email: string) {
  return `sign-up-claim:${emailKey(email)}`
}

/**
 * The password account an email names, for every flow:
 * 1. the account stored with exactly this address (ends trimmed), if any;
 * 2. else the accounts whose lookup key is this address's key, together
 *    with the password accounts that have no key yet whose stored id has
 *    this key (stored before keys; none once `applyEmailKey` has run).
 * Exactly one account found: that one. None, or more than one (accounts
 * that differ only by case, left for a person to decide): no account, and
 * the flows treat the email as naming none. `exists` says whether any was
 * found, for sign-up, which refuses an email that names one or more.
 * Reads: one, plus at most two keyed accounts, plus the accounts not yet
 * keyed, which the data step brings to zero.
 */
async function findPasswordAccount(
  ctx: QueryCtx,
  email: string
): Promise<{ account: Doc<'authAccounts'> | null; exists: boolean }> {
  const exact = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndAccountId', (q) =>
      q.eq('provider', 'password').eq('providerAccountId', deliveryEmail(email))
    )
    .unique()
  if (exact) return { account: exact, exists: true }
  const key = emailKey(email)
  const found = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndEmailKey', (q) =>
      q.eq('provider', 'password').eq('emailKey', key)
    )
    .take(2)
  if (found.length < 2) {
    const unkeyed = ctx.db
      .query('authAccounts')
      .withIndex('providerAndEmailKey', (q) =>
        q.eq('provider', 'password').eq('emailKey', undefined)
      )
    for await (const account of unkeyed) {
      if (emailKey(account.providerAccountId) !== key) continue
      found.push(account)
      if (found.length === 2) break
    }
  }
  return {
    account: found.length === 1 ? found[0]! : null,
    exists: found.length > 0,
  }
}

/**
 * The stored id of the one password account an email names
 * (`findPasswordAccount`), or null. Sign-in, reset and reset verification
 * run with this id, so any case variant opens the account it names.
 */
export const passwordAccountId = internalQuery({
  args: { email: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { email }) =>
    (await findPasswordAccount(ctx, email)).account?.providerAccountId ?? null,
})

/**
 * Where reset mail for a stored account id goes: its user's email, the
 * address as entered. Null when no account has exactly this id. Never the
 * address someone typed to ask for the reset.
 */
export const resetDeliveryAddress = internalQuery({
  args: { accountId: v.string() },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndAccountId', (q) =>
        q.eq('provider', 'password').eq('providerAccountId', accountId)
      )
      .unique()
    if (!account) return null
    const user = await ctx.db.get(account.userId)
    return typeof user?.email === 'string' && user.email.length > 0
      ? user.email
      : null
  },
})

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
 * Before a sign-up: says whether this email names a password account
 * (`findPasswordAccount`: its exact stored id, its lookup key, or an
 * account stored before keys). An email in use is answered as such,
 * whatever the password; signing in to it goes through sign-in. Only these
 * answers are counted.
 *
 * The library creates the account in a later, separate transaction. A new
 * key is held here, in this transaction, until `endSignUp`, so a second
 * sign-up for any spelling of the address in the meantime is answered as in
 * use.
 */
export const beginSignUp = internalMutation({
  args: { email: v.string() },
  returns: v.union(v.literal('new'), v.literal('in-use'), v.literal('limited')),
  handler: async (ctx, { email }) => {
    const refuse = async () => {
      const perEmail = await consumeFixedWindow(
        ctx,
        `sign-up:${emailKey(email)}`,
        SIGN_UP_PER_EMAIL_LIMIT,
        SIGN_UP_PER_EMAIL_WINDOW_MS
      )
      return perEmail.ok ? ('in-use' as const) : ('limited' as const)
    }
    if ((await findPasswordAccount(ctx, email)).exists) return await refuse()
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

/**
 * After a sign-up, whatever its outcome: gives the account it created its
 * lookup key, then releases the hold `beginSignUp` took. The library runs
 * the user callback before it inserts the account, so the key is written
 * here, in the transaction after creation; until then the hold refuses
 * sign-ups under any spelling, and `findPasswordAccount` finds the account
 * among those not yet keyed.
 */
export const endSignUp = internalMutation({
  args: { email: v.string() },
  returns: v.null(),
  handler: async (ctx, { email }) => {
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndAccountId', (q) =>
        q.eq('provider', 'password').eq('providerAccountId', email)
      )
      .unique()
    if (account && account.emailKey === undefined)
      await ctx.db.patch(account._id, {
        emailKey: emailKey(account.providerAccountId),
      })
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
          // Sign-up stores the address as entered (ends trimmed) as the
          // account id and the user's email, through `profile`, which the
          // library calls with these params. Sign-in, reset and reset
          // verification run with the stored id of the account the email
          // names (`passwordAccountId`), so any case variant finds it.
          const typed =
            typeof given.email === 'string' ? deliveryEmail(given.email) : null
          const params =
            typed === null
              ? given
              : given.flow === 'signUp'
                ? { ...given, email: typed }
                : {
                    ...given,
                    email:
                      (await ctx.runQuery(internal.auth.passwordAccountId, {
                        email: typed,
                      })) ?? typed,
                  }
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

/** A password account stored before lookup keys, and the key it gets. */
type EmailKeyStep = {
  accountId: Id<'authAccounts'>
  storedId: string
  key: string
}

/** What `applyEmailKey` would do, read from the whole table. */
async function emailKeyPlan(ctx: QueryCtx) {
  const accounts = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndAccountId', (q) => q.eq('provider', 'password'))
    .collect()
  const byKey = new Map<string, typeof accounts>()
  for (const account of accounts) {
    const key = account.emailKey ?? emailKey(account.providerAccountId)
    byKey.set(key, [...(byKey.get(key) ?? []), account])
  }
  const key: EmailKeyStep[] = accounts
    .filter((account) => account.emailKey === undefined)
    .map((account) => ({
      accountId: account._id,
      storedId: account.providerAccountId,
      key: emailKey(account.providerAccountId),
    }))
  // Accounts whose addresses differ only by case: each may hold money,
  // articles and a handle, so a person decides. Until then each opens only
  // with its exact stored address (`findPasswordAccount`).
  const decide = [...byKey]
    .filter(([, group]) => group.length > 1)
    .map(([shared, group]) => ({
      key: shared,
      accounts: group.map((a) => ({
        accountId: a._id,
        storedId: a.providerAccountId,
      })),
    }))
  return { accounts: accounts.length, key, decide }
}

/**
 * The data step, as a dry run: which password accounts have no lookup key
 * yet and the key each would get, and which keys more than one account
 * shares (listed for a person to decide). Writes nothing.
 */
export const planEmailKeys = internalQuery({
  args: {},
  handler: async (ctx) => emailKeyPlan(ctx),
})

/**
 * Sets the lookup key of one password account stored before keys. It writes
 * `emailKey` only: never the stored id, the user's email or anything else.
 * An account that has a key, or is not a password account, is left as it is.
 * Sign-in, sign-up and reset are correct before, during and after the step
 * (`findPasswordAccount`); the step only makes their reads fewer.
 */
export const applyEmailKey = internalMutation({
  args: { accountId: v.id('authAccounts') },
  returns: v.union(v.literal('keyed'), v.literal('left')),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db.get(accountId)
    if (!account || account.provider !== 'password') return 'left'
    if (account.emailKey !== undefined) return 'left'
    await ctx.db.patch(accountId, {
      emailKey: emailKey(account.providerAccountId),
    })
    return 'keyed'
  },
})
