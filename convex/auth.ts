import {
  CREATE_ONLY_PREFIX,
  MAX_PASSWORD_TIMING_MS,
  hashNewPassword,
  passwordAction,
  preparedCrypto,
} from './lib/passwordWork'
import { ConvexCredentials } from '@convex-dev/auth/providers/ConvexCredentials'
import { Password } from '@convex-dev/auth/providers/Password'
import { convexAuth, type ConvexAuthConfig } from '@convex-dev/auth/server'
import { paginationOptsValidator } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import {
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { markWaitlistJoined } from './waitlist'
import { PASSKEY_PROVIDER, authorizePasskey } from './passkeys'
import { classifyNewAccount } from './lib/internalAccounts'
import { deliveryEmail, emailKey } from './lib/email'
import {
  guardAuthStore,
  guardSignIn,
  SIGN_UP_NAME_TOO_LONG,
  validatedSignUpEmail,
} from './lib/authUserWrites'
import {
  cleanProfileText,
  PROFILE_NAME_MAX_LENGTH,
} from '../lib/profile/profileRules'
import { consumeFixedWindow } from './lib/fixedWindowLimit'
import {
  callerSignedIn,
  liveIdentity,
  type LiveIdentity,
} from './lib/liveSession'
import { passwordMeetsRule as meetsSharedRule } from '../lib/validations/password-rules'
import {
  RESET_UNAVAILABLE,
  ResendPasswordReset,
  passwordResetConfigured,
} from './lib/passwordResetEmail'

export const PASSWORD_RESET_INVALID_CODE = 'PASSWORD_RESET_INVALID_CODE'

// Sign-up and sign-in answer with these codes. A production deployment
// replaces the text of a plain error with a generic one, so the forms read
// codes (lib/auth/authErrors.ts), never error text.
export const EMAIL_IN_USE = 'EMAIL_IN_USE'
export const SIGN_UP_RATE_LIMITED = 'SIGN_UP_RATE_LIMITED'
/** Sign-up by a caller that is signed in: no second account is made. */
export const ALREADY_SIGNED_IN = 'ALREADY_SIGNED_IN'
export {
  SIGN_UP_NAME_TOO_LONG,
  SIGN_UP_EMAIL_TOO_LONG,
  INVALID_EMAIL,
} from './lib/authUserWrites'
export const INVALID_CREDENTIALS = 'INVALID_CREDENTIALS'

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

/** Sign-up's answer while the accounts not yet keyed are more than the scan
 * may read: a refusal that says nothing about the address. */
export const ACCOUNT_LOOKUP_UNAVAILABLE = 'ACCOUNT_LOOKUP_UNAVAILABLE'

/**
 * How many password accounts with no lookup key a public flow may read to
 * find the one an email names. Accounts get keys at sign-up and from the
 * data step, so the scan reads only accounts stored before keys (and any a
 * person must decide about). Beyond the cap the flow does not guess from a
 * partial scan: sign-in and reset answer as for an email with no account,
 * sign-up answers ACCOUNT_LOOKUP_UNAVAILABLE, and an alert is logged
 * without the address.
 */
export const UNKEYED_SCAN_CAP = 1000

/** Up to `want` password accounts with no key whose stored id has `key`. */
async function unkeyedWithKey(
  ctx: QueryCtx,
  key: string,
  want: number
): Promise<{ found: Doc<'authAccounts'>[]; overCap: boolean }> {
  const found: Doc<'authAccounts'>[] = []
  let read = 0
  const unkeyed = ctx.db
    .query('authAccounts')
    .withIndex('providerAndEmailKey', (q) =>
      q.eq('provider', 'password').eq('emailKey', undefined)
    )
  for await (const account of unkeyed) {
    read += 1
    if (read > UNKEYED_SCAN_CAP) {
      console.error(
        '[auth] password accounts without a lookup key exceed the scan cap; run auth:applyEmailKey',
        { cap: UNKEYED_SCAN_CAP }
      )
      return { found, overCap: true }
    }
    if (emailKey(account.providerAccountId) !== key) continue
    found.push(account)
    if (found.length >= want) break
  }
  return { found, overCap: false }
}

/**
 * The password account an email names, for every flow:
 * 1. the account stored with exactly this address (ends trimmed), if any;
 * 2. else the accounts whose lookup key is this address's key, together
 *    with the password accounts that have no key yet whose stored id has
 *    this key (stored before keys; none once `applyEmailKey` has run,
 *    except accounts a person must decide about).
 * Exactly one account found: that one. None, or more than one (accounts
 * that differ only by case, left for a person to decide): no account, and
 * the flows treat the email as naming none. `exists` says whether any was
 * found, for sign-up, which refuses an email that names one or more.
 * `overCap`: step 2 could not read every account without a key
 * (`UNKEYED_SCAN_CAP`), so no answer is given.
 * Reads: one, plus at most two keyed accounts, plus at most
 * `UNKEYED_SCAN_CAP` accounts not yet keyed.
 */
export async function findPasswordAccount(
  ctx: QueryCtx,
  email: string
): Promise<{
  account: Doc<'authAccounts'> | null
  exists: boolean
  overCap: boolean
}> {
  const exact = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndAccountId', (q) =>
      q.eq('provider', 'password').eq('providerAccountId', deliveryEmail(email))
    )
    .unique()
  if (exact) return { account: exact, exists: true, overCap: false }
  const key = emailKey(email)
  const found = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndEmailKey', (q) =>
      q.eq('provider', 'password').eq('emailKey', key)
    )
    .take(2)
  if (found.length < 2) {
    const more = await unkeyedWithKey(ctx, key, 2 - found.length)
    if (more.overCap) return { account: null, exists: false, overCap: true }
    found.push(...more.found)
  }
  return {
    account: found.length === 1 ? found[0]! : null,
    exists: found.length > 0,
    overCap: false,
  }
}

