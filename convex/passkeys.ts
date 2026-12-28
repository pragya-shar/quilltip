/**
 * Passkeys: one credential that is both a way to sign in to Quilltip and the
 * only signer of the person's payment account.
 *
 * Create (signed out): `beginRegistration` issues a challenge before the tap;
 * the browser runs `navigator.credentials.create` from the tap; the client
 * calls `signIn('passkey', { flow: 'register', challengeId, response })`.
 * `authorizePasskey` (the Convex Auth provider in `convex/auth.ts`) consumes
 * the challenge, verifies the registration, and only then `createAccount`
 * writes the user, the auth account and the credential in one transaction
 * and schedules the account's deploy (`passkeyDeploy.deploy`). The address
 * is recorded as the user's verified address when that deploy is confirmed.
 *
 * Sign in: `beginSignIn`, `navigator.credentials.get` (discoverable: no
 * account named), `signIn('passkey', { flow: 'signIn', … })`.
 *
 * Add to a signed-in account: `beginAddPasskey` (a session made within the
 * last ten minutes), `create`, `addPasskey`. The challenge is bound to the
 * user and the session.
 *
 * A challenge is used once: the first attempt marks it used, whatever the
 * outcome, and a registration answer is never accepted twice. When the answer
 * to a registration is lost, the browser signs in with the passkey it just
 * made (`beginSignIn({ credentialId })`), which needs a real assertion; it
 * never registers again for that attempt. Convex runs each mutation as a
 * serializable transaction, so a credential id can belong to one user only.
 *
 * Making a passkey is closed unless the deployment sets
 * `PASSKEY_REGISTRATION=open` (`registrationOpen`): creating an account and
 * adding a passkey to an account alike. Every step that begins or completes
 * one checks it before it writes anything. Signing in with a passkey already
 * made does not. The sponsor's key and the account caps are also checked
 * before the ceremony, so a device is not left with a passkey for nothing.
 */
import { HOLD_LIFE_MS } from './lib/chain/firstTipHold'
import { checkAccountPassword } from './lib/passwordWork'
import { StrKey } from '@stellar/stellar-sdk'
import { ConvexError, v } from 'convex/values'
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { internal } from './_generated/api'
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from './_generated/server'
import type { Doc, Id } from './_generated/dataModel'
import { consumeFixedWindow, peekFixedWindow } from './lib/fixedWindowLimit'
import {
  ACCOUNTS_PER_CALLER_DAY,
  ACCOUNTS_PER_CALLER_HOUR,
  CALLER_CHALLENGE_WINDOW_MS,
  CALLER_DAY_MS,
  CALLER_WINDOW_MS,
  CHALLENGES_PER_CALLER,
  openGate,
  type CallerGate,
} from './lib/passkey/callerGate'
import { WALLET_LINKED } from './passkeyAccountStore'
import {
  callerSignedIn,
  insertSessionBinding,
  liveIdentity,
  previousSessionId,
  sessionBinding,
} from './lib/liveSession'
import { readChainEnv } from './lib/chain/env'
import { savedTipToMove } from './lib/chain/savedReader'
import { savedTipsEnabled } from './lib/chain/savedTip'
import { payoutWallet, walletNetwork } from './lib/chain/payoutWallet'
import {
  accountGeneration,
  activeSignerByCredential,
  originalCredential,
  passkeyAccountOf,
  soleSigner,
} from './lib/passkey/accountOf'
import { isStellarAddressVerified } from './lib/walletVerification'
import {
  READER_HANDLE_ALPHABET,
  READER_HANDLE_PREFIX,
  READER_HANDLE_SUFFIX_LENGTH,
  isGeneratedHandle,
  isReaderHandle,
} from '../lib/profile/handleRules'
import { findHandleOwner } from './lib/handleOwner'
import { SIGNED_OUT_CHECK_PREFIX } from './handles'
import {
  PasskeyConfigError,
  isLocalDeployment,
  originAllowed,
  passkeyConfig,
  rpIdFor,
  type PasskeyConfig,
} from './lib/passkey/config'
import {
  CHALLENGE_TTL_MS,
  COSE_ES256,
  PasskeyRefusal,
  WEBAUTHN_TIMEOUT_MS,
  checkAssertion,
  checkRegistration,
  newChallenge,
  newUserHandle,
  parseResponse,
  type VerifiedRegistration,
} from './lib/passkey/webauthn'
import { accountAddress, newAccountSalt } from './lib/passkey/account'
import {
  isCredentialId,
  issueSignInChallenge,
  openSignInChallenge,
} from './lib/passkey/signInChallenge'
import {
  PASSKEY_MESSAGES,
  isPasskeyCode,
  type PasskeyCode,
} from './lib/passkey/messages'
import { retryOnWriteConflict } from '../lib/passkey/occRetry'
import {
  FRESH_SESSION_MAX_AGE_MS,
  hasFreshSession,
  isSessionFresh,
} from './lib/freshSession'

export const PASSKEY_PROVIDER = 'passkey'
/** Convex Auth's Password provider id (`convex/auth.ts`). */
const PASSWORD_PROVIDER = 'password'
/** A session older than this must sign in again before it adds a passkey. */
export const ADD_PASSKEY_SESSION_MAX_AGE_MS = FRESH_SESSION_MAX_AGE_MS
/** Registration challenges issued to everyone together, per window. */
export const CHALLENGES_PER_WINDOW = 600
export const CHALLENGE_WINDOW_MS = 10 * 60_000
/**
 * Challenges to add a passkey, per signed-in person and window: nobody
 * else's traffic can block an add, and one person cannot fill the
 * registration window.
 */
export const ADDS_PER_USER = 10
/** New passkey accounts, all callers together (each one costs a deploy fee). */
export const ACCOUNTS_PER_HOUR = 120
export const ACCOUNTS_PER_DAY = 1000
const ACCOUNT_CAPS = [
  ['passkey-accounts:hour', ACCOUNTS_PER_HOUR, 60 * 60_000],
  ['passkey-accounts:day', ACCOUNTS_PER_DAY, 24 * 60 * 60_000],
] as const

const ACCOUNT_CALLER_PREFIX = 'passkey-accounts-caller:'

/** The account counts of one caller (`beginRegistration`'s caller key). */
function callerAccountCaps(caller: string) {
  return [
    [
      `${ACCOUNT_CALLER_PREFIX}hour:${caller}`,
      ACCOUNTS_PER_CALLER_HOUR,
      CALLER_WINDOW_MS,
    ],
    [
      `${ACCOUNT_CALLER_PREFIX}day:${caller}`,
      ACCOUNTS_PER_CALLER_DAY,
      CALLER_DAY_MS,
    ],
  ] as const
}

type Purpose = Doc<'passkeyChallenges'>['purpose']
type ErrorData = { code: string; message: string }

/**
 * Refuses with a code and its fixed sentence (`PASSKEY_MESSAGES`). The
 * second argument is the reason, for the reader of this file only.
 */
function fail(code: PasskeyCode, _reason?: string): never {
  throw new ConvexError<ErrorData>({ code, message: PASSKEY_MESSAGES[code] })
}

function knownPasskeyCode(error: unknown): PasskeyCode | null {
  const code =
    error instanceof PasskeyRefusal
      ? error.code
      : error instanceof ConvexError
        ? (error.data as { code?: unknown } | undefined)?.code
        : undefined
  return isPasskeyCode(code) ? code : null
}

/**
 * Every error leaving a public passkey function: a known code keeps its fixed
 * sentence; anything else becomes `PASSKEY_FAILED`, logged by code only.
 */
function asConvexError(error: unknown): ConvexError<ErrorData> {
  const code = knownPasskeyCode(error)
  if (code) {
    return new ConvexError<ErrorData>({ code, message: PASSKEY_MESSAGES[code] })
  }
  console.error('[passkeys] PASSKEY_FAILED')
  return new ConvexError<ErrorData>({
    code: 'PASSKEY_FAILED',
    message: PASSKEY_MESSAGES.PASSKEY_FAILED,
  })
}

