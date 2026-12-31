import type { ConvexReactClient } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { createPasskeyFlow, type PasskeyFlow } from '@/lib/passkey/flow'
import type { PasskeyResult } from '@/lib/passkey/ceremony'
import { forgetLostPasskey } from '@/lib/passkey/lostPasskey'
import { PAGE_RETIRED, clientRetired } from '@/lib/passkey/pageRetired'
import { ALREADY_SIGNED_IN } from '@/lib/passkey/alreadySignedIn'
import { PROMPT_SEEN_MS } from '@/lib/passkey/promptWait'
import {
  NoCrossTabLocksError,
  deviceKeyFor,
  deviceKeyStore,
} from '@/lib/addMoney/deviceKey'
import {
  browserReservationDeps,
  keysNotToReuse,
  openKeySetup,
  requestFailed,
  type KeySetup,
} from '@/lib/addMoney/keyReservation'
import { sentKeyRequests } from '@/lib/addMoney/keyRequests'
import { renewalMessage } from '@/lib/balance/renewal'
import { clocksNow } from '@/lib/payments/firstTipRequest'
import type { AcceptedBefore } from '@/lib/payments/pressRule'
import { paymentsStore } from '@/lib/payments/store'
import type { FirstPrepared } from '@/lib/payments/types'
import type { RefillAnswer } from '@/lib/pocket/practiceRefill'
import { sessionToken } from './storedToken'
import { tabConfig } from '@/lib/stellar/v2/tab/config'
import type { SessionKeyScope } from '@/lib/stellar/v2/tab'
import type { PreparedTabTip } from '@/lib/stellar/v2/tab/voucher'
import { pressNames } from '../firstPress'
import { keySupport } from '../keySupport'
import { RENEW_AHEAD_MS } from '../renewAhead'
import { scopeOnThisNetwork, type ServerKeyScope } from './keyScope'
import {
  convexHttp,
  firstGrant,
  firstSave,
  passkeyMutation,
} from './passkeyHttp'
import type { PracticeOffer } from '@/convex/practiceOffer'
import type { HeldFirstTip, HeldTipDeps } from './heldTip'
import {
  NewcomerError,
  detectSupport,
  type BusyCause,
  type CreatedPasskey,
  type GiftKeyResult,
  type GrantWatch,
  type GiftRefusal,
  type GiftResult,
  type Money,
  type NewcomerServices,
  type Offer,
  type OpenedAccount,
  type Prepared,
} from '../services'

/** What the live services need from the page's React tree. */
export type LiveDeps = {
  /** The page's Convex client (queries and actions, signed in). */
  convex: ConvexReactClient
  /** Convex Auth's `signIn` from `useAuthActions`; the shell's renewal
   * call joins without it (it signs nothing in). */
  signIn?: (
    provider: 'passkey',
    params: Record<string, string>
  ) => Promise<unknown>
  /** The signed-in session's token (Convex Auth's `useAuthToken`), for the
   * grant over plain HTTP; null while signed out or with no bridge mounted
   * (the stored token is read then: `readerTokenNow`). */
  token?: () => string | null
}

/** The longest a key request over HTTP may take before it counts as no
 * answer (practiceHere waits on a late one for at most twice its ask's). */
const KEY_REQUEST_LIMIT_MS = 60_000

/** The longest a reader's read over HTTP (`readerQuery`) may take before
 * the page's client reads it instead. */
const READ_LIMIT_MS = 5_000
/** A held or saved first tip's calls (`heldTip`, `savedTip`): given up
 * after this, as no answer. */
const HELD_CALL_LIMIT_MS = 15_000
/** Each held first tip's calls, for the run that asked for it. */
const heldRuns = new WeakMap<
  HeldFirstTip,
  { run: HeldTipDeps; held: typeof import('./heldTip') }
>()
/** The held tip's code (its signing and ledger), loaded at its first press
 * only: no other step of these services needs it. */
const heldCode = () =>
  Promise.all([
    import('./heldTip'),
    import('@/lib/stellar/v2/tab/local-ledger'),
  ])

/** The server's offer and the per-tip limit, as the sheet says them. Null:
 * no first tip with a passkey now (no gift, or no per-tip figure). */
function offerOf(
  offer: PracticeOffer,
  terms: { perTipCents?: number } | null
): Offer | null {
  if (offer.mode === 'none' || !terms) return null
  const perTipCents = terms.perTipCents ?? 0
  const gift = money(offer.giftCents)
  return offer.mode === 'save'
    ? {
        mode: 'save',
        gift,
        perTip: money(Math.min(offer.maxCents, perTipCents)),
        days: offer.days,
      }
    : { mode: 'grant', gift, perTip: money(perTipCents) }
}

let joined: LiveDeps | null = null
let whenJoined: ((deps: LiveDeps) => void) | null = null
const joining = new Promise<LiveDeps>((resolve) => (whenJoined = resolve))

/**
 * Called by the React parts that use the first tip (the sheet body, the
 * shell's renewal call): the services' calls wait for it. The latest
 * `signIn` wins, so a remount never keeps a stale one.
 */
export function joinLiveServices(deps: LiveDeps) {
  // A join without signIn keeps one given before.
  joined = {
    ...deps,
    signIn: deps.signIn ?? joined?.signIn,
    token: deps.token ?? joined?.token,
  }
  whenJoined?.(deps)
  whenJoined = null
}

const deps = (): Promise<LiveDeps> =>
  joined ? Promise.resolve(joined) : joining

/** The account this page load is bound to (`GatedConvexClient.bound`), or
 * null. Read as a field, so no account code loads with this one. */
const pageReader = (): string | null => {
  const { bound } = (joined?.convex ?? {}) as { bound?: unknown }
  return typeof bound === 'string' && bound ? bound : null
}

/** A server refusal's code (`ConvexError` `data.code`), or null. */
/**
 * The first tip's prepare in a grant's answer, when it has the shape
 * `tabs.prepareTip` answers with; null otherwise. The signer checks its
 * contents as it checks any prepare.
 */
function preparedOf(granted: unknown): FirstPrepared | null {
  const p = (granted as { prepared?: unknown } | null)?.prepared as
    | Partial<PreparedTabTip>
    | undefined
  return p &&
    typeof p.prepareId === 'string' &&
    typeof p.keyId === 'number' &&
    typeof p.seq === 'number' &&
    typeof p.amount === 'string' &&
    typeof p.receipt === 'object' &&
    p.receipt !== null &&
    Array.isArray(p.leafHashes)
    ? // The press is judged by when the answer came.
      { ...(p as PreparedTabTip), receivedAt: clocksNow() }
    : null
}

/** The answer that this very tip was sent before, when it names its receipt. */
function acceptedOf(granted: unknown): AcceptedBefore | null {
  const a = (granted as { accepted?: unknown } | null)?.accepted as
    | Partial<AcceptedBefore>
    | undefined
  return a?.accepted === true &&
    typeof a.requestId === 'string' &&
    typeof a.receipt?.receiptId === 'string'
    ? (a as AcceptedBefore)
    : null
}

/** The press's held tip in a grant's answer, when it names one. */
function holdOf(granted: unknown): 'accepted' | 'waiting' | 'failed' | null {
  const h = (granted as { hold?: unknown } | null)?.hold
  return h === 'accepted' || h === 'waiting' || h === 'failed' ? h : null
}