// Actions have no database reader. Resolve their own authenticated context.
export const liveCaller = internalQuery({
  args: {},
  handler: (ctx): Promise<LiveIdentity | null> => liveIdentity(ctx, true),
})

/** Whether the caller is signed in now (`callerSignedIn`), for sign-up,
 * which runs in an action. */
export const signedInCaller = internalQuery({
  args: {},
  returns: v.boolean(),
  handler: (ctx) => callerSignedIn(ctx),
})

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
 * Use the password account's stored address for reset delivery, with its
 * ends trimmed. The account id is independent of any profile-only edit.
 * Return null if the account or its user no longer exists.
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
    if (!user) return null
    return deliveryEmail(account.providerAccountId) || null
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
export { CREATE_ONLY_PREFIX }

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
  returns: v.union(
    v.literal('new'),
    v.literal('in-use'),
    v.literal('limited'),
    v.literal('unavailable')
  ),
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
    const named = await findPasswordAccount(ctx, email)
    if (named.overCap) return 'unavailable'
    if (named.exists) return await refuse()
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
 * among those not yet keyed. Use the full stored identifier for the key
 * so a legacy account keeps its exact lookup and ambiguity behavior.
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
  TooManyFailedAttempts: INVALID_CREDENTIALS,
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

// A missed action adapter must fail closed. Never accept a prepared
// credential through the ordinary store, or run scrypt in a mutation.
const unpreparedCrypto: CredentialsOptions['crypto'] = {
  async hashSecret() {
    throw new Error('Password action required')
  },
  async verifySecret() {
    return false
  },
}
const baseAuthorize = passwordOptions.authorize

const PASSWORD_ATTEMPTS_PER_HOUR = 10

// Action logs reach the caller. Keep this line inside an internal mutation
// with no database writes and no identity, credential or result arguments.
export const passwordTiming = internalMutation({
  args: {
    kind: v.union(v.literal('hash'), v.literal('verify')),
    ms: v.number(),
  },
  returns: v.null(),
  handler: async (_ctx, { kind, ms }) => {
    if (!Number.isInteger(ms) || ms < 0 || ms > MAX_PASSWORD_TIMING_MS)
      return null
    console.info(`password-work ${kind} ${ms}ms`)
    return null
  },
})

// A server-only preview. The SDK rechecks its limiter and current secret
// atomically in the store, including concurrent failures. Mirror the pinned
// SDK's refill here to skip expensive verification while already limited.
export const passwordForCheck = internalQuery({
  args: { id: v.string(), now: v.number() },
  returns: v.union(v.string(), v.null(), v.literal(false)),
  handler: async (ctx, { id, now }) => {
    const account = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndAccountId', (q) =>
        q.eq('provider', 'password').eq('providerAccountId', id)
      )
      .unique()
    if (!account?.secret) return null
    const limit = await ctx.db
      .query('authRateLimits')
      .withIndex('identifier', (q) => q.eq('identifier', account._id))
      .unique()
    if (
      limit &&
      limit.attemptsLeft +
        (now - limit.lastAttemptTime) * (PASSWORD_ATTEMPTS_PER_HOUR / 3600000) <
        1
    )
      return false as const
    return account.secret
  },
})