function config(): PasskeyConfig {
  try {
    return passkeyConfig()
  } catch (error) {
    if (error instanceof PasskeyConfigError) {
      fail('PASSKEY_UNAVAILABLE', 'Passkeys are not set up here.')
    }
    throw error
  }
}

/** Tries before a newcomer's handle falls back to the email accounts' kind. */
const READER_HANDLE_TRIES = 8

/**
 * A newcomer's handle, free when chosen: `reader_` and five characters. It is
 * the account's username and the name the passkey is saved under, so a
 * password manager shows what You shows. Never an email or an address.
 */
async function newReaderHandle(ctx: MutationCtx): Promise<string> {
  for (let i = 0; i < READER_HANDLE_TRIES; i++) {
    const bytes = new Uint8Array(READER_HANDLE_SUFFIX_LENGTH)
    crypto.getRandomValues(bytes)
    const suffix = Array.from(
      bytes,
      (b) => READER_HANDLE_ALPHABET[b % READER_HANDLE_ALPHABET.length]
    ).join('')
    const handle = `${READER_HANDLE_PREFIX}${suffix}`
    if (!(await findHandleOwner(ctx, handle))) return handle
  }
  return `q${crypto.randomUUID().replaceAll('-', '').slice(0, 19)}`
}

const ADD_LIMIT_PREFIX = 'passkey-add:'
const CALLER_LIMIT_PREFIX = 'passkey-register:'

async function issue(
  ctx: MutationCtx,
  purpose: Purpose,
  origin: string,
  extra: {
    userHandle?: string
    username?: string
    caller?: string
    accountSalt?: string
    accountDeployer?: string
    userId?: Id<'users'>
    sessionId?: Id<'authSessions'>
  } = {}
) {
  const site = config()
  if (!originAllowed(site, origin)) {
    fail('ORIGIN_NOT_ALLOWED', 'Passkeys are not allowed on this page.')
  }
  const cfg = { ...site, rpId: rpIdFor(site, origin) }
  const limit =
    purpose === 'add' && extra.userId
      ? await consumeFixedWindow(
          ctx,
          `${ADD_LIMIT_PREFIX}${extra.userId}`,
          ADDS_PER_USER,
          CHALLENGE_WINDOW_MS
        )
      : await consumeFixedWindow(
          ctx,
          'passkey-challenge:all',
          CHALLENGES_PER_WINDOW,
          CHALLENGE_WINDOW_MS
        )
  if (!limit.ok) {
    // An add has its own window per person; the shared window is everyone's
    // traffic, never this person's tries.
    if (purpose === 'add')
      fail('RATE_LIMITED', 'Too many tries. Wait a minute.')
    fail('PASSKEY_BUSY', 'The shared challenge window is full.')
  }
  const now = Date.now()
  const challenge = newChallenge()
  const challengeId = await ctx.db.insert('passkeyChallenges', {
    purpose,
    challenge,
    origin: new URL(origin).origin,
    rpId: cfg.rpId,
    issuedAt: now,
    expiresAt: now + CHALLENGE_TTL_MS,
    ...extra,
  })
  return { cfg, challengeId, challenge, expiresAt: now + CHALLENGE_TTL_MS }
}

function creationOptions(
  cfg: PasskeyConfig,
  challenge: string,
  userHandle: string,
  name: string,
  exclude: string[]
) {
  return {
    challenge,
    rp: { id: cfg.rpId, name: cfg.rpName },
    user: { id: userHandle, name, displayName: name },
    pubKeyCredParams: [{ type: 'public-key' as const, alg: COSE_ES256 }],
    timeout: WEBAUTHN_TIMEOUT_MS,
    attestation: 'none' as const,
    authenticatorSelection: {
      residentKey: 'required' as const,
      requireResidentKey: true,
      userVerification: 'required' as const,
    },
    excludeCredentials: exclude.map((id) => ({
      id,
      type: 'public-key' as const,
    })),
  }
}

const creationOptionsValidator = v.object({
  challenge: v.string(),
  rp: v.object({ id: v.string(), name: v.string() }),
  user: v.object({ id: v.string(), name: v.string(), displayName: v.string() }),
  pubKeyCredParams: v.array(
    v.object({ type: v.literal('public-key'), alg: v.number() })
  ),
  timeout: v.number(),
  attestation: v.literal('none'),
  authenticatorSelection: v.object({
    residentKey: v.literal('required'),
    requireResidentKey: v.boolean(),
    userVerification: v.literal('required'),
  }),
  excludeCredentials: v.array(
    v.object({ id: v.string(), type: v.literal('public-key') })
  ),
})

const gateValidator = v.optional(
  v.object({ caller: v.string(), at: v.number(), mac: v.string() })
)

/**
 * The caller to count for a challenge that may make an account (a
 * registration, or an add): opens the gate the site's route signed, then,
 * for a caller, checks its accounts (when one may follow) before the sheet
 * and counts its challenges. Null on a local deployment with no secret.
 */
async function countedCaller(
  ctx: MutationCtx,
  gate: CallerGate | undefined,
  accountFollows: boolean
): Promise<string | null> {
  const opened = await openGate(
    process.env,
    gate,
    isLocalDeployment(config(), process.env),
    Date.now(),
    'passkey'
  )
  if (!opened.ok) {
    fail('PASSKEY_UNAVAILABLE', 'Passkeys are not set up here.')
  }
  if (!opened.caller) return null
  if (accountFollows) {
    // Before the sheet: a caller past its accounts is told so now, and its
    // device is not left with a passkey for nothing.
    for (const [key, max, ms] of callerAccountCaps(opened.caller)) {
      if (!(await peekFixedWindow(ctx, key, max, ms)).ok) {
        fail(
          'PASSKEY_BUSY_NETWORK',
          'Too many new accounts from this network right now.'
        )
      }
    }
  }
  const mine = await consumeFixedWindow(
    ctx,
    `${CALLER_LIMIT_PREFIX}${opened.caller}`,
    CHALLENGES_PER_CALLER,
    CALLER_CHALLENGE_WINDOW_MS
  )
  if (!mine.ok) {
    fail(
      'PASSKEY_BUSY_REQUESTS',
      'Too many passkey requests from this network right now.'
    )
  }
  return opened.caller
}

/**
 * Counts one account made for `caller`, if a caller was counted. Past the
 * count, after the sheet: a passkey was saved and its answer sent, so the
 * refusal says so (`PASSKEY_NETWORK_FULL`), unlike the one before the sheet.
 */
async function countCallerAccount(ctx: MutationCtx, caller: string | null) {
  if (!caller) return
  for (const [key, max, ms] of callerAccountCaps(caller)) {
    if (!(await consumeFixedWindow(ctx, key, max, ms)).ok) {
      fail('PASSKEY_NETWORK_FULL', 'This network made its accounts already.')
    }
  }
}

/**
 * A passkey account is made signed out only. A signed-in caller, one whose
 * session still exists (`callerSignedIn`), is refused (`ALREADY_SIGNED_IN`)
 * before anything is written or used: a new account would be a second user
 * for the same person, and its sign-in would replace the session they
 * have. Adding a passkey to the signed-in account is `beginAddPasskey` and
 * `addPasskey`, which never make a user.
 */
async function refuseSignedIn(ctx: QueryCtx) {
  if (await callerSignedIn(ctx)) {
    fail('ALREADY_SIGNED_IN', 'A passkey account is made signed out only.')
  }
}

/**
 * The finish's check, in a query the action calls: the query runs as the
 * same caller, and reads the session's row.
 */
export const refuseSignedInCaller = internalQuery({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    await refuseSignedIn(ctx)
    return null
  },
})

/**
 * Before the tap, signed out: a challenge to create a passkey account.
 * Hosted, the site's route asks for it (`app/api/passkey/registration`)
 * with a signed caller key, counted per caller (`lib/passkey/callerGate`).
 * That route asks with no session of its own, so a signed-in reader meets
 * the refusal at the finish (`authorizePasskey`), which their own browser
 * calls with their session. A caller that asks with a session is refused
 * here.
 */