function codeOf(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  const code = (data as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

const money = (cents: number): Money => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
  short: cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`,
})

const BUSY: Record<string, BusyCause> = {
  PASSKEY_BUSY_NETWORK: 'network',
  PASSKEY_BUSY_REQUESTS: 'requests',
  PASSKEY_BUSY: 'shared',
}

/** A grant's refusal codes, as the sheet names them. Pending ones are not
 * here: they keep the wait. */
const REFUSED: Record<string, GiftRefusal> = {
  PRACTICE_PAUSED: 'paused',
  PRACTICE_NOT_READY: 'paused',
  PRACTICE_EMPTY: 'empty',
  // Given out for now: a day's budget, the total budget or this reader's
  // cap. The code does not say which, so no day is promised.
  PRACTICE_BUSY: 'empty',
  PRACTICE_CAP_REACHED: 'empty',
  PRACTICE_TODAY_USED: 'had-today',
  PRACTICE_RATE_LIMITED: 'rate-limited',
  PRACTICE_PRICE_UNAVAILABLE: 'price',
  PRACTICE_ACCOUNT_FAILED: 'account-failed',
  PRACTICE_ACCOUNT_FEE: 'account-fee',
  PRACTICE_NOT_PASSKEY: 'not-passkey',
  TAB_KEY_UNPROTECTED: 'key-unprotected',
  // Final: its own sentence, Keep reading only.
  PRACTICE_ACCOUNT_IN_USE: 'account-in-use',
  // Only a renew-only request gets this: the quiet renewal says nothing
  // and asks no more until its next turn. A press never sends renewOnly,
  // so the server never answers a press with it.
  PRACTICE_NOT_RENEWABLE: 'refused',
  PRACTICE_RETRY_LATER: 'retry-later',
  // This account's practice money was given before (another phone): a
  // definite answer, never asked again as if there were none.
  PRACTICE_ALREADY_STARTED: 'elsewhere',
  PRACTICE_TIP_SAVED: 'already-saved',
  SIGN_IN_AGAIN: 'sign-in-again',
  WRONG_ACCOUNT: 'reader-changed',
}
/** How long a grant's key setup is held for its request, s. */
const GRANT_BOUND_S = 10 * 60
const WAITING = new Set([
  'PRACTICE_PENDING',
  'PRACTICE_ACCOUNT_WAITING',
  'PRACTICE_INDEX_WAITING',
])

/** How long an ask that is still waiting watches for its grant once the
 * account is open, before the flow asks again. */
const GRANT_SEEN_MS = 2_500

/** What `balance.session` says of a grant, as far as a waiting ask reads it. */
type GrantSeen =
  | {
      devices?: {
        publicKey: string | null
        granted: boolean
        revoked: boolean
      }[]
      practice?: { grantWaiting: boolean }
    }
  | null
  | undefined

/** The run a press made: its result, kept for the account step. */
type Made = { result: PasskeyResult; flow: PasskeyFlow }

type MyPasskey = {
  account: {
    stage: 'setting-up' | 'ready' | 'failed'
    keyScope: ServerKeyScope | null
    /** Once deployed: the account's birth, with its passkey's id. */
    birth?: { credentialId: string } | null
  } | null
} | null

/**
 * The live services: the passkey account (`lib/passkey/flow.ts`), the
 * practice grant (`api.practice`), and this browser's key store and its
 * reservation (`lib/addMoney`). The path stays off in the build
 * (`NEXT_PUBLIC_FIRST_TIP` unset) until the owner says otherwise.
 */
export function liveServices(): NewcomerServices {
  // The grant's key setup, kept while its grant may still land: the next
  // ask for the same key sends through it again (the server answers the
  // same grant), never a second key.
  let grant: { key: string; maxTime: number; setup: KeySetup } | null = null
  /**
   * The server refused a gift ask for its first tip's fields (one from
   * before them): later asks from this page go without them. A failure
   * with no code reads the same, so one passing fault on that ask also
   * turns the server's prepare off for this page's life. Kept: the tip
   * then prepares as a later tip does, a little slower, never wrong.
   */
  let tipFieldsRefused = false
  /** The address the last key step read, for its run's first ask. */
  let keyStepScope: { signal: AbortSignal; scope: SessionKeyScope } | null =
    null
  /** XLM's price in USD now, as the server caches it (the same cache the
   * balance session prices tips with); null when it cannot be read. */
  const notePress = (): Promise<number | null> =>
    deps()
      .then(({ convex }) => convex.query(api.xlmPrice.getCachedXlmPrice, {}))
      .then((price) => (price && price.priceUsd > 0 ? price.priceUsd : null))
      .catch(() => null)
  const passkeyConvex = {
    mutation: async (fn: never, args: Record<string, string>) => {
      const { convex } = await deps()
      return passkeyMutation(convex.url, fn, args)
    },
  }
  const signIn = (provider: 'passkey', params: Record<string, string>) =>
    deps().then((d) => {
      if (!d.signIn) throw new NewcomerError('failed', 'no sign-in')
      return d.signIn(provider, params)
    })

  /** One creating flow for the page; its lost passkey is kept per tab. */
  let register: PasskeyFlow | null = null
  const registerFlow = () =>
    (register ??= createPasskeyFlow('register', {
      convex: passkeyConvex as never,
      signIn,
      // A page another account's session retired makes no passkey: the
      // page's client, as last joined (a retired page's is retired too).
      retired: () => clientRetired(joined?.convex),
      deploymentUrl: () => joined?.convex.url,
      serverSignedOut: () =>
        (joined?.convex as { serverSignedOut?: boolean } | undefined)
          ?.serverSignedOut === true,
    }))
  /** One bound flow per lost passkey (its wait counts from its first
   * answer), prepared before the tap that runs it. */
  let bound: { id: string; flow: PasskeyFlow } | null = null
  /** A hidden page renews no challenge (lib/passkey/ceremony.ts). As it is
   * shown again, the sign-ins a tap may open next ask for theirs. */
  const onShown = () => {
    if (document.visibilityState === 'hidden') return
    for (const flow of [bound?.flow, anyPasskey])
      void flow?.prepare().catch(() => {})
  }
  const renewAsShown = () => {
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', onShown)
  }
  const boundFlow = (credentialId: string) => {
    if (bound?.id === credentialId) return bound.flow
    bound?.flow.dispose()
    const flow = createPasskeyFlow('signIn', {
      convex: passkeyConvex as never,
      signIn,
      credentialId,
      kept: registerFlow().lostPasskey(),
    })
    void flow.prepare().catch(() => {})
    bound = { id: credentialId, flow }
    renewAsShown()
    return flow
  }

  /** The key the last offer of practice money again was asked with. */
  let lastAgain: {
    reader: string
    refillFor: string
    key: { publicKey: string; extractable: boolean }
  } | null = null

  /** A sign-in with no passkey named, kept prepared while the account is
   * known to be elsewhere. */
  let anyPasskey: PasskeyFlow | null = null
  const anyFlow = () => {
    if (anyPasskey) return anyPasskey
    anyPasskey = createPasskeyFlow('signIn', {
      convex: passkeyConvex as never,
      signIn,
    })
    void anyPasskey.prepare().catch(() => {})
    renewAsShown()
    return anyPasskey
  }
  /** No prompt opened: its challenge is not here yet, and is asked for. A
   * wait inside this call could outlast the tap's permission to open the
   * prompt, so the caller decides whether that tap still counts. */
  const notReady = (flow: PasskeyFlow) => {
    const ready = flow.prepare().then(() => {
      if (!flow.hasFresh()) throw new NewcomerError('failed')
    })
    ready.catch(() => {})
    return new NewcomerError('not-ready', undefined, { ready })
  }

  /** The flows whose system prompt may be up: one at a time is. */
  const passkeyFlows = () =>
    [register, bound?.flow, anyPasskey].filter((flow) => flow != null)

  const myPasskey = async (): Promise<MyPasskey> => {
    const { convex } = await deps()
    return (await convex.query(api.passkeys.myPasskey, {})) as MyPasskey
  }
  /**
   * A read for `reader`: over HTTP with that reader's own session token
   * when the page holds it, else through the page's client. Right after a
   * sign-in the page's client answers only once its connection has
   * confirmed the new session (about 0.4 s); the token is good over HTTP
   * at once, as the grant's ask uses it. No answer over HTTP in time, or
   * none at all: the page's client reads it. `token`: the one the caller
   * read at its start (the grant's ask sends no later one).
   */
  const readerQuery = async (
    fn: unknown,
    reader?: string | null,
    token?: string | null
  ) => {
    const { convex, token: tokenNow } = await deps()
    const read = token === undefined ? readerTokenNow(tokenNow) : token
    const bearer = read && reader && tokenUser(read) === reader ? read : null
    if (bearer) {
      try {
        return await convexHttp(convex.url, 'query', fn, {}, bearer, fetch, {
          timeoutMs: READ_LIMIT_MS,
        })
      } catch {
        // As below.
      }
    }
    return convex.query(fn as never, {})
  }
  /** The key's scope: the account's address from its row's creation, on
   * this build's network only. Read for `reader` (`readerQuery`) when the
   * caller names one, with `token` when the caller read one. */
  const scopeOf = async (
    reader?: string | null,
    token?: string | null
  ): Promise<SessionKeyScope> => {
    const mine = (
      reader
        ? await readerQuery(api.passkeys.myPasskey, reader, token)
        : await myPasskey()
    ) as MyPasskey
    const scope = scopeOnThisNetwork(
      mine?.account?.keyScope,
      tabConfig().networkPassphrase
    )
    if (!scope) throw new NewcomerError('failed', 'device')
    joinedAccount = scope.contractId
    return {
      tabContractId: tabConfig().tabContractId,
      readerAddress: scope.contractId,
    }
  }
  /**
   * Waits for a sent grant to show, as the server pushes it: the account's
   * key `key` granted in the reader's balance (`granted`), which holds only
   * once the account is deployed and the grant is indexed, so the next tip
   * can use it. Otherwise the account's stage: at once when the account does
   * not open, `GRANT_SEEN_MS` after it opens, or at `ms`.
   */
  const grantShows = async (
    key: string,
    from: string | null,
    ms: number
  ): Promise<{ granted: boolean; stage: string | null }> => {
    const { convex } = await deps()
    return new Promise((resolve) => {
      const balance = convex.watchQuery(api.balance.session, {})
      const passkey = convex.watchQuery(api.passkeys.myPasskey, {})
      const stops: (() => void)[] = []
      let stage = from
      let timer: ReturnType<typeof setTimeout>
      const end = (granted: boolean) => {
        clearTimeout(timer)
        stops.forEach((stop) => stop())
        resolve({ granted, stage })
      }
      timer = setTimeout(() => end(false), ms)
      const look = () => {
        // An errored query throws here: nothing seen; the timer ends it.
        try {
          const session = balance.localQueryResult() as GrantSeen
          // No longer waiting: the grant is confirmed, its cents are
          // recorded and its event is indexed.
          if (
            session?.practice?.grantWaiting === false &&
            session.devices?.some(
              (d) =>
                d.granted && !d.revoked && d.publicKey?.toLowerCase() === key
            )
          )
            return end(true)
        } catch {
          // As above.
        }
        let now: string | null
        try {
          now =
            (passkey.localQueryResult() as MyPasskey)?.account?.stage ?? stage
        } catch {
          return
        }
        if (now === stage) return
        stage = now
        if (stage !== 'ready') return end(false)
        clearTimeout(timer)
        timer = setTimeout(() => end(false), GRANT_SEEN_MS)
      }
      stops.push(balance.onUpdate(look), passkey.onUpdate(look))
      look()
    })
  }

  /** The created passkey's outcome as the account step reads it. */
  const accountOf = (
    result: PasskeyResult,
    /** The run that opened it, when it may skip its key step's reads. */
    run?: AbortSignal
  ): OpenedAccount => {
    if (result.ok) {
      const opened = {
        account: result.credentialId ?? 'passkey',
        ...answeredFor(result),
      }
      // Made just now by this page's own passkey, at the address its
      // challenge named (the server made it there or made nothing), for
      // the run that opened it only, while that run lasts.
      justMade =
        result.account && opened.user && run && !run.aborted
          ? { ...result.account, user: opened.user, run }
          : null
      const kept = justMade
      run?.addEventListener(
        'abort',
        () => {
          if (justMade === kept) justMade = null
        },
        { once: true }
      )
      return opened
    }
    const failure = result.failure
    if (failure.kind === 'superseded')
      throw new NewcomerError('superseded', failure, {
        superseded: {
          reason: failure.reason,
          created: failure.created,
        },
      })
    if (failure.kind === 'unknown') {
      // The account may exist: the bound sign-in is made ready now, so
      // its tap opens the system sheet at once.
      if (result.credentialId) boundFlow(result.credentialId)
      throw new NewcomerError('network')
    }
    if (failure.kind === 'refused') {
      if (failure.code === 'ACCOUNTS_PAUSED')
        throw new NewcomerError('accounts-paused')
      if (failure.code === 'CHALLENGE_EXPIRED')
        throw new NewcomerError('expired')
      if (failure.code === PAGE_RETIRED) throw new NewcomerError('page-retired')
      if (failure.code === 'STORAGE_UNAVAILABLE')
        throw new NewcomerError('storage')
    }
    throw new NewcomerError(
      failure.kind === 'offline' ? 'network' : 'failed',
      failure
    )
  }

  /** The granted key this browser holds for the account, as the last
   * `heldGiftKey` read found it (lower case), or null. */
  let grantedHere: string | null = null
  /**
   * The account this page's own passkey has just made, with the address
   * its challenge named, the user it signed in as and the run that opened
   * it, until that run's key step takes it or the run ends. That account
   * is new: no key of any browser and no grant can be held for its address
   * yet, so that one step reads neither, and the grant's ask leaves at
   * once. Any other step reads: a later run's could follow another tab's
   * grant or a new address.
   */
  let justMade: {
    contractId: string
    network: string
    user: string
    run: AbortSignal
  } | null = null
  /** This browser's practice key for the signed-in account: none held, or
   * held with its end. */
  const heldGiftKey = async (
    /** The scope and the balance read a caller already has under way. */
    given: { scope?: SessionKeyScope; session?: Promise<unknown> } = {}
  ): Promise<
    { held: false } | { held: true; endsAt: number; leftMs?: number }
  > => {
    const { convex } = await deps()
    const scope = given.scope ?? (await scopeOf())
    const session = (await (given.session ??
      convex.query(api.balance.session, {}))) as {
      devices?: {
        keyId: number
        publicKey: string | null
        granted: boolean
        revoked: boolean
        validUntilLedger: number
      }[]
      ledger?: { sequence: number; closedAt: number } | null
    } | null
    const held = await deviceKeyStore().list(scope)
    const heldKeys = new Set(held.map((k) => k.info.publicKey.toLowerCase()))
    const granted = newestHeld(session?.devices, heldKeys)
    if (!granted) {
      grantedHere = null
      return { held: false }
    }
    grantedHere = granted.publicKey!.toLowerCase()
    const ledger = session?.ledger
    const endsAt = ledger ? keyEndsAt(ledger, granted.validUntilLedger) : 0
    // Left, by the server's ledgers alone: no device clock in it.
    const leftMs = ledger
      ? (granted.validUntilLedger - ledger.sequence) * LEDGER_MS
      : undefined
    return { held: true, endsAt, ...(leftMs !== undefined ? { leftMs } : {}) }
  }

  /** The offer's two reads. */
  const offerReads = (convex: LiveDeps['convex']) =>
    Promise.all([
      convex.query(api.practiceOffer.offer, {}),
      convex.query(api.balance.publicTipTerms, {}),
    ])
  /** The offer's reads made when a line was chosen (`warm`), for the next
   * `prepare()` of the same session while they are fresh. Used once. */
  let warmed: {
    at: number
    token: string | null
    reads: ReturnType<typeof offerReads>
  } | null = null
  const warmedReads = () => {
    const kept = warmed
    warmed = null
    if (!kept || Date.now() - kept.at > WARM_READS_MS) return null
    if (kept.token !== sessionToken()) return null
    return kept.reads
  }

  /** Why no challenge came. */
  const notPrepared = (error: unknown): NewcomerError => {
    if (codeOf(error) === PAGE_RETIRED)
      return new NewcomerError('page-retired', error)
    const cause = BUSY[codeOf(error) ?? '']
    if (cause) return new NewcomerError('busy', error, { busy: cause })
    if (codeOf(error) === 'ACCOUNTS_PAUSED')
      return new NewcomerError('accounts-paused', error)
    // Offline is said only when this browser is offline; any other
    // failure is "could not be started".
    return new NewcomerError(
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'network'
        : 'failed',
      error
    )
  }

  return {
    support: () => detectSupport(),

    warm() {
      if (warmed && Date.now() - warmed.at <= WARM_READS_MS) return
      // Keyed to the session the reads go out in: they wait for the join,
      // and a sign-in or sign-out can come before it.
      const kept: NonNullable<typeof warmed> = {
        at: Date.now(),
        token: null,
        reads: deps().then(({ convex }) => {
          kept.token = sessionToken()
          return offerReads(convex)
        }),
      }
      kept.reads.catch(() => {})
      warmed = kept
    },

    async prepare(onOffer, signedIn = false): Promise<Prepared> {
      const { convex } = await deps()
      // The offer first: with no practice money offered, no passkey is
      // made here, so no registration is started (with passkey sign-up
      // closed the server would refuse it, and the sheet would say the tip
      // could not be started instead of offering a wallet).
      const early = warmedReads()
      const [[offer, terms], keys] = await Promise.all([
        early?.catch(() => offerReads(convex)) ?? offerReads(convex),
        keySupport(),
      ])
      const flow = registerFlow()
      // A passkey made in this tab whose answer was lost: its bound sign-in
      // comes before any offer (reading it sends nothing).
      const lost = flow.lostCredential()
      const lostStart = lost ? { lost: { passkey: { lost } } } : {}
      const none = (): Prepared => ({
        create: null,
        mode: 'none',
        gift: money(0),
        perTip: money(terms?.perTipCents ?? 0),
        keys,
        ...lostStart,
      })
      const offered = offerOf(offer, terms)
      if (!offered) return none()
      onOffer?.(offered)
      // An account is here, so no passkey is made: a registration would only
      // keep the press waiting, count against this network's limit, and be
      // refused for reasons that are not this reader's. A start that turns
      // into a passkey's after all asks for its challenge at the press
      // (`nextChallenge`).
      if (signedIn) {
        if (clientRetired(convex)) throw new NewcomerError('page-retired')
        return { create: flow, ...offered, keys, ...lostStart }
      }
      const closed = await flow.prepare().then(
        () => false,
        (error) => {
          // Passkey sign-up closed since the offer was read: the same
          // start as no gift.
          if (codeOf(error) === 'PASSKEY_UNAVAILABLE') return true
          // This page's passkey made its account: no challenge is needed,
          // and a signed-in start uses the offer as before.
          if (codeOf(error) === ALREADY_SIGNED_IN) return false
          throw notPrepared(error)
        }
      )
      if (closed) return none()
      // Read again once the registration is under way, as before.
      const lostNow = flow.lostCredential()
      return {
        create: flow,
        ...offered,
        keys,
        ...(lostNow ? { lost: { passkey: { lost: lostNow } } } : {}),
      }
    },

    passkeyPrompt: {
      open: () => passkeyFlows().some((flow) => flow.atDevice()),
      cancel: () => passkeyFlows().forEach((flow) => flow.cancel()),
    },

    nextChallenge(create) {
      const flow = create as PasskeyFlow | null
      if (!flow || flow.hasFresh()) return null
      return flow.prepare().then(
        () => {
          // Past its use by this phone's clock: asking again gets the same.
          if (!flow.hasFresh()) throw new NewcomerError('failed')
        },
        (error) => {
          // Its account is made: a signed-in page needs no challenge, and
          // a press there is answered as signed in.
          if (codeOf(error) === ALREADY_SIGNED_IN) return
          throw notPrepared(error)
        }
      )
    },

    createPasskey(create, stopped): Promise<CreatedPasskey> {
      const flow = create as PasskeyFlow
      // The system prompt: the first thing this call does.
      const started = flow.run(stopped ? { stopped } : undefined)
      const seen = new Promise((done) => setTimeout(done, PROMPT_SEEN_MS))
      const asked = started ?? Promise.reject(new NewcomerError('expired'))
      const making = asked.then((result): CreatedPasskey => {
        if (result.ok || result.failure.kind === 'unknown')
          return { passkey: { result, flow } satisfies Made }
        const failure = result.failure
        if (failure.kind === 'cancelled') throw new NewcomerError('cancelled')
        if (failure.kind === 'stopped') throw new NewcomerError('stopped')
        if (failure.kind === 'superseded')
          throw new NewcomerError('superseded', failure, {
            superseded: {
              reason: failure.reason,
              created: failure.created,
            },
          })
        if (failure.kind === 'unsupported')
          throw new NewcomerError('unsupported')
        if (failure.kind === 'offline') throw new NewcomerError('network')
        if (failure.code === 'PASSKEY_NETWORK_FULL')
          throw new NewcomerError('network-full')
        if (failure.code === PAGE_RETIRED)
          throw new NewcomerError('page-retired')
        if (failure.code === ALREADY_SIGNED_IN)
          throw new NewcomerError('signed-in')
        if (failure.code === 'STORAGE_UNAVAILABLE')
          throw new NewcomerError('storage')
        const cause = BUSY[failure.code]
        if (cause) throw new NewcomerError('busy', failure, { busy: cause })
        if (failure.code === 'ACCOUNTS_PAUSED')
          throw new NewcomerError('accounts-paused')
        if (failure.code === 'CHALLENGE_EXPIRED')
          throw new NewcomerError('expired')
        throw new NewcomerError('failed', failure)
      })
      // No passkey, maybe at once: said once the press was seen.
      return making.catch((error) => seen.then(() => Promise.reject(error)))
    },

    async openAccount(passkey, run): Promise<OpenedAccount> {
      const made = passkey.passkey as Made | { lost: string }
      if ('lost' in made) throw new NewcomerError('network')
      // The first answer is the press's own; a second call is the one
      // resend while the challenge lasts (the flow's own rule).
      if (made.result.ok || made.result.failure.kind !== 'unknown')
        return accountOf(made.result, run)
      if (!openedOnce.has(made)) {
        openedOnce.add(made)
        return accountOf(made.result, run)
      }
      const again = made.flow.run()
      if (!again) throw new NewcomerError('network')
      const answer = await again
      // A page another account's session retired sends nothing: the
      // passkey and its lost answer are kept as they were, for a load.
      if (
        !answer.ok &&
        answer.failure.kind === 'refused' &&
        answer.failure.code === PAGE_RETIRED
      )
        return accountOf(answer)
      made.result = answer
      return accountOf(made.result, run)
    },

    signInWithPasskey(passkey): Promise<OpenedAccount> {
      const made = passkey.passkey as Made | { lost: string }
      const credentialId = 'lost' in made ? made.lost : made.result.credentialId
      if (!credentialId) return Promise.reject(new NewcomerError('failed'))
      const flow = boundFlow(credentialId)
      // The system prompt: the first thing this call does.
      const started = flow.run()
      if (!started) return Promise.reject(notReady(flow))
      return started.then(async (result): Promise<OpenedAccount> => {
        if (result.ok) {
          // Its challenge is used, and it would go on asking for the next
          // one: a sign-in wanted later is a new flow.
          if (bound?.flow === flow) bound = null
          flow.dispose()
          return { account: credentialId, ...answeredFor(result) }
        }
        if (result.notYet)
          throw new NewcomerError('not-yet', result, {
            retryAt: result.retryAt,
          })
        if (result.noAccount) {
          registerFlow().forgetLost(result)
          throw new NewcomerError('not-recognized')
        }
        if (result.failure.kind === 'superseded')
          throw new NewcomerError('superseded', result.failure, {
            superseded: {
              reason: result.failure.reason,
              created: result.failure.created,
            },
          })
        if (result.failure.kind === 'cancelled') {
          // A passkey that is not on this device can only be cancelled:
          // the server says what became of it.
          const outcome = await registerFlow()
            .checkLost()
            .catch(() => null)
          if (outcome?.outcome === 'none') {
            registerFlow().forgetLost(outcome)
            throw new NewcomerError('not-recognized')
          }
          if (outcome?.outcome === 'wait')
            throw new NewcomerError('not-yet', outcome, {
              retryAt: Date.now() + outcome.retryInMs,
            })
          if (outcome?.outcome === 'account') {
            // Its "Sign in with a passkey" opens the prompt inside its tap:
            // the challenge is asked for now.
            if (nearby) anyFlow()
            throw new NewcomerError('account-elsewhere')
          }
          throw new NewcomerError('cancelled')
        }
        throw new NewcomerError('network', result.failure)
      })
    },

    nearbyPhone: () => nearby,

    async accountPasskey() {
      return (await myPasskey())?.account?.birth?.credentialId ?? null
    },

    grantWatch(): GrantWatch {
      let latest: string | undefined
      let base: string | undefined
      let waiting: (() => void) | null = null
      /** The gift is in the reader's open balance: recorded, and indexed. */
      let holdsGift = false
      let onGift: (() => void) | null = null
      let stop = () => {}
      let closed = false
      const loaded = deps().then(({ convex }) => {
        if (closed) return
        const watch = convex.watchQuery(api.balance.session, {})
        // An errored query throws here: no value, and the flow's tick
        // stays the fallback.
        const read = () => {
          try {
            const value = watch.localQueryResult()
            const practice = value?.practice
            holdsGift =
              value?.status === 'open' &&
              practice?.started === true &&
              !practice.grantWaiting
            return value === undefined ? undefined : JSON.stringify(value)
          } catch {
            return undefined
          }
        }
        latest = read()
        base ??= latest
        stop = watch.onUpdate(() => {
          const now = read()
          if (now === undefined) return
          latest = now
          base ??= now
          if (holdsGift) onGift?.()
          if (now !== base) {
            const go = waiting
            waiting = null
            go?.()
          }
        })
      })
      return {
        mark() {
          base = latest
        },
        changed(signal) {
          return loaded.then(
            () =>
              new Promise<void>((resolve) => {
                if (signal.aborted || closed) return
                if (base !== undefined && latest !== base) {
                  resolve()
                  return
                }
                waiting = resolve
                signal.addEventListener('abort', () => {
                  if (waiting === resolve) waiting = null
                })
              })
          )
        },
        funded: (signal) =>
          loaded.then(
            () =>
              new Promise<void>((resolve) => {
                if (signal.aborted || closed) return
                if (holdsGift) return resolve()
                onGift = resolve
                signal.addEventListener('abort', () => {
                  if (onGift === resolve) onGift = null
                })
              })
          ),
        close() {
          closed = true
          waiting = null
          onGift = null
          stop()
        },
      }
    },

    readySignIn(credentialId) {
      const flow = boundFlow(credentialId)
      return flow.prepare().then(
        () => (flow.hasFresh() ? 'here' : 'refused'),
        (error) => (codeOf(error) ? 'refused' : 'no-answer')
      )
    },

    restSignIn(credentialId) {
      if (bound?.id !== credentialId || bound.flow.atDevice()) return
      bound.flow.dispose()
      bound = null
    },

    signInAnyPasskey(): Promise<OpenedAccount> {
      const flow = anyFlow()
      // The system prompt: the first thing this call does.
      const started = flow.run()
      if (!started) return Promise.reject(notReady(flow))
      return started.then((result): OpenedAccount => {
        // Its challenge is used: the next sign-in asks for a new one.
        anyPasskey = null
        flow.dispose()
        if (result.ok)
          return {
            account: result.credentialId ?? 'passkey',
            ...answeredFor(result),
          }
        if (result.notYet || result.noAccount)
          throw new NewcomerError('network')
        if (result.failure.kind === 'superseded')
          throw new NewcomerError('superseded', result.failure, {
            superseded: {
              reason: result.failure.reason,
              created: result.failure.created,
            },
          })
        if (result.failure.kind === 'cancelled')
          throw new NewcomerError('cancelled')
        throw new NewcomerError('network')
      })
    },

    async retryAccount() {
      const { convex } = await deps()
      return convex.mutation(api.passkeyAccountStore.retryMyAccount, {})
    },

    async offerNow(reader) {
      const { convex, token } = await deps()
      const bearer = bearerOf(reader, token)
      if (!bearer) return null
      const read = (fn: unknown) =>
        convexHttp(convex.url, 'query', fn, {}, bearer, fetch, {
          timeoutMs: READ_LIMIT_MS,
        })
      const [offer, terms] = await Promise.all([
        read(api.practiceOffer.offer),
        read(api.balance.publicTipTerms),
      ])
      return offerOf(
        offer as PracticeOffer,
        terms as Parameters<typeof offerOf>[1]
      )
    },

    dispose(create) {
      ;(create as PasskeyFlow | null)?.dispose()
      // A disposed flow answers every prepare with a refusal: the next
      // sheet makes a new one (the lost passkey is kept per tab, in
      // session storage).
      if (create === register) register = null
    },

    notePress,

    async deviceKey({ signal, reader } = {}) {
      const mine = callGuard(signal, reader)
      const heldBefore = mine()
      // The account just made for this reader, on this build's network, by
      // this run: its address is known, and nothing can be held for it yet.
      // Taken once; any other step reads.
      const made =
        justMade &&
        signal !== undefined &&
        justMade.run === signal &&
        !signal.aborted &&
        justMade.user === mine.reader &&
        justMade.network === tabConfig().networkPassphrase
          ? justMade
          : null
      justMade = null
      // The reader's balance, read beside the address: a key this browser
      // holds for the account is looked for in it below.
      const session = made
        ? null
        : readerQuery(api.balance.session, mine.reader)
      session?.catch(() => {})
      const scope: SessionKeyScope = made
        ? {
            tabContractId: tabConfig().tabContractId,
            readerAddress: made.contractId,
          }
        : await scopeOf(mine.reader)
      if (made) joinedAccount = made.contractId
      if (heldBefore) noteAddress(mine, scope)
      // The run's first ask takes this address (`grantGift`), unread again.
      if (signal) keyStepScope = { signal, scope }
      const reservation = browserReservationDeps()
      // No locks or notes here: this browser cannot keep the key. Another
      // tab's setup is met at the grant (its key setup), never twice.
      if (!reservation.locks() || !reservation.storage())
        throw new NewcomerError('failed', 'device')
      // A grant this browser sent with a key, with no definite answer since
      // (a refusal clears its note): that grant may have landed, so Try
      // again, on this page or after a reload, asks with the same key, and
      // the server answers that same grant. Never a second key for it.
      const sentGrant = sentKeyRequests(
        scope.tabContractId,
        scope.readerAddress,
        reservation.storage()
      ).find((r) => r.hash.startsWith('grant:'))
      // Its note is gone once the landed grant's key was bound here: the
      // account's granted key this browser holds is that same key.
      const sameKey =
        sentGrant?.publicKey ??
        (session &&
        (await heldGiftKey({ scope, session }).catch(() => ({ held: false })))
          .held
          ? grantedHere
          : null)
      if (sameKey) {
        const same = await deviceKeyStore().getByPublicKey(scope, sameKey)
        // The kept key goes only to the run and reader it was kept for.
        if (same && !mine()) throw new NewcomerError('network')
        if (same)
          return {
            publicKey: same.info.publicKey,
            extractable: same.info.extractable,
          }
      }
      // A new key is written to this browser only for the run and reader
      // it was asked for.
      if (!mine()) throw new NewcomerError('network')
      return deviceKeyFor(
        scope,
        deviceKeyStore(),
        keysNotToReuse(reservation, scope.tabContractId, scope.readerAddress)
      )
    },

    async holdFirstTip({
      tip,
      devicePublicKey,
      extractable,
      priceUsd,
      payTo,
      signal,
      reader: runReader,
      onHold,
    }) {
      // As the gift's ask: for the run's reader only, over plain HTTP with
      // that reader's own token, read once now.
      const mine = callGuard(signal, runReader)
      const { convex, token } = await deps()
      const read = readerTokenNow(token)
      const readerNow = runReader ?? signedInUser().user ?? null
      const bearer =
        read && readerNow && tokenUser(read) === readerNow ? read : null
      if (!bearer || !mine()) return null
      // The key's scope is read beside the hold: only the signature needs it.
      const scope = scopeOf(mine.reader, bearer)
      scope.catch(() => {})
      const [heldTip, { createLocalLedger }] = await heldCode()
      const run: HeldTipDeps = {
        reader: readerNow!,
        call: (kind, fn, args) =>
          convexHttp(convex.url, kind, fn, args, bearer, fetch, {
            timeoutMs: HELD_CALL_LIMIT_MS,
          }),
        scope,
        networkPassphrase: tabConfig().networkPassphrase,
        keys: deviceKeyStore(),
        ledger: createLocalLedger(),
      }
      const held = await heldTip.holdFirstTip(run, {
        tip,
        devicePublicKey,
        extractable,
        priceUsd: await priceUsd.catch(() => null),
        payTo,
        mine,
        onHold,
      })
      if (held) heldRuns.set(held, { run, held: heldTip })
      return held
    },

    heldEnd(held, signal) {
      const its = heldRuns.get(held)
      return its
        ? its.held.heldEnd(its.run, held, signal)
        : Promise.resolve('ended' as const)
    },

    releaseHeld(held) {
      const its = heldRuns.get(held)
      return its
        ? its.held.releaseHeld(its.run, held)
        : Promise.resolve('unknown' as const)
    },

    async saveFirstTip({
      tip,
      devicePublicKey,
      extractable,
      priceUsd,
      pressedAt,
      payTo,
      signal,
      reader: runReader,
    }) {
      // As the gift's ask: for the run's reader only, over plain HTTP with
      // that reader's own token, read once now.
      const mine = callGuard(signal, runReader)
      const { convex, token } = await deps()
      const bearer = bearerOf(mine.reader, token)
      if (!bearer || !mine()) return { ok: 'unknown' }
      // The address the run's key step read moments ago, once.
      const stepScope =
        signal && keyStepScope?.signal === signal ? keyStepScope.scope : null
      keyStepScope = null
      const scope = stepScope
        ? Promise.resolve(stepScope)
        : scopeOf(mine.reader, bearer)
      scope.catch(() => {})
      const [{ saveFirstTip }, { createLocalLedger }] = await Promise.all([
        import('./savedTip'),
        import('@/lib/stellar/v2/tab/local-ledger'),
      ])
      const mutate = (fn: unknown, args: Record<string, unknown>) =>
        convexHttp(convex.url, 'mutation', fn, args, bearer, fetch, {
          timeoutMs: HELD_CALL_LIMIT_MS,
        })
      return saveFirstTip(
        {
          save: (args) =>
            firstSave(
              { ...args, forAccount: mine.reader },
              bearer,
              HELD_CALL_LIMIT_MS
            ),
          sign: (args) => mutate(api.savedTips.sign, args),
          drop: (args) => mutate(api.savedTips.drop, args),
          scope,
          networkPassphrase: tabConfig().networkPassphrase,
          keys: deviceKeyStore(),
          ledger: createLocalLedger(),
        },
        {
          tip,
          devicePublicKey,
          extractable,
          priceUsd: await priceUsd.catch(() => null),
          pressedAt,
          payTo,
          mine,
        }
      )
    },

    async grantGift({
      devicePublicKey,
      extractable,
      sent: leaving,
      waiting,
      signal,
      reader: runReader,
      tip,
    }): Promise<GiftResult> {
      // The reader and the session's token are taken now, at the ask's
      // start: the request leaves only for that reader, still signed in,
      // and only while the run that asked has not ended.
      const mine = callGuard(signal, runReader)
      const { token } = await deps()
      // The session's token, read once: used only if it names the run's
      // reader (the same reader the guard holds), never read again.
      const read = readerTokenNow(token)
      const readerNow = runReader ?? signedInUser().user ?? null
      const bearerAtStart =
        read && readerNow && tokenUser(read) === readerNow ? read : null
      const heldBefore = mine()
      // The address the run's key step read moments ago, once; every later
      // ask reads it again.
      const stepScope =
        signal && keyStepScope?.signal === signal ? keyStepScope.scope : null
      keyStepScope = null
      const scope = stepScope ?? (await scopeOf(mine.reader, bearerAtStart))
      if (heldBefore) noteAddress(mine, scope)
      /** Not this reader's or this run's any more: nothing is sent, and
       * nothing is written. */
      const dropped: GiftResult = { ok: 'pending' }
      const key = devicePublicKey.toLowerCase()
      const hash = `grant:${devicePublicKey}`
      const reservation = browserReservationDeps()
      /** The server's answer to this key's grant. A grant this browser
       * sent before is the same grant on the server, which answers it
       * again (sent, or still waiting) and refuses any other key. */
      /** A setup this call opened: nothing was sent through it before, so
       * a note it wrote for a request that never left is cleared. */
      let freshSetup: KeySetup | null = null
      const ask = async (setup: KeySetup | null): Promise<GiftResult> => {
        const done = () => {
          if (setup && grant?.setup === setup) grant = null
        }
        try {
          // Over plain HTTP when the session's token is known: the page's
          // client counts an action under way as unsaved, and a reload
          // while the account opens would ask "Leave page?".
          const bearer = bearerAtStart
          // Only with the run's own token: the page's client sends under
          // whatever auth it holds when the message leaves its queue, which
          // may be after the last check. With no token, nothing is sent.
          if (!bearer) {
            if (setup && setup === freshSetup) setup.notSent(devicePublicKey)
            setup?.leave()
            done()
            return dropped
          }
          // The last check before the request: no request for a run that
          // ended or a reader who changed, and no note of one (its setup's
          // lock wait may have outlived them). A note an earlier request of
          // this run wrote stays: that request did leave.
          if (!mine()) {
            if (setup && setup === freshSetup) setup.notSent(devicePublicKey)
            setup?.leave()
            done()
            return dropped
          }
          // The request leaves now: from here the grant may land.
          leaving?.()
          // The tip's fields alone, as the server takes them.
          const fields =
            tip && !tipFieldsRefused
              ? {
                  requestId: tip.requestId,
                  articleId: tip.articleId,
                  amountCents: tip.amountCents,
                  highlight: tip.highlight,
                  // It waited, so it names no number.
                  ...(tip.press ? { seenRevision: null } : {}),
                  ...pressNames(tip),
                }
              : null
          const grantFirst = (withTip: boolean) =>
            firstGrant(
              {
                devicePublicKey,
                extractable,
                forAccount: mine.reader,
                ...(withTip && fields ? { tip: fields } : {}),
              },
              bearer
            )
          let granted: unknown
          try {
            granted = await grantFirst(true)
          } catch (error) {
            // A server from before the first tip's fields refuses the
            // whole ask for its arguments: a failure with no code (its
            // text may be hidden). Asked once more at once without them;
            // once that is answered, this page never sends them again.
            // The same key's grant is one grant, so this adds none.
            if (
              !fields ||
              codeOf(error) !== null ||
              (error as { functionFailed?: unknown }).functionFailed !== true ||
              !mine()
            ) {
              throw error
            }
            try {
              granted = await grantFirst(false)
            } catch (again) {
              if (codeOf(again) !== null) tipFieldsRefused = true
              throw again
            }
            tipFieldsRefused = true
          }
          // Granted: the setup ends when the key is bound here.
          setup?.leave()
          done()
          const prepared = fields ? preparedOf(granted) : null
          const accepted = fields ? acceptedOf(granted) : null
          const hold = fields ? holdOf(granted) : null
          return {
            ok: true,
            ...(prepared ? { prepared } : {}),
            ...(accepted ? { accepted } : {}),
            ...(hold ? { hold } : {}),
          }
        } catch (error) {
          const code = codeOf(error)
          if (code && WAITING.has(code)) {
            waiting?.()
            // The grant may still land: the setup is kept for the next
            // ask. The server sends the grant by itself and pushes what
            // came of it, so this ask watches for that: while the account
            // sets up, and for a moment once it is open, so a grant that
            // shows needs no second ask. Not seen, the flow paces the asks
            // (the server answers the same grant again).
            const from = (await myPasskey())?.account?.stage ?? null
            const { granted, stage } =
              from === 'setting-up'
                ? await grantShows(key, from, 30_000)
                : from === 'ready'
                  ? await grantShows(key, from, GRANT_SEEN_MS)
                  : { granted: false, stage: from }
            if (granted && mine()) {
              // Granted: the setup ends when the key is bound here.
              setup?.leave()
              done()
              return { ok: true }
            }
            return stage && stage !== 'ready'
              ? { ok: 'pending', account: 'not-open' }
              : { ok: 'pending' }
          }
          // No answer: not a refusal; the flow asks again with this key,
          // and the setup is kept for that ask.
          // No answer, or not signed in while an earlier request may still
          // land: not known, never a refusal.
          if (!code || code === 'NOT_SIGNED_IN') throw error
          // Started before, and this browser holds the account's granted
          // key (the grant landed here, and the page bound its key): the
          // practice money is ready on this phone, so this is granted.
          const startedHere =
            code === 'PRACTICE_ALREADY_STARTED' &&
            (await heldGiftKey().catch(() => ({ held: false }))).held
          // Any other answer is the server's: definite, so never asked
          // again. This key was not registered; its note goes.
          if (setup) {
            setup.notSent(devicePublicKey)
            setup.end()
          } else {
            // Asked for again with no setup in hand: the setup this page
            // opened for the first ask may still wait for that key. It ends
            // too, or the next ask would wait for this page itself.
            requestFailed(reservation, scope.tabContractId, hash)
          }
          done()
          if (startedHere) return { ok: true }
          if (code === 'PRACTICE_CONNECTION_LIMIT') {
            const resetAt = (error as { data: { resetAt?: number } }).data
              .resetAt
            return { ok: false, reason: 'connection-limit', resetAt }
          }
          const { savesTips } = (error as { data: { savesTips?: unknown } })
            .data
          return {
            ok: false,
            reason:
              code === 'SPONSOR_FEE_OVER_CAP'
                ? 'fee'
                : (REFUSED[code] ?? 'refused'),
            ...(savesTips === true ? { savesTips } : {}),
          }
        }
      }
      // The grant registers this key: the reader's key setup holds it, in
      // every tab, until the key is bound or the grant can no longer land.
      // A call that outlived its run or reader touches nothing, not even
      // the live run's setup.
      if (!mine()) return dropped
      const kept =
        grant?.key === key && !grant.setup.signal.aborted ? grant : null
      if (!kept) {
        grant?.setup.leave()
        grant = null
        // This key was sent for this grant already, by this page or one
        // opened before it: its setup may have ended (the page bound the
        // landed key), and no new one opens while its note is there. The
        // server answers that same grant.
        const sentBefore = sentKeyRequests(
          scope.tabContractId,
          scope.readerAddress,
          reservation.storage()
        ).some((r) => r.publicKey === key && r.hash === hash)
        // (Its own last check, right before the request, judges the reader.)
        if (sentBefore) return ask(null)
        if (!mine()) return dropped
        const maxTime = Math.floor(Date.now() / 1000) + GRANT_BOUND_S
        const opened = await openKeySetup(reservation, {
          tab: scope.tabContractId,
          reader: scope.readerAddress,
          maxTime,
          ledgerOffset: 0,
          bound: async () => new Set<string>(),
        })
        // No locks or notes here: this browser cannot keep the key.
        if (opened === 'cannot-keep')
          throw new NewcomerError('failed', 'device')
        // Another tab's setup, another request that may still land, or a
        // busy lock: wait for it, never send a second key.
        if (typeof opened === 'string') return { ok: 'pending' }
        // Opened after the run ended, or for a reader no longer here: given
        // back unused.
        if (!mine()) {
          opened.leave()
          return dropped
        }
        grant = { key, maxTime, setup: opened }
        freshSetup = opened
      }
      const { setup, maxTime } = grant!
      if (!mine()) {
        setup.leave()
        if (grant?.setup === setup) grant = null
        return dropped
      }
      const sent = await setup.sent({
        publicKey: devicePublicKey,
        hash,
        maxTime,
      })
      if (sent !== 'sent') {
        setup.leave()
        if (grant?.setup === setup) grant = null
        return { ok: 'pending' }
      }
      return ask(setup)
    },

    async registerGiftKey({
      signal,
      reader,
      renewOnly,
    } = {}): Promise<GiftKeyResult> {
      // As the grant: for the reader its caller names, while it waits.
      const mine = callGuard(signal, reader)
      const dropped: GiftKeyResult = { ok: 'pending' }
      const { convex, token } = await deps()
      // The reader's own token, read once, as the grant takes it: a
      // visible key request (anything but a renewal only) goes only over
      // HTTP with it, never through the page's client, which sends under
      // whatever auth it holds when the message leaves.
      const read = readerTokenNow(token)
      const bearer =
        read && mine.reader && tokenUser(read) === mine.reader ? read : null
      // This page belongs to another reader (another tab signed this one in,
      // and the page has not heard of it): the press is not followed.
      if ((pageReader() ?? mine.reader) !== mine.reader)
        return { ok: false, reason: 'reader-changed' }
      if (!renewOnly && !bearer) return dropped
      const heldBefore = mine()
      const scope = await scopeOf()
      if (heldBefore) noteAddress(mine, scope)
      const store = deviceKeyStore()
      const session = (await convex.query(api.balance.session, {})) as {
        devices?: {
          keyId: number
          publicKey: string | null
          granted: boolean
          revoked: boolean
          validUntilLedger?: number
        }[]
        ledger?: { sequence: number; closedAt: number } | null
      } | null
      const held = await store.list(scope)
      const heldKeys = new Set(held.map((k) => k.info.publicKey.toLowerCase()))
      const previous = newestHeld(session?.devices, heldKeys)
      const old = previous?.publicKey
        ? await store.getByPublicKey(scope, previous.publicKey)
        : null
      // A renewal only: with no key here to prove it, nothing is sent (a
      // new phone is a visible step: the sign-in or the press).
      if (renewOnly && (!previous || !old))
        return { ok: false, reason: 'refused' }
      if (!mine()) return dropped
      // The newest key held here is granted and not due: it is this
      // browser's working key, so the answer is yes with no request (a
      // renewal now would replace a fresh key, and a press would be taken
      // as a new phone's).
      if (
        previous &&
        old &&
        session?.ledger &&
        previous.validUntilLedger !== undefined &&
        // In the server's ledgers, never this device's clock.
        previous.validUntilLedger - session.ledger.sequence >
          RENEW_AHEAD_MS / LEDGER_MS
      )
        return { ok: true }
      // The server's one-time value first: a renewal it cannot take now
      // (paused, not signed in) makes no new key here.
      const nonce =
        previous && old
          ? (
              await convex.mutation(api.practiceStore.renewalChallenge, {
                forAccount: mine.reader!,
              })
            ).nonce
          : null
      if (!mine()) return dropped
      // Never a key the server already lists for the account (the key a
      // renewal replaces among them), nor one another request sent.
      const avoid = keysNotToReuse(
        browserReservationDeps(),
        scope.tabContractId,
        scope.readerAddress
      )
      for (const d of session?.devices ?? [])
        if (d.publicKey) avoid.add(d.publicKey.toLowerCase())
      const next = await deviceKeyFor(scope, store, avoid)
      let renewal:
        | { replaces: number; nonce: string; signature: string }
        | undefined
      if (!mine()) return dropped
      if (previous && old && nonce) {
        // The old key signs the renewal: this browser holds it.
        const signed = await old.sign(
          renewalMessage({
            passphrase: tabConfig().networkPassphrase,
            reader: scope.readerAddress,
            replaces: previous.keyId,
            newKey: next.publicKey,
            nonce,
          })
        )
        renewal = {
          replaces: previous.keyId,
          nonce,
          signature: [...signed]
            .map((b) => b.toString(16).padStart(2, '0'))
            .join(''),
        }
      }
      if (!mine()) return dropped
      // Never a request with no proof in a renewal only.
      if (renewOnly && !renewal) return { ok: false, reason: 'refused' }
      try {
        const args = {
          devicePublicKey: next.publicKey,
          extractable: next.extractable,
          // `mine()` holds, so there is a reader: the server registers this
          // key for no other.
          forAccount: mine.reader!,
          ...(renewal ? { renewal } : {}),
          // A renewal only: a key the server can no longer renew is refused
          // (PRACTICE_NOT_RENEWABLE), never taken as a new phone's request.
          ...(renewOnly ? { renewOnly: true } : {}),
        }
        // A renewal's proof is bound to its reader's own challenge and
        // account; with the reader's token it also goes over HTTP.
        if (bearer)
          await convexHttp(
            convex.url,
            'action',
            api.practice.grantKey,
            args,
            bearer,
            fetch,
            // Bounded: a request that never answers does not keep the
            // reader's next asks waiting on it.
            { timeoutMs: KEY_REQUEST_LIMIT_MS }
          )
        else await convex.action(api.practice.grantKey, args)
        return { ok: true }
      } catch (error) {
        const code = codeOf(error)
        if (code === 'PRACTICE_NO_GIFT' || code === 'PRACTICE_NOT_STARTED')
          return { ok: 'none' }
        if (code === 'PRACTICE_TODAY_USED')
          return { ok: false, reason: 'phones-today' }
        if (code && WAITING.has(code)) return { ok: 'pending' }
        // The token sent was refused (out of date, or ahead of a refresh):
        // asked again within this ask's time, with the token read afresh.
        if (bearer && (code === 'NOT_SIGNED_IN' || tokenRefused(error)))
          return { ok: 'pending' }
        // No answer: not a refusal; this ask ends, and the next press asks
        // again.
        if (!code || code === 'NOT_SIGNED_IN') throw error
        // Any other answer is the server's: definite, never asked again.
        return { ok: false, reason: REFUSED[code] ?? 'refused' }
      }
    },

    async giftAgain({ refillFor, reader }): Promise<RefillAnswer> {
      const mine = callGuard(undefined, reader)
      const notAsked = { ok: false, asked: false } as const
      const { convex, token } = await deps()
      // As the grant: only over HTTP, with the reader's own token read once
      // now. Right after the passkey's sign-in it is the new session's,
      // before the page's client has it.
      const read = readerTokenNow(token)
      const bearer = read && tokenUser(read) === reader ? read : null
      if (!bearer || !mine()) return notAsked
      const [scope, session] = await Promise.all([
        scopeOf(reader, bearer),
        readerQuery(api.balance.session, reader, bearer) as Promise<{
          devices?: { publicKey: string | null }[]
        } | null>,
      ])
      noteAddress(mine, scope)
      // Never a key the server lists for the account, nor one another
      // request sent.
      const avoid = keysNotToReuse(
        browserReservationDeps(),
        scope.tabContractId,
        scope.readerAddress
      )
      for (const d of session?.devices ?? [])
        if (d.publicKey) avoid.add(d.publicKey.toLowerCase())
      // After a lost answer the same offer goes with the same key, also once
      // the server lists it: it then gives its first answer again.
      const last =
        lastAgain?.reader === reader && lastAgain.refillFor === refillFor
          ? lastAgain.key
          : null
      let before: typeof last = null
      if (last)
        try {
          // Unless a sign-out in another tab took it from this browser: the
          // money would then be on a key that no one holds. A new one is
          // safe: had the first ask landed, its offer is given and over.
          const held = await deviceKeyStore().getByPublicKey(
            scope,
            last.publicKey
          )
          if (held) before = last
          else avoid.add(last.publicKey.toLowerCase())
        } catch {
          return { ok: false, code: 'NO_KEY_NOW' }
        }
      const ask = async (
        kept: typeof before,
        again = false
      ): Promise<RefillAnswer> => {
        if (!mine()) return notAsked
        const key =
          kept ??
          (await deviceKeyFor(scope, deviceKeyStore(), avoid).catch((error) =>
            error instanceof NoCrossTabLocksError ? 'never' : 'not'
          ))
        // This browser can keep no key that signs here, or not now.
        if (key === 'never') return { ok: false, code: 'TAB_KEY_UNPROTECTED' }
        if (typeof key === 'string') return { ok: false, code: 'NO_KEY_NOW' }
        if (!mine()) return notAsked
        lastAgain = { reader, refillFor, key }
        try {
          const granted = (await convexHttp(
            convex.url,
            'action',
            api.practice.grantDaily,
            {
              refillFor,
              devicePublicKey: key.publicKey,
              extractable: key.extractable,
              forAccount: reader,
            },
            bearer,
            fetch,
            { timeoutMs: KEY_REQUEST_LIMIT_MS }
          )) as { ready?: unknown }
          return { ok: true, ready: granted.ready === true }
        } catch (error) {
          if (tokenRefused(error)) return { ok: false, code: 'NOT_SIGNED_IN' }
          const code = codeOf(error)
          // This key has practice money from an earlier offer. The server
          // gives an offer once, so the same one can go with a new key.
          if (code === 'PRACTICE_KEY_USED' && !again) {
            avoid.add(key.publicKey.toLowerCase())
            return ask(null, true)
          }
          return { ok: false, code }
        }
      }
      return ask(before)
    },

    giftKey: heldGiftKey,

    // The signed-in account, from this page's session (the user half of
    // its pair): known on every load, before any call reads the account's
    // key scope. `joinedAccount` is only for forgetting its keys.
    account: () => signedInUser().user ?? null,

    pageReader,

    async forgetGiftKey({ reader: forReader } = {}) {
      // For one reader (their run ended under another session): only the
      // address a call of theirs read, never the account read last, which
      // may already be the next reader's.
      if (forReader !== undefined) {
        const address = forReader ? addressOfReader.get(forReader) : undefined
        if (!address) return
        addressOfReader.delete(forReader!)
        if (joinedAccount === address) joinedAccount = null
        const scope = {
          tabContractId: tabConfig().tabContractId,
          readerAddress: address,
        }
        const store = deviceKeyStore()
        for (const key of await store.list(scope))
          await store.forget(scope, key.info.publicKey)
        return
      }
      forgetLostPasskey()
      // This browser's keys for the account it last read: the next person
      // here never signs with them.
      const reader = joinedAccount
      joinedAccount = null
      addressOfReader.clear()
      if (!reader) return
      const scope = {
        tabContractId: tabConfig().tabContractId,
        readerAddress: reader,
      }
      const store = deviceKeyStore()
      for (const key of await store.list(scope))
        await store.forget(scope, key.info.publicKey)
    },
  }
}

/**
 * The account's practice key this browser holds now: granted, not revoked,
 * held here, and the newest such key (the highest key id). An older key a
 * renewal replaced is still granted until it ends, and is never the one
 * renewed or counted again.
 */
function newestHeld<
  D extends {
    keyId?: number
    publicKey: string | null
    granted: boolean
    revoked: boolean
  },
>(devices: D[] | undefined, heldKeys: Set<string>): D | undefined {
  return (devices ?? [])
    .filter(
      (d) =>
        d.granted &&
        !d.revoked &&
        d.publicKey &&
        heldKeys.has(d.publicKey.toLowerCase())
    )
    .reduce<
      D | undefined
    >((best, d) => (!best || (d.keyId ?? 0) > (best.keyId ?? 0) ? d : best), undefined)
}

/**
 * The user a sign-in made here signed in, as its own answer names them;
 * nobody where it names none. This page's session is read as well, so that
 * what is drawn from it goes on, but it never says whose sign-in this was:
 * another tab can have stored its own session since.
 */
function answeredFor(result: { signedInAccount?: string }): { user?: string } {
  paymentsStore.readSession()
  return result.signedInAccount ? { user: result.signedInAccount } : {}
}

/**
 * The reader a call began for, and whether it may still act on their
 * behalf: that same reader signed in now (never none), on a page that is
 * theirs, and the caller's run not ended. Checked after each wait and right
 * before each write or send, so a call that outlived its run, or its reader,
 * does nothing more.
 */
function callGuard(
  signal?: AbortSignal,
  runReader?: string | null
): (() => boolean) & { reader: string | null } {
  // The run's reader when the caller names it (the reader the whole run is
  // for, never whoever is signed in when a later call starts).
  const reader =
    runReader === undefined ? (signedInUser().user ?? null) : runReader
  return Object.assign(
    () =>
      !signal?.aborted &&
      reader !== null &&
      signedInUser().user === reader &&
      (pageReader() ?? reader) === reader,
    { reader }
  )
}

/** Each reader's account address, as read by a call of that reader while
 * its check held before and after the read: what a clean-up for that
 * reader may forget here, never an address another reader's session made
 * the read answer meanwhile. */
const addressOfReader = new Map<string, string>()
function noteAddress(
  mine: (() => boolean) & { reader: string | null },
  scope: SessionKeyScope
) {
  if (mine.reader && mine())
    addressOfReader.set(mine.reader, scope.readerAddress)
}

/**
 * The session's token now: the one Convex Auth stores for this deployment
 * (the token `signedInUser()` reads its user from), else a mounted
 * bridge's (Convex Auth's `useAuthToken`). The stored one comes first: a
 * sign-in writes it at once, while the bridge's changes only in a React
 * effect, so right after a sign-in the bridge may still hold the old
 * session's. Either is sent only when it names the reader the request is
 * for.
 */
function readerTokenNow(token?: () => string | null): string | null {
  return sessionToken() ?? token?.() ?? null
}

/** That token, for a call of `reader`'s: null unless it names them. */
function bearerOf(
  reader: string | null,
  token?: () => string | null
): string | null {
  const read = readerTokenNow(token)
  return read && reader && tokenUser(read) === reader ? read : null
}

/** Whether an HTTP call's error is its token refused (401 or 403). */
function tokenRefused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return status === 401 || status === 403
}

/** When a key valid until `validUntilLedger` ends: about five seconds a
 * ledger, from the server's latest one. */
function keyEndsAt(
  ledger: { sequence: number; closedAt: number },
  validUntilLedger: number
): number {
  return ledger.closedAt + (validUntilLedger - ledger.sequence) * LEDGER_MS
}

/** How long the offer's reads made at a line's choice stand for the
 * sheet's own (the offer can close; a later open reads it again). */
const WARM_READS_MS = 60_000

/** About how long a ledger lasts. */
const LEDGER_MS = 5_000

/** The user a session token names (`sub` is "user|session"), or null. */
function tokenUser(token: string | null): string | null {
  if (!token) return null
  try {
    const part = token.split('.')[1] ?? ''
    const json = JSON.parse(
      atob(part.replace(/-/g, '+').replace(/_/g, '/'))
    ) as { sub?: unknown }
    return typeof json.sub === 'string'
      ? (json.sub.split('|')[0] ?? null)
      : null
  } catch {
    return null
  }
}

/**
 * The user this page is signed in as now: read right after the passkey's
 * sign-in, which stores its session before it answers. The bar sends the
 * first tip only from this user's session (FirstTipHandoff); an account
 * with no user is never sent from a bar.
 */
function signedInUser(): { user?: string } {
  paymentsStore.readSession()
  const user = paymentsStore.get().session?.split('|')[0]
  return user ? { user } : {}
}

/** One answer per made passkey: the press's own, then the one resend. */
const openedOnce = new WeakSet<object>()

/** The key scope's account address this page last read: the keys
 * `forgetGiftKey` removes at sign-out. Not the signed-in account. */
let joinedAccount: string | null = null

/** Whether the passkey sheet can offer a nearby phone (read once). */
let nearby = false
void (async () => {
  try {
    const caps = await (
      globalThis.PublicKeyCredential as unknown as {
        getClientCapabilities?: () => Promise<Record<string, boolean>>
      }
    )?.getClientCapabilities?.()
    nearby = caps?.hybridTransport === true
  } catch {
    nearby = false
  }
})()