const config: ConvexAuthConfig = {
  signIn: { maxFailedAttempsPerHour: PASSWORD_ATTEMPTS_PER_HOUR },
  providers: [
    {
      ...password,
      options: {
        ...passwordOptions,
        crypto: unpreparedCrypto,
        // Reset requests answer the same way for every email, so the response
        // never reveals whether an account exists.
        authorize: async (
          given: Parameters<typeof baseAuthorize>[0],
          ctx: Parameters<typeof baseAuthorize>[1]
        ) => {
          // Sign-up stores the address as entered (ends trimmed) as the
          // account id and the user's email, through `profile`, which the
          // library calls with these params. Sign-in, reset and reset
          // verification use the stored id. Reset requests resolve it only
          // after the per-address check inside consumeRequest.
          const typed =
            typeof given.email === 'string' ? deliveryEmail(given.email) : null
          if (given.flow === 'reset') {
            if (!passwordResetConfigured())
              throw new ConvexError(RESET_UNAVAILABLE)
            if (given.code !== undefined) return null
            const email: string | null = await ctx.runMutation(
              internal.passwordReset.consumeRequest,
              { email: typed ?? '' }
            )
            if (email === null) return null
            try {
              return await baseAuthorize({ ...given, email }, ctx)
            } catch {
              // Keep the request answer uniform. Action logs reach the caller.
              return null
            }
          }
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
            // Only signup adds a server prefix. Check the raw replacement
            // before the provider validates or consumes the reset code.
            if (!passwordMeetsRule(params.newPassword))
              throw new ConvexError('INVALID_PASSWORD')
            try {
              return await baseAuthorize(params, passwordAction(ctx))
            } catch (error) {
              // One answer for unknown emails, wrong, used or expired codes.
              if (error instanceof ConvexError) throw error
              throw new ConvexError(PASSWORD_RESET_INVALID_CODE)
            }
          }
          if (params.flow === 'signUp') {
            // A signed-in caller makes no second account (its sign-in would
            // replace the session it has). First, so nothing is counted.
            if (await ctx.runQuery(internal.auth.signedInCaller, {})) {
              throw new ConvexError(ALREADY_SIGNED_IN)
            }
            // An account is made only for one plain address. Refused before
            // any lookup or count, so the answer says nothing about accounts.
            const email = validatedSignUpEmail(params.email)
            // The rule first: a password that breaks it gets the same answer
            // for every email and does not spend the count.
            const secret = params.password
            if (!passwordMeetsRule(secret)) {
              throw new ConvexError('INVALID_PASSWORD')
            }
            const name =
              typeof params.name === 'string'
                ? cleanProfileText(params.name)
                : params.name
            if (
              typeof name === 'string' &&
              name.length > PROFILE_NAME_MAX_LENGTH
            ) {
              throw new ConvexError(SIGN_UP_NAME_TOO_LONG)
            }
            const state = await ctx.runMutation(internal.auth.beginSignUp, {
              email,
            })
            if (state !== 'new') {
              // Sign-up only ever makes new accounts. Both refusals take one
              // hash, as a new account costs, so they take the same time.
              await hashNewPassword(ctx, secret)
              throw new ConvexError(
                state === 'limited'
                  ? SIGN_UP_RATE_LIMITED
                  : state === 'unavailable'
                    ? ACCOUNT_LOOKUP_UNAVAILABLE
                    : EMAIL_IN_USE
              )
            }
            try {
              return await baseAuthorize(
                { ...params, name, password: signUpSecret(secret) },
                passwordAction(ctx)
              )
            } catch (error) {
              // Only if another sign-up created the account after the hold
              // ran out (an action stopped for longer than SIGN_UP_CLAIM_MS):
              // the create-only secret (`CREATE_ONLY_PREFIX`) makes the
              // library refuse. Both SDK errors include the address, even
              // when the other account has already hit its sign-in limit.
              if (
                !(error instanceof ConvexError) &&
                error instanceof Error &&
                (error.message === `Account ${email} already exists` ||
                  error.message ===
                    `Sign-up refused for existing account ${email}: too many failed attempts`)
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
              return await baseAuthorize(params, passwordAction(ctx))
            } catch (error) {
              if (error instanceof ConvexError) throw error
              const code =
                error instanceof Error ? SIGN_IN_FAILURES[error.message] : null
              // The limiter still applies. All password refusals look alike.
              if (code) throw new ConvexError(code)
              throw error
            }
          }
          return baseAuthorize(params, ctx)
        },
      },
    } as typeof password,
    // A passkey: create an account, or sign in (convex/passkeys.ts). The
    // session and its refresh are Convex Auth's own, as for a password.
    ConvexCredentials({
      id: PASSKEY_PROVIDER,
      authorize: (params, ctx) =>
        authorizePasskey(params, ctx as unknown as ActionCtx),
    }),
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
}
const {
  auth,
  signIn: sdkSignIn,
  signOut,
  store: authStore,
  isAuthenticated,
} = convexAuth(config)

// Only the server action selects this internal mutation. Bind the result
// to one invocation, never shared provider state. The SDK can log fragments
// of its secret parameter at debug level, so give it only a constant.
export const preparedStore = guardAuthStore(authStore, ({ args }) => {
  if (
    !('account' in args) ||
    args.provider !== 'password' ||
    typeof args.account.secret !== 'string'
  )
    throw new Error('Expected password operation')
  const crypto = preparedCrypto(args.account.secret)
  const { store } = convexAuth({
    ...config,
    providers: [
      {
        ...password,
        options: { ...passwordOptions, crypto },
      } as typeof password,
    ],
  })
  return {
    store,
    input: {
      args: { ...args, account: { id: args.account.id, secret: 'prepared' } },
    },
  }
})
export { auth, signOut, isAuthenticated }
export const signIn = guardSignIn(sdkSignIn)
export const store = guardAuthStore(authStore)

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

/** How many accounts one page of the dry run lists, at most. */
export const EMAIL_KEY_PLAN_PAGE = 200

/**
 * The data step, as a dry run, one page at a time (pass `continueCursor`
 * back until `isDone`). Each row is a password account: its stored address
 * (the dry run is the only part of the step that shows addresses, to the
 * operator's terminal), the key it has or would get, whether it has one,
 * and whether another account already has that key. Accounts with no key
 * come first. Two accounts with no key whose addresses differ only by case
 * show as sharing once the step has keyed them. Writes nothing.
 */
export const planEmailKeys = internalQuery({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts }) => {
    const page = await ctx.db
      .query('authAccounts')
      .withIndex('providerAndEmailKey', (q) => q.eq('provider', 'password'))
      .paginate({
        ...paginationOpts,
        numItems: Math.min(paginationOpts.numItems, EMAIL_KEY_PLAN_PAGE),
      })
    const rows = []
    for (const account of page.page) {
      const key = account.emailKey ?? emailKey(account.providerAccountId)
      rows.push({
        accountId: account._id,
        storedId: account.providerAccountId,
        key,
        keyed: account.emailKey !== undefined,
        sharesKey: (await keyedOthers(ctx, key, account._id)).length > 0,
      })
    }
    return {
      rows,
      startCursor: paginationOpts.cursor,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    }
  },
})