export const beginRegistration = mutation({
  args: { origin: v.string(), gate: gateValidator },
  returns: v.object({
    challengeId: v.id('passkeyChallenges'),
    expiresAt: v.number(),
    options: creationOptionsValidator,
    /**
     * The address of the account this challenge makes, on this network:
     * the page makes the reader's key for it once the sign-in answers,
     * with no read in between. Chosen here, never by the caller.
     */
    account: v.object({ contractId: v.string(), network: v.string() }),
  }),
  handler: async (ctx, args) => {
    // Before anything is counted or issued: no challenge for a signed-in
    // caller, so no passkey is made for an account that would not be.
    await refuseSignedIn(ctx)
    registrationOpen()
    // Before the ceremony: when no account can be made, the device must not
    // be left with a passkey for nothing.
    const deployer = accountDeployer()
    for (const [key, max, ms] of ACCOUNT_CAPS) {
      if (!(await peekFixedWindow(ctx, key, max, ms)).ok) {
        fail('ACCOUNTS_PAUSED', 'New accounts are paused. Try again later.')
      }
    }
    // One caller cannot fill the shared window or the caps for everyone.
    const caller = await countedCaller(ctx, args.gate, true)
    // The caps are checked here and counted when the account is made, so
    // the answers in flight (a challenge lasts five minutes) can pass a cap
    // by a few accounts; each one still costs only one deploy fee.
    const userHandle = newUserHandle()
    const username = await newReaderHandle(ctx)
    // The account's address, chosen with the challenge: a new random salt
    // for each challenge, used only by the account this challenge makes.
    // Knowing it early gives nobody else anything: the sponsor is the
    // deployer, and only its key can create a contract at the address.
    const accountSalt = newAccountSalt()
    const network = readChainEnv().passphrase
    const { cfg, challengeId, challenge, expiresAt } = await issue(
      ctx,
      'register',
      args.origin,
      {
        userHandle,
        username,
        ...(caller ? { caller } : {}),
        accountSalt,
        accountDeployer: deployer,
      }
    )
    // The passkey is saved under the handle the account will have.
    // The account gets the handle; the passkey is saved as "Quilltip".
    const options = creationOptions(
      cfg,
      challenge,
      userHandle,
      PASSKEY_USER_NAME,
      []
    )
    return {
      challengeId,
      expiresAt,
      options,
      account: {
        contractId: accountAddress(accountSalt, network, deployer),
        network,
      },
    }
  },
})

/** Before the tap: a challenge to sign in with any passkey for this site. */
export const beginSignIn = mutation({
  args: {
    origin: v.string(),
    /**
     * Only this passkey (the one just made, when an account's opening had no
     * answer): the sheet offers it alone, and no other passkey signs in with
     * this challenge. Nothing is looked up, so it tells nothing about who
     * holds it.
     */
    credentialId: v.optional(v.string()),
  },
  returns: v.object({
    /** A signed token, not a stored row: nothing is written until it is used. */
    challengeId: v.string(),
    expiresAt: v.number(),
    options: v.object({
      challenge: v.string(),
      rpId: v.string(),
      timeout: v.number(),
      userVerification: v.literal('required'),
      allowCredentials: v.array(v.object({ id: v.string(), type: v.string() })),
    }),
  }),
  handler: async (_ctx, args) => {
    // No row and no shared limit: nobody else's traffic can block a sign-in.
    const cfg = config()
    if (!originAllowed(cfg, args.origin)) {
      fail('ORIGIN_NOT_ALLOWED', 'Passkeys are not allowed on this page.')
    }
    const rpId = rpIdFor(cfg, args.origin)
    const only = args.credentialId ?? null
    if (only !== null && !isCredentialId(only)) {
      fail('PASSKEY_INVALID', 'Unknown passkey step.')
    }
    let issued
    try {
      issued = await issueSignInChallenge(
        process.env,
        new URL(args.origin).origin,
        rpId,
        Date.now(),
        only
      )
    } catch (error) {
      if (error instanceof PasskeyConfigError) {
        fail('PASSKEY_UNAVAILABLE', 'Passkeys are not set up here.')
      }
      throw error
    }
    const { token: challengeId, challenge, expiresAt } = issued
    return {
      challengeId,
      expiresAt,
      options: {
        challenge,
        rpId,
        timeout: WEBAUTHN_TIMEOUT_MS,
        userVerification: 'required' as const,
        allowCredentials: only ? [{ id: only, type: 'public-key' }] : [],
      },
    }
  },
})

/**
 * The name a passkey is saved under, in the system sheet and the password
 * manager. A new account's first passkey, made before any handle exists:
 * "Quilltip". Never a generated handle, an id or an email.
 */
export const PASSKEY_USER_NAME = 'Quilltip'

/**
 * A passkey added to an account that has a handle the person chose:
 * "{handle} on Quilltip", so two passkeys for one site read apart in the
 * chooser. A generated handle is not a name: then "Quilltip".
 */
export function addedPasskeyName(user: Doc<'users'>): string {
  const handle = user.username
  return handle && !isGeneratedHandle(handle)
    ? `${handle} on ${PASSKEY_USER_NAME}`
    : PASSKEY_USER_NAME
}

/**
 * Signed in, with a fresh session: a challenge to add a passkey. Hosted, the
 * site's route asks for it (`app/api/passkey/add`) with a signed caller key,
 * counted per caller as a registration is.
 */
export const beginAddPasskey = mutation({
  args: { origin: v.string(), gate: gateValidator },
  returns: v.object({
    challengeId: v.id('passkeyChallenges'),
    expiresAt: v.number(),
    options: creationOptionsValidator,
  }),
  handler: async (ctx, args) => {
    addsOpen()
    const identity = await liveIdentity(ctx)
    if (!identity) fail('NOT_SIGNED_IN', 'Sign in first.')
    const { userId, sessionId } = identity
    // Fresh: signed in, or confirmed with the password, in the last ten
    // minutes, on this session (lib/freshSession.ts).
    if (!(await hasFreshSession(ctx, userId))) {
      fail('SIGN_IN_AGAIN', 'Sign in again to add a passkey.')
    }
    const user = await ctx.db.get(userId)
    if (!user) fail('NOT_SIGNED_IN', 'Sign in first.')
    const existing = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .first()
    if (existing) {
      fail('PASSKEY_EXISTS', 'This account already has a passkey.')
    }
    // Before anything is written or counted: no challenge for a writer whose
    // linked wallet is not verified.
    if (!(await walletAllowsAdd(ctx, userId, user))) refuseLinkedWallet()
    // Before the ceremony, as attachPasskey will need it: the sponsor's key
    // when the passkey will get a payment account.
    const accountFollows = !isStellarAddressVerified(
      user,
      readChainEnv().passphrase
    )
    if (accountFollows) {
      accountDeployer()
      for (const [key, max, ms] of ACCOUNT_CAPS) {
        if (!(await peekFixedWindow(ctx, key, max, ms)).ok) {
          fail('ACCOUNTS_PAUSED', 'New accounts are paused. Try again later.')
        }
      }
    }
    const caller = await countedCaller(ctx, args.gate, accountFollows)
    const userHandle = newUserHandle()
    const { cfg, challengeId, challenge, expiresAt } = await issue(
      ctx,
      'add',
      args.origin,
      caller
        ? { userHandle, userId, sessionId, caller }
        : { userHandle, userId, sessionId }
    )
    const options = creationOptions(
      cfg,
      challenge,
      userHandle,
      addedPasskeyName(user),
      []
    )
    return { challengeId, expiresAt, options }
  },
})

/**
 * Marks a challenge used and returns it, if it is this purpose's, unused and
 * unexpired. A challenge for adding a passkey must come from the same user
 * and session.
 */