/** Up to one other password account that has `key` as its key. */
async function keyedOthers(
  ctx: QueryCtx,
  key: string,
  self: Id<'authAccounts'>
) {
  const keyed = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndEmailKey', (q) =>
      q.eq('provider', 'password').eq('emailKey', key)
    )
    .take(2)
  return keyed.filter((a) => a._id !== self).slice(0, 1)
}

/**
 * Sets the lookup key of one password account. It writes `emailKey` only:
 * never the stored address, the user's email or anything else, and it
 * returns no address. It reads that account and at most two accounts with
 * the same key. Answers:
 * - 'keyed': the key is set;
 * - 'shared': the key is set and another account has the same key; the two
 *   addresses differ only by case and a person decides about them. Access
 *   is the same as before: each opens with its exact address, and any
 *   other spelling names no single account (`findPasswordAccount`);
 * - 'already-keyed', 'not-password', 'missing': nothing written.
 * Running it again answers 'already-keyed'. Sign-in, sign-up and reset are
 * correct before, during and after the step; the step makes their reads
 * fewer. A legacy key uses the full stored identifier so two accounts
 * that share a prefix still resolve independently.
 */
export const applyEmailKey = internalMutation({
  args: { accountId: v.id('authAccounts') },
  returns: v.union(
    v.literal('keyed'),
    v.literal('shared'),
    v.literal('already-keyed'),
    v.literal('not-password'),
    v.literal('missing')
  ),
  handler: async (ctx, { accountId }) => {
    const account = await ctx.db.get(accountId)
    if (!account) return 'missing'
    if (account.provider !== 'password') return 'not-password'
    if (account.emailKey !== undefined) return 'already-keyed'
    const key = emailKey(account.providerAccountId)
    await ctx.db.patch(accountId, { emailKey: key })
    return (await keyedOthers(ctx, key, accountId)).length > 0
      ? 'shared'
      : 'keyed'
  },
})