export const consumeChallenge = internalMutation({
  args: {
    challengeId: v.string(),
    purpose: v.union(
      v.literal('register'),
      v.literal('signIn'),
      v.literal('add')
    ),
    userId: v.optional(v.id('users')),
    sessionId: v.optional(v.id('authSessions')),
  },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId('passkeyChallenges', args.challengeId)
    const row = id ? await ctx.db.get(id) : null
    const notFound = () =>
      fail('CHALLENGE_NOT_FOUND', 'Start again: that request has ended.')
    if (!row || row.purpose !== args.purpose) return notFound()
    if (
      args.purpose === 'add' &&
      (row.userId !== args.userId || row.sessionId !== args.sessionId)
    ) {
      // Another account's or another session's request reads as missing.
      return notFound()
    }
    const retrying = args.purpose === 'register' && row.outcome === 'retryable'
    if (row.usedAt !== undefined && !retrying) {
      fail('CHALLENGE_USED', 'Start again: that request was already used.')
    }
    const now = Date.now()
    if (now > row.expiresAt) {
      await ctx.db.patch(row._id, {
        usedAt: row.usedAt ?? now,
        outcome: 'expired',
      })
      fail('CHALLENGE_EXPIRED', 'Start again: that request has ended.')
    }
    await ctx.db.patch(row._id, {
      usedAt: row.usedAt ?? now,
      outcome: undefined,
    })
    return {
      challenge: row.challenge,
      origin: row.origin,
      rpId: row.rpId,
      userHandle: row.userHandle ?? null,
      username: row.username ?? null,
      caller: row.caller ?? null,
      accountSalt: row.accountSalt ?? null,
      accountDeployer: row.accountDeployer ?? null,
    }
  },
})

/**
 * Records that a registration answer this call used did not make an account
 * (internal, from `authorizePasskey`'s catch). Never overwrites an account
 * the challenge already made, nor touches an unused challenge.
 *
 * When `retryable` is true (a transient server failure in `createAccount`
 * after the passkey attestation verified, where nothing was written), marks
 * `outcome: 'retryable'` so a next press on the same page can resend the
 * exact passkey already saved on the device while the challenge lasts.
 */
export const recordRegistrationRefusal = internalMutation({
  args: {
    challengeId: v.string(),
    retryable: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId('passkeyChallenges', args.challengeId)
    const row = id ? await ctx.db.get(id) : null
    if (!row || row.purpose !== 'register' || row.usedAt === undefined) return
    if (row.outcome !== undefined) return
    await ctx.db.patch(row._id, {
      outcome: args.retryable ? 'retryable' : 'refused',
    })
  },
})

/** When to ask again about an answer that is being handled right now. */
export const LOST_OUTCOME_RETRY_MS = 10_000
/**
 * How long past a challenge's end a use that began before it may still
 * commit: Convex's `Date.now()` is wall-clock time and does not follow commit
 * order, so `none` waits this long past `expiresAt`.
 */
export const LATE_COMMIT_MARGIN_MS = 60_000

/**
 * What became of a passkey whose answer was lost, judged by this backend's
 * own records and clock, with no ceremony (a create screen whose lost passkey
 * is not on this device). A mutation that writes nothing, so it reads the
 * time on every call: a subscribed query is not run again as time passes.
 *
 * - `account`: this passkey made its account here (its row carries this
 *   challenge's user handle), or the challenge recorded one.
 * - `none`: no account came, and none can: the challenge was never used and
 *   has ended, or this backend refused the answer that used it.
 * - `wait`: it may still: the challenge has not ended, or its answer is
 *   being handled.
 * - `unknown`: no such registration challenge here (wrong, or pruned a day
 *   after it ended): never read as none.
 *
 * Asking needs the random challenge id and credential id; it tells nothing
 * else.
 */
export const lostPasskeyOutcome = mutation({
  args: { challengeId: v.string(), credentialId: v.string() },
  returns: v.union(
    v.object({ outcome: v.literal('account') }),
    v.object({ outcome: v.literal('none') }),
    v.object({ outcome: v.literal('wait'), retryInMs: v.number() }),
    v.object({ outcome: v.literal('unknown') })
  ),
  handler: async (ctx, args) => {
    if (!isCredentialId(args.credentialId)) {
      fail('PASSKEY_INVALID', 'Not a credential id.')
    }
    const id = ctx.db.normalizeId('passkeyChallenges', args.challengeId)
    const row = id ? await ctx.db.get(id) : null
    if (!row || row.purpose !== 'register' || !row.userHandle) {
      return { outcome: 'unknown' as const }
    }
    const credential = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_credential', (q) =>
        q.eq('credentialId', args.credentialId)
      )
      .first()
    // Only the passkey this challenge made: its user handle came from it.
    if (credential && credential.userHandle === row.userHandle) {
      return { outcome: 'account' as const }
    }
    if (row.outcome === 'account') return { outcome: 'account' as const }
    const now = Date.now()
    if (row.usedAt === undefined) {
      // consumeChallenge takes no answer after expiresAt, but by the time of
      // its own transaction: wall-clock time does not follow commit order, so
      // a use that began just before the end can commit after this read.
      // None only once that margin has passed too.
      const settled = row.expiresAt + LATE_COMMIT_MARGIN_MS
      if (now > settled) return { outcome: 'none' as const }
      return { outcome: 'wait' as const, retryInMs: settled - now + 1_000 }
    }
    if (row.outcome === 'refused') return { outcome: 'none' as const }
    if (row.outcome === 'retryable') {
      const settled = row.expiresAt + LATE_COMMIT_MARGIN_MS
      if (now > settled) return { outcome: 'none' as const }
      return { outcome: 'wait' as const, retryInMs: settled - now + 1_000 }
    }
    return { outcome: 'wait' as const, retryInMs: LOST_OUTCOME_RETRY_MS }
  },
})

const verifiedValidator = v.object({
  credentialId: v.string(),
  publicKey: v.string(),
  publicKeyRaw: v.string(),
  counter: v.number(),
  transports: v.optional(v.array(v.string())),
  backupEligible: v.boolean(),
  backedUp: v.boolean(),
  aaguid: v.string(),
})

/**
 * The switch for making passkeys here, closed by default: open only when the
 * deployment sets `PASSKEY_REGISTRATION=open`, exactly. Closed, every step
 * that begins or completes a registration, or adds a passkey to an account,
 * refuses with `PASSKEY_UNAVAILABLE` before it writes anything.
 *
 * Closing it stops new passkeys only. The deploy of an account whose
 * passkey was made while it was open goes on (`passkeyDeploy`, retries and
 * the sweep): that person already holds the passkey and its address, and
 * stopping the deploy would leave an account that signs in but never opens.
 */
export function registrationOpen(
  env: Record<string, string | undefined> = process.env
) {
  if (!isRegistrationOpen(env)) {
    fail('PASSKEY_UNAVAILABLE', 'Passkeys are not set up here.')
  }
}

/** The same switch as `registrationOpen`, as a value. */
export function isRegistrationOpen(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.PASSKEY_REGISTRATION === 'open'
}

/**
 * Whether passkeys can be made here, for the sign-in screen's order: open,
 * the passkey leads; closed, the email form leads and the passkey stays as a
 * quiet way in for people who already have one. Public, like the switch's
 * effect: a closed switch already answers every registration with
 * `PASSKEY_UNAVAILABLE`. Open says only that the switch is on: a
 * registration can still be refused (no sponsor key, new accounts paused,
 * the caller's limit).
 */
export const registrationIsOpen = query({
  args: {},
  returns: v.boolean(),
  handler: async () => isRegistrationOpen(),
})

/**
 * The switch for adding a passkey to an account that has a password, closed
 * by default: open only when the deployment also sets `PASSKEY_ADD=open`,
 * exactly. An add is not behind the caller gate (it is a signed-in step,
 * and the gate's route knows no session), so while it is closed a password
 * sign-up cannot be turned into a passkey account the sponsor pays for.
 * Opened, an add that makes an account counts against the same caps.
 */
export function addsOpen(
  env: Record<string, string | undefined> = process.env
) {
  registrationOpen(env)
  if (env.PASSKEY_ADD !== 'open') {
    fail('PASSKEY_UNAVAILABLE', 'Adding a passkey is not open here.')
  }
}

/**
 * The wallet rule for adding a passkey, read from the server's own record
 * (lib/chain/payoutWallet.ts), with the network identity only: the payment
 * settings are read where the base reads them. No linked wallet: the
 * passkey gets a payment account. A verified wallet: the passkey signs in
 * only. A linked wallet that is not verified, classic and held by this user
 * alone on this network: refused, with one code for every cause, so no
 * second payout path is made beside it.
 *
 * Checked before the challenge (`beginAddPasskey`), before the finish uses
 * it (`addPasskey`, through `addProof`), and in the transaction that writes
 * the credential (`attachPasskey`): the wallet can change between them.
 */
async function walletAllowsAdd(
  ctx: QueryCtx,
  userId: Id<'users'>,
  user: Doc<'users'> | null
): Promise<boolean> {
  const wallet = await payoutWallet(ctx, userId, user, walletNetwork())
  return wallet.ok || wallet.cause === 'missing'
}

function refuseLinkedWallet(): never {
  return fail('WALLET_NOT_VERIFIED', 'The linked wallet is not verified.')
}

/**
 * The sponsor's public key: the deployer of new passkey accounts, so part of
 * their address. Without it no account can be made here.
 */
function accountDeployer(): string {
  const key = process.env.SPONSOR_PUBLIC_KEY?.trim() ?? ''
  if (!StrKey.isValidEd25519PublicKey(key)) {
    fail('PASSKEY_UNAVAILABLE', 'No sponsor key to create accounts with.')
  }
  return key
}

/**
 * The account address's salt: 32 random bytes (`newAccountSalt`), chosen
 * by the server: with a new account's registration challenge, or by the
 * action that verified an added passkey. The sponsor is the deployer and
 * its key is private, so an address known before the deploy cannot be
 * taken by anyone else.
 */
const saltValidator = v.string()
function checkSalt(salt: string) {
  if (!/^[0-9a-f]{64}$/.test(salt) || /^0+$/.test(salt)) {
    fail('PASSKEY_INVALID', 'Unknown passkey step.')
  }
}

async function refuseKnownCredential(ctx: MutationCtx, credentialId: string) {
  const known = await ctx.db
    .query('passkeyCredentials')
    .withIndex('by_credential', (q) => q.eq('credentialId', credentialId))
    .first()
  const knownSigner = await ctx.db
    .query('passkeySigners')
    .withIndex('by_credential', (q) => q.eq('credentialId', credentialId))
    .first()
  const account = await ctx.db
    .query('authAccounts')
    .withIndex('providerAndAccountId', (q) =>
      q.eq('provider', PASSKEY_PROVIDER).eq('providerAccountId', credentialId)
    )
    .first()
  if (known || knownSigner || account) {
    fail('CREDENTIAL_IN_USE', 'That passkey is already in use.')
  }
}

/** Counts one new account against the caps for everyone. */
async function countAccount(ctx: MutationCtx) {
  for (const [key, max, ms] of ACCOUNT_CAPS) {
    const limit = await consumeFixedWindow(ctx, key, max, ms)
    if (!limit.ok) {
      fail('ACCOUNTS_PAUSED', 'New accounts are paused. Try again later.')
    }
  }
}

/** Callers check `registrationOpen()` first (createAccount, attachPasskey). */
async function insertCredential(
  ctx: MutationCtx,
  userId: Id<'users'>,
  verified: VerifiedRegistration,
  userHandle: string,
  rpId: string,
  salt: string | null,
  /** The deployer chosen with the salt; the sponsor's key now if none. */
  saltDeployer?: string
) {
  const now = Date.now()
  const network = readChainEnv().passphrase
  // The sponsor creates the account, so its key is part of the address.
  const deployer = salt ? (saltDeployer ?? accountDeployer()) : ''
  await ctx.db.insert('authAccounts', {
    userId,
    provider: PASSKEY_PROVIDER,
    providerAccountId: verified.credentialId,
  })
  const rowId = await ctx.db.insert('passkeyCredentials', {
    userId,
    credentialId: verified.credentialId,
    publicKey: verified.publicKey,
    publicKeyRaw: verified.publicKeyRaw,
    userHandle,
    rpId,
    counter: verified.counter,
    transports: verified.transports,
    backupEligible: verified.backupEligible,
    backedUp: verified.backedUp,
    aaguid: verified.aaguid,
    account: salt
      ? {
          contractId: accountAddress(salt, network, deployer),
          salt,
          deployer,
          network,
          stage: 'pending',
          attempts: 0,
          updatedAt: now,
        }
      : null,
    createdAt: now,
    lastUsedAt: now,
  })
  if (salt) {
    // The first attempt only: when the first grant has claimed it already
    // (`practice.grantFirst`), this run does nothing, whatever its outcome.
    await ctx.scheduler.runAfter(0, internal.passkeyDeploy.deploy, {
      rowId,
      firstOnly: true,
    })
  }
  return rowId
}

type BoundSession = { userId: Id<'users'>; sessionId: Id<'authSessions'> }

// Nested mutation, in the same transaction as the verified ceremony.
// Omit sessionId here so the SDK replaces the caller's session and its
// refresh rows. The provider passes this new ID back for minting only.
async function bindSession(
  ctx: MutationCtx,
  rowId: Id<'passkeyCredentials'>,
  credentialId?: string
): Promise<BoundSession> {
  const row = await ctx.db.get(rowId)
  if (!row || (await originalCredential(ctx, row.userId))?._id !== rowId)
    fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
  const activeCredId = credentialId ?? row.credentialId
  const activeSigner = await activeSignerByCredential(ctx, row, activeCredId)
  if (!activeSigner)
    fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
  const userId = row.userId
  const previous = await previousSessionId(ctx)
  // Read before the SDK deletes the session it was saved in.
  const saved = savedTipsEnabled()
    ? await savedTipToMove(ctx, {
        userId,
        previous,
        credentialId: activeCredId,
        now: Date.now(),
      })
    : null
  const created: unknown = await ctx.runMutation(internal.auth.store, {
    args: { type: 'signIn', userId, generateTokens: false },
  })
  if (
    !created ||
    typeof created !== 'object' ||
    !('sessionId' in created) ||
    typeof created.sessionId !== 'string'
  )
    throw new ConvexError('SIGN_IN_AGAIN')
  const sessionId = ctx.db.normalizeId('authSessions', created.sessionId)
  if (!sessionId || (previous && (await ctx.db.get(previous))))
    throw new ConvexError('SIGN_IN_AGAIN')
  const session = await ctx.db.get(sessionId)
  if (session?.userId !== userId) throw new ConvexError('SIGN_IN_AGAIN')
  const bindingId = await insertSessionBinding(ctx, {
    parentId: row._id,
    credentialId: activeCredId,
    generation: accountGeneration(row),
    sessionId,
    userId,
    verifiedAt: row.lastUsedAt,
    expiresAt: session.expirationTime,
  })
  // The same reader confirmed with the same passkey in the same browser, and
  // was never signed out: the saved first tip goes on under the new session.
  if (saved) await ctx.db.patch(saved._id, { sessionId, updatedAt: Date.now() })
  await ctx.db.insert('passkeySessionIssuances', {
    sessionId,
    bindingId,
    expiresAt: Math.min(session.expirationTime, Date.now() + 60_000),
  })
  return { userId, sessionId }
}

/** Writes a new passkey account. Refuses a credential id already known. */
export const createAccount = internalMutation({
  args: {
    verified: verifiedValidator,
    userHandle: v.string(),
    /** The handle the passkey was saved under (`beginRegistration`). */
    username: v.union(v.string(), v.null()),
    /** The caller key the challenge was issued to, if one was counted. */
    caller: v.union(v.string(), v.null()),
    /** The registration challenge the answer used: its outcome is recorded. */
    challengeId: v.string(),
    rpId: v.string(),
    salt: saltValidator,
    /** The deployer chosen with the salt (the registration challenge). */
    deployer: v.optional(v.string()),
    /**
     * The address the page was given with the challenge, if it sent one:
     * an answer naming another address makes no account.
     */
    address: v.optional(v.string()),
  },
  returns: v.object({ userId: v.id('users'), sessionId: v.id('authSessions') }),
  handler: async (ctx, args) => {
    registrationOpen()
    checkSalt(args.salt)
    if (
      args.deployer !== undefined &&
      !StrKey.isValidEd25519PublicKey(args.deployer)
    ) {
      fail('PASSKEY_INVALID', 'Unknown passkey step.')
    }
    // The server decides the address; the page's copy must be the same.
    if (
      args.address !== undefined &&
      args.address !==
        accountAddress(
          args.salt,
          readChainEnv().passphrase,
          args.deployer ?? accountDeployer()
        )
    ) {
      fail('PASSKEY_INVALID', 'The answer names another account.')
    }
    // A registration challenge makes at most one account, even across retries.
    const used = ctx.db.normalizeId('passkeyChallenges', args.challengeId)
    const challengeDoc = used ? await ctx.db.get(used) : null
    if (challengeDoc?.outcome === 'account') {
      fail('CHALLENGE_USED', 'Start again: that request was already used.')
    }
    // A credential id already known, under any key, is never registered
    // again: that would be its owner's account.
    await refuseKnownCredential(ctx, args.verified.credentialId)
    // Counted here, when the account is made, not when a challenge is
    // issued: a screen left open renews challenges without using them.
    await countCallerAccount(ctx, args.caller)
    await countAccount(ctx)
    const now = Date.now()
    // Free when the challenge was issued; taken since only by a rare race,
    // and then the account gets another (the passkey keeps its saved name).
    const handle =
      args.username &&
      isReaderHandle(args.username) &&
      !(await findHandleOwner(ctx, args.username))
        ? args.username
        : await newReaderHandle(ctx)
    const userId = await ctx.db.insert('users', {
      username: handle,
      usernameLower: handle.toLowerCase(),
      createdAt: now,
      updatedAt: now,
    })
    const rowId = await insertCredential(
      ctx,
      userId,
      args.verified,
      args.userHandle,
      args.rpId,
      args.salt,
      args.deployer
    )
    // In this transaction: the challenge made this account.
    if (used) await ctx.db.patch(used, { outcome: 'account' })
    // convex/auth.ts's after-create steps match by email; this account has
    // none, so there is nothing to run.
    return bindSession(ctx, rowId)
  },
})

/**
 * Adds a verified passkey to the signed-in user. It becomes the payment
 * account's signer unless the person already has a verified wallet, in
 * which case it is for signing in only.
 */
export const attachPasskey = internalMutation({
  args: {
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    verified: verifiedValidator,
    userHandle: v.string(),
    /** The caller key the add's challenge was issued to, if one was counted. */
    caller: v.union(v.string(), v.null()),
    rpId: v.string(),
    salt: saltValidator,
  },
  returns: v.object({ withAccount: v.boolean() }),
  handler: async (ctx, args) => {
    addsOpen()
    if (!(await isSessionFresh(ctx, args.userId, args.sessionId)))
      fail('SIGN_IN_AGAIN', 'Sign in again to add a passkey.')
    checkSalt(args.salt)
    const user = await ctx.db.get(args.userId)
    if (!user) fail('NOT_SIGNED_IN', 'Sign in first.')
    await refuseKnownCredential(ctx, args.verified.credentialId)
    const existing = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_user', (q) => q.eq('userId', args.userId))
      .first()
    if (existing) fail('PASSKEY_EXISTS', 'This account already has a passkey.')
    // Again here, in the transaction that writes the credential and counts
    // the account: the wallet may have changed since the finish began.
    if (!(await walletAllowsAdd(ctx, args.userId, user))) refuseLinkedWallet()
    const withAccount = !isStellarAddressVerified(
      user,
      readChainEnv().passphrase
    )
    // An account costs a deploy fee, whichever way it is made.
    if (withAccount) {
      await countCallerAccount(ctx, args.caller)
      await countAccount(ctx)
    }
    await insertCredential(
      ctx,
      args.userId,
      args.verified,
      args.userHandle,
      args.rpId,
      withAccount ? args.salt : null
    )
    return { withAccount }
  },
})

export const credentialForSignIn = internalQuery({
  args: { credentialId: v.string() },
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query('passkeyCredentials')
      .withIndex('by_credential', (q) =>
        q.eq('credentialId', args.credentialId)
      )
      .first()
    if (row) {
      const active = await activeSignerByCredential(ctx, row, row.credentialId)
      if (!active) return null
      const signerRowId: Id<'passkeySigners'> | undefined =
        'parentId' in active ? active._id : undefined
      return {
        rowId: row._id,
        ...(signerRowId ? { signerRowId } : {}),
        userId: row.userId,
        credentialId: active.credentialId,
        publicKey: active.publicKey,
        counter: active.counter,
        userHandle: active.userHandle,
        rpId: active.rpId,
      }
    }
    const signer = await ctx.db
      .query('passkeySigners')
      .withIndex('by_credential', (q) =>
        q.eq('credentialId', args.credentialId)
      )
      .unique()
    if (!signer || signer.state !== 'active') return null
    const parent = await ctx.db.get(signer.parentId)
    if (!parent) return null
    const active = await activeSignerByCredential(
      ctx,
      parent,
      signer.credentialId
    )
    if (!active) return null
    return {
      rowId: parent._id,
      signerRowId: signer._id,
      userId: parent.userId,
      credentialId: signer.credentialId,
      publicKey: signer.publicKey,
      counter: signer.counter,
      userHandle: signer.userHandle,
      rpId: signer.rpId,
    }
  },
})

/**
 * Records a verified sign-in: marks its challenge used (a second use of the
 * same assertion is refused here) and stores the new sign count, together.
 * For converted multi-signer accounts, also advances `lastUsedAt` on
 * the original `passkeyCredentials` row so `passkeyConsent` matches the
 * newly created binding's `verifiedAt`.
 */
export const recordSignIn = internalMutation({
  args: {
    rowId: v.id('passkeyCredentials'),
    signerRowId: v.optional(v.id('passkeySigners')),
    counter: v.number(),
    backedUp: v.boolean(),
    nonce: v.string(),
    origin: v.string(),
    rpId: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    const used = await ctx.db
      .query('passkeyChallenges')
      .withIndex('by_challenge', (q) => q.eq('challenge', args.nonce))
      .first()
    if (used) fail('CHALLENGE_USED', 'That request was already used.')
    // The count against the stored one, here, where it is written: two
    // sign-ins at once cannot both pass against an older count.
    const row = await ctx.db.get(args.rowId)
    if (!row) fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
    const signerRow = args.signerRowId
      ? await ctx.db.get(args.signerRowId)
      : null
    if (args.signerRowId && (!signerRow || signerRow.parentId !== row._id)) {
      fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
    }
    const credId = signerRow ? signerRow.credentialId : row.credentialId
    const active = await activeSignerByCredential(ctx, row, credId)
    if (!active)
      fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
    const currentCounter = signerRow ? signerRow.counter : row.counter
    if (
      (args.counter > 0 || currentCounter > 0) &&
      args.counter <= currentCounter
    ) {
      fail('PASSKEY_NOT_RECOGNIZED', 'The sign count did not go up.')
    }
    const now = Date.now()
    await ctx.db.insert('passkeyChallenges', {
      purpose: 'signIn',
      challenge: args.nonce,
      origin: args.origin,
      rpId: args.rpId,
      issuedAt: now,
      expiresAt: args.expiresAt,
      usedAt: now,
      outcome: 'signed-in',
    })
    if (signerRow) {
      await ctx.db.patch(signerRow._id, {
        counter: args.counter,
        backedUp: args.backedUp,
        lastUsedAt: now,
      })
      await ctx.db.patch(args.rowId, { lastUsedAt: now })
      const ruleRow = await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_credential', (q) => q.eq('credentialId', credId))
        .unique()
      if (
        ruleRow &&
        ruleRow.parentId === row._id &&
        ruleRow.lifecycle === 'added_unproven'
      ) {
        await ctx.db.patch(ruleRow._id, {
          lifecycle: 'proven_usable',
          provenAt: now,
          updatedAt: now,
        })
      }
    } else {
      await ctx.db.patch(args.rowId, {
        counter: args.counter,
        backedUp: args.backedUp,
        lastUsedAt: now,
      })
    }
    return bindSession(ctx, row._id, credId)
  },
})

/**
 * The Convex Auth provider's `authorize` (`convex/auth.ts`). Returns the user
 * to sign in; throws a `ConvexError` with a code otherwise.
 */
export async function authorizePasskey(
  params: Partial<Record<string, unknown>>,
  ctx: ActionCtx
): Promise<BoundSession> {
  try {
    const challengeId = String(params.challengeId ?? '')
    if (params.flow === 'register') {
      // Before the challenge is used up: a signed-in caller, or a closed
      // switch, writes nothing, also with a challenge asked for signed out.
      await ctx.runQuery(internal.passkeys.refuseSignedInCaller, {})
      registrationOpen()
      const response = parseResponse<RegistrationResponseJSON>(params.response)
      const issued = await ctx.runMutation(internal.passkeys.consumeChallenge, {
        challengeId,
        purpose: 'register',
      })
      // From here this call used the challenge: a refusal is recorded on it,
      // so a create screen can learn that this passkey made no account.
      let verified: VerifiedRegistration
      try {
        verified = await checkRegistration(response, issued)
      } catch (error) {
        await ctx.runMutation(internal.passkeys.recordRegistrationRefusal, {
          challengeId,
        })
        throw error
      }
      try {
        // The salt and deployer chosen with the challenge (a challenge
        // issued before they were stored gets a new salt here).
        // Retry only when Convex aborted on a write conflict (wrote nothing).
        return await retryOnWriteConflict(() =>
          ctx.runMutation(internal.passkeys.createAccount, {
            verified,
            userHandle: issued.userHandle!,
            username: issued.username,
            caller: issued.caller,
            challengeId,
            rpId: issued.rpId,
            salt: issued.accountSalt ?? newAccountSalt(),
            ...(issued.accountSalt && issued.accountDeployer
              ? { deployer: issued.accountDeployer }
              : {}),
            ...(typeof params.address === 'string'
              ? { address: params.address }
              : {}),
          })
        )
      } catch (error) {
        // Transient non-PasskeyCode failure after attestation verified: mark
        // retryable (never overwriting an already-committed 'account') so the
        // next press reuses the passkey already saved on the device.
        await ctx.runMutation(internal.passkeys.recordRegistrationRefusal, {
          challengeId,
          retryable: knownPasskeyCode(error) === null,
        })
        throw error
      }
    }
    if (params.flow === 'signIn') {
      const response = parseResponse<AuthenticationResponseJSON>(
        params.response
      )
      const issued = await openSignInChallenge(
        process.env,
        challengeId,
        Date.now()
      )
      // A challenge for one passkey signs in with that one only.
      if (issued.credentialId !== null && response.id !== issued.credentialId) {
        fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
      }
      const stored = await ctx.runQuery(internal.passkeys.credentialForSignIn, {
        credentialId: response.id,
      })
      // A challenge bound to one passkey (the one a create screen just made)
      // says when there is no such passkey here, so that screen can tell a
      // passkey that made no account from one whose check failed. Asking
      // needs the credential id, which is random: it tells whoever holds it
      // only whether a passkey with that id exists here (a deployed
      // account's id is on chain anyway). An unbound sign-in keeps one answer
      // for both.
      if (!stored && issued.credentialId !== null) {
        fail('PASSKEY_NO_ACCOUNT', 'No passkey with that id here.')
      }
      if (!stored || stored.rpId !== issued.rpId) {
        fail('PASSKEY_NOT_RECOGNIZED', 'That passkey is not recognized.')
      }
      const result = await checkAssertion(response, issued, stored)
      return await ctx.runMutation(internal.passkeys.recordSignIn, {
        rowId: stored.rowId,
        ...(stored.signerRowId ? { signerRowId: stored.signerRowId } : {}),
        counter: result.counter,
        backedUp: result.backedUp,
        nonce: issued.nonce,
        origin: issued.origin,
        rpId: issued.rpId,
        expiresAt: issued.expiresAt,
      })
    }
    return fail('PASSKEY_INVALID', 'Unknown passkey step.')
  } catch (error) {
    throw asConvexError(error)
  }
}

/**
 * Signed in: adds the passkey made with a `beginAddPasskey` challenge, to an
 * account that has a password and no passkey yet. The password is the proof
 * of a credential the account already has, checked here at the moment of
 * adding, with a session still under ten minutes old.
 *
 * A second passkey (a backup) is refused today, at the start and here. When
 * it is built, it is added only on an assertion by an existing passkey whose
 * challenge carries this add's id and the new credential's id; never on a
 * young session alone.
 */
export const addPasskey = action({
  args: {
    challengeId: v.string(),
    response: v.string(),
    /** The account's password: proof of a credential it already has, now. */
    password: v.string(),
  },
  returns: v.object({ withAccount: v.boolean() }),
  handler: async (ctx, args): Promise<{ withAccount: boolean }> => {
    const identity = await liveIdentity(ctx)
    if (!identity) fail('NOT_SIGNED_IN', 'Sign in first.')
    const { userId, sessionId } = identity
    try {
      // Before the password check and the challenge: a closed switch writes
      // nothing.
      addsOpen()
      // At the moment of adding, not only when it started: the session still
      // exists and is young, and the person proves a credential the account
      // already has. A stolen token alone cannot plant a key.
      const proof = await ctx.runQuery(internal.passkeys.addProof, {
        userId,
        sessionId,
      })
      if (!proof.sessionFresh) {
        fail('SIGN_IN_AGAIN', 'Sign in again to add a passkey.')
      }
      if (!proof.passwordAccountId) {
        fail('PASSKEY_PROOF_NEEDED', 'No credential to prove with.')
      }
      // Before the password and the challenge: a linked wallet that is not
      // verified leaves the challenge unused and the password untried.
      if (!proof.walletAllows) refuseLinkedWallet()
      try {
        if (
          (await checkAccountPassword(
            ctx,
            proof.passwordAccountId,
            args.password
          )) !== userId
        )
          throw new Error('InvalidSecret')
      } catch {
        fail('PASSWORD_NOT_ACCEPTED', 'The password did not match.')
      }
      const response = parseResponse<RegistrationResponseJSON>(args.response)
      const issued = await ctx.runMutation(internal.passkeys.consumeChallenge, {
        challengeId: args.challengeId,
        purpose: 'add',
        userId,
        sessionId,
      })
      const verified = await checkRegistration(response, issued)
      return await retryOnWriteConflict(() =>
        ctx.runMutation(internal.passkeys.attachPasskey, {
          userId,
          sessionId,
          verified,
          userHandle: issued.userHandle!,
          caller: issued.caller,
          rpId: issued.rpId,
          salt: newAccountSalt(),
        })
      )
    } catch (error) {
      throw asConvexError(error)
    }
  },
})

/** What `addPasskey` checks at the moment of adding. */
export const addProof = internalQuery({
  args: { userId: v.id('users'), sessionId: v.id('authSessions') },
  handler: async (ctx, args) => {
    const sessionFresh = await isSessionFresh(ctx, args.userId, args.sessionId)
    const password = await ctx.db
      .query('authAccounts')
      .withIndex('userIdAndProvider', (q) =>
        q.eq('userId', args.userId).eq('provider', PASSWORD_PROVIDER)
      )
      .first()
    // Only when the two refusals before it pass: SIGN_IN_AGAIN and
    // PASSKEY_PROOF_NEEDED keep their place whatever the wallet read does.
    const walletAllows =
      sessionFresh && password
        ? await walletAllowsAdd(ctx, args.userId, await ctx.db.get(args.userId))
        : false
    return {
      sessionFresh,
      walletAllows,
      passwordAccountId: password?.providerAccountId ?? null,
    }
  },
})

const birthValidator = v.object({
  credentialId: v.string(),
  publicKey: v.string(),
  contractId: v.string(),
  birthWasmHash: v.string(),
  birthConstructorArgsHash: v.string(),
  creationTransactionHash: v.string(),
  creationLedger: v.number(),
})

/**
 * The signed-in person's passkey and payment account, for the screens. Once
 * the account exists, `birth` is the record `smart-account-kit` needs to
 * reconnect to it on any browser with no prompt and no indexer (all of it is
 * public on chain; it is returned to the owner only).
 */
export const myPasskey = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      backedUp: v.boolean(),
      signer: v.union(
        v.null(),
        v.object({
          credentialId: v.string(),
          publicKey: v.string(),
          ruleId: v.optional(v.number()),
        })
      ),
      account: v.union(
        v.null(),
        v.object({
          /** Null until the account is deployed: nothing is promised at an
           * address before then (a conflict may still replace it). */
          contractId: v.union(v.string(), v.null()),
          stage: v.union(
            v.literal('setting-up'),
            v.literal('ready'),
            v.literal('failed')
          ),
          birth: v.union(v.null(), birthValidator),
          /**
           * The account's address from the moment it is written, for one
           * use only: the scope this browser's device key is kept under, so
           * a gift can reach the key before the deploy. Never show it, and
           * never store it as a receiving address (that is `contractId`, once
           * deployed). Null when the account is not this person's on this
           * network (`passkeyAccountOf`). It can change once, after a
           * proven conflict gives the passkey a new address: read it again
           * when `stage` changes.
           */
          keyScope: v.union(
            v.null(),
            v.object({ contractId: v.string(), network: v.string() })
          ),
        })
      ),
    })
  ),
  handler: async (ctx) => {
    const identity = await liveIdentity(ctx)
    if (!identity) return null
    const userId = identity.userId
    const row = await originalCredential(ctx, userId)
    if (!row) return null
    const hasDesign1Rules =
      (await ctx.db
        .query('passkeySignerRules')
        .withIndex('by_parent', (q) => q.eq('parentId', row._id))
        .first()) !== null
    const binding = hasDesign1Rules
      ? await sessionBinding(ctx, identity.sessionId)
      : null
    const signer =
      hasDesign1Rules && binding
        ? await activeSignerByCredential(ctx, row, binding.credentialId)
        : await soleSigner(ctx, row)
    const signerRule =
      hasDesign1Rules && signer
        ? await ctx.db
            .query('passkeySignerRules')
            .withIndex('by_credential', (q) =>
              q.eq('credentialId', signer.credentialId)
            )
            .unique()
        : null
    const a = row.account
    const birth =
      a?.stage === 'deployed' &&
      a.creationTransactionHash &&
      a.creationLedger !== undefined &&
      a.birthWasmHash &&
      a.birthConstructorArgsHash
        ? {
            credentialId: row.credentialId,
            publicKey: row.publicKeyRaw,
            contractId: a.contractId,
            birthWasmHash: a.birthWasmHash,
            birthConstructorArgsHash: a.birthConstructorArgsHash,
            creationTransactionHash: a.creationTransactionHash,
            creationLedger: a.creationLedger,
          }
        : null
    // A wallet linked before the deploy made this passkey sign-in only
    // (passkeyAccountStore WALLET_LINKED): there is no account to retry.
    const signInOnly = a?.stage === 'conflict' && a.error === WALLET_LINKED
    // The network this deployment runs on; unreadable, no scope.
    let network: string | null = null
    try {
      network = readChainEnv().passphrase
    } catch {
      network = null
    }
    const scoped =
      a && !signInOnly && network
        ? await passkeyAccountOf(ctx, userId, network)
        : null
    const keyScope = scoped
      ? { contractId: scoped.contractId, network: scoped.network }
      : null
    return {
      backedUp: signer?.backedUp ?? false,
      // Keep the same disclosure boundary as the original birth proof.
      signer:
        birth && signer
          ? {
              credentialId: signer.credentialId,
              publicKey: signer.publicKeyRaw,
              ...(signerRule && signerRule.parentId === row._id
                ? { ruleId: signerRule.ruleId }
                : {}),
            }
          : null,
      account:
        a && !signInOnly
          ? {
              contractId: a.stage === 'deployed' ? a.contractId : null,
              stage:
                a.stage === 'deployed'
                  ? ('ready' as const)
                  : a.stage === 'failed' || a.stage === 'conflict'
                    ? ('failed' as const)
                    : ('setting-up' as const),
              birth,
              keyScope,
            }
          : null,
    }
  },
})

/** Removes challenges that expired more than a day ago (cron). */
const PRUNE_PAGE = 200

/**
 * Removes challenges that expired more than a day ago (cron). A full page
 * schedules the next one at once, so a backlog drains however large it is.
 */
export const pruneChallenges = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    const old = await ctx.db
      .query('passkeyChallenges')
      .withIndex('by_expires', (q) => q.lt('expiresAt', cutoff))
      .take(PRUNE_PAGE)
    for (const row of old) await ctx.db.delete(row._id)
    if (old.length === PRUNE_PAGE) {
      await ctx.scheduler.runAfter(0, internal.passkeys.pruneChallenges, {})
    }
    return old.length
  },
})

/**
 * Removes per-caller and per-person passkey limit rows whose window ended
 * more than a day ago (cron). Each row holds a keyed hash or a user id,
 * never an address.
 */
export const pruneLimits = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    let removed = 0
    let full = false
    // A row a day old is past its window: the longest one, a caller's
    // accounts per day, is a day.
    for (const prefix of [
      CALLER_LIMIT_PREFIX,
      ADD_LIMIT_PREFIX,
      ACCOUNT_CALLER_PREFIX,
      // The link check before sign-up (convex/handles.ts).
      SIGNED_OUT_CHECK_PREFIX,
    ]) {
      // Old rows only, a page at a time; a full page runs again, so rows
      // still in use ahead of old ones never hide them for ever.
      const rows = await ctx.db
        .query('rateLimits')
        .withIndex('by_key', (q) =>
          q.gte('key', prefix).lt('key', prefix + '\uffff')
        )
        .filter((q) => q.lt(q.field('windowStart'), cutoff))
        .take(PRUNE_PAGE)
      for (const row of rows) {
        await ctx.db.delete(row._id)
        removed++
      }
      if (rows.length === PRUNE_PAGE) full = true
    }
    // A practice connection is scoped to one UTC calendar day, not a
    // rolling window. Allow an in-flight hold and its retry to finish
    // across midnight before pruning its original counter and link.
    const day = new Date(Date.now() - 2 * HOLD_LIFE_MS)
      .toISOString()
      .slice(0, 10)
    const charges = await ctx.db
      .query('practiceFirstCharges')
      .withIndex('by_day', (q) => q.lt('day', day))
      .take(PRUNE_PAGE)
    const connections = await ctx.db
      .query('practiceFirstConnections')
      .withIndex('by_day_caller', (q) => q.lt('day', day))
      .take(PRUNE_PAGE)
    for (const old of [...charges, ...connections]) await ctx.db.delete(old._id)
    removed += charges.length + connections.length
    if (charges.length === PRUNE_PAGE || connections.length === PRUNE_PAGE)
      full = true
    if (full) await ctx.scheduler.runAfter(0, internal.passkeys.pruneLimits, {})
    return removed
  },
})

// Abandoned issuance never minted a token. Delete the unused session
// with it. Other bindings die with the SDK session even before pruning.
export const pruneSessionBindings = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now()
    const abandoned = await ctx.db
      .query('passkeySessionIssuances')
      .withIndex('by_expires', (q) => q.lte('expiresAt', now))
      .take(PRUNE_PAGE)
    for (const permit of abandoned) {
      const binding = await ctx.db.get(permit.bindingId)
      if (binding && binding.sessionId === permit.sessionId) {
        if (await ctx.db.get(permit.sessionId))
          await ctx.db.delete(permit.sessionId)
        await ctx.db.delete(binding._id)
      }
      await ctx.db.delete(permit._id)
    }
    const expired = await ctx.db
      .query('passkeySessionBindings')
      .withIndex('by_expires', (q) => q.lte('expiresAt', now))
      .take(PRUNE_PAGE)
    for (const binding of expired) {
      // Never leave a live session behind as an unbound password session.
      const session = await ctx.db.get(binding.sessionId)
      if (session) {
        if (
          session.userId !== binding.userId ||
          session.expirationTime !== binding.expiresAt
        )
          throw new ConvexError('SIGN_IN_AGAIN')
        await ctx.db.delete(binding.sessionId)
      }
      await ctx.db.delete(binding._id)
    }
    if (expired.length === PRUNE_PAGE || abandoned.length === PRUNE_PAGE)
      await ctx.scheduler.runAfter(
        0,
        internal.passkeys.pruneSessionBindings,
        {}
      )
  },
})
