/**
 * A passkey ceremony in the browser: create an account, sign in, or add a
 * passkey to the signed-in account (`add`).
 *
 * Safari may refuse WebAuthn when anything was awaited between the tap and
 * the call, so the server's challenge is fetched ahead (`prepare`, when the
 * screen opens) and renewed before it ends; `run` is called from the tap
 * handler and starts `navigator.credentials.create` or `get` at once. The
 * held challenge stays usable until its replacement arrives. With no usable
 * challenge `run` starts nothing and returns null, and a new one is fetched:
 * a sheet opened after an await could be refused, so the person taps again.
 *
 * A challenge is used once: after every run, successful or not, a new one
 * is fetched.
 *
 * Creating: when the passkey was made but the server's answer never came
 * (offline, a dropped connection), the outcome is not known: an account may
 * exist. The run ends `unknown` with the passkey's `credentialId`, and every
 * later run of this ceremony returns the same, never making a second passkey.
 * The screen then signs in with that one passkey
 * (`beginSignIn({ credentialId })`), which finds the account if it was made.
 *
 * Adding: the device's answer goes to the caller's own `finish`, never to
 * Convex Auth's `signIn`, and nothing here marks the page signed in. After
 * the answer is sent no challenge is fetched by this ceremony: what comes
 * next (a resend of the same answer, a check, a new attempt) is the add
 * controller's (lib/passkey/addFlow.ts). Renewals run only while the
 * controller allows them (`mayRenew`).
 */
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnAbortService,
  WebAuthnError,
} from '@simplewebauthn/browser'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import { isMoved, isSuperseded, type SupersededReason } from '@/lib/auth/moved'
import {
  allocatePressTurn,
  bindParamsTurn,
  type PressTurn,
} from '@/lib/auth/pressTurn'
import { readableStorage } from '@/shell/prePaint'
import { atTime } from '@/lib/scheduling/atTime'
import { passkeysSupported } from './support'
import { PAGE_RETIRED } from './pageRetired'
import { ALREADY_SIGNED_IN } from './alreadySignedIn'
import { startPromptSeen } from './promptSeen'

import {
  CHALLENGE_LIFE_MS,
  type KeptPasskey,
  type LostOutcome,
  type LostStore,
} from './lostPasskey'

export type PasskeyKind = 'register' | 'signIn' | 'add'

export type Prepared = {
  challengeId: string
  expiresAt: number
  options:
    | PublicKeyCredentialCreationOptionsJSON
    | PublicKeyCredentialRequestOptionsJSON
  /**
   * Creating: the address of the account this challenge makes, chosen by
   * the server with it. The answer names it, and the server makes no
   * account under another.
   */
  account?: { contractId: string; network: string }
}

export type PasskeyFailure =
  /** The person closed the system sheet, or the browser refused to show it. */
  | { kind: 'cancelled' }
  /** This browser has no passkeys (for example an in-app browser). */
  | { kind: 'unsupported' }
  /** The server said no; `code` is its error code. */
  | { kind: 'refused'; code: string }
  | { kind: 'offline' }
  /**
   * Creating: a passkey was made and its answer may or may not have made the
   * account. Not "nothing was created": sign in with `credentialId`.
   */
  | { kind: 'unknown' }
  /**
   * Creating: the caller let this run go (`RunOptions.stopped`) after the
   * device answered and before anything was sent. No account was made and
   * nothing is kept: the device holds a passkey that no account knows. Not a
   * failure to tell anyone of; the caller that stopped it says nothing.
   */
  | { kind: 'stopped' }
  /**
   * A newer press in another tab (another account or a sign-out) settled
   * before this passkey sign-in or registration finished. Nothing was written
   * to browser storage, and the dropped session was ended on the server.
   */
  | { kind: 'superseded'; reason: SupersededReason; created: boolean }

/**
 * `credentialId`: the passkey the run used, when one was made or chosen
 * (base64url). After a creating run whose outcome is not known, it is the
 * passkey to sign in with (`beginSignIn({ credentialId })`), never a reason
 * to create another.
 */
export type PasskeyResult =
  /**
   * `account`: creating, the Stellar account contract the answer made, as its
   * challenge named it (the server checked the answer named that address).
   * `signedInAccount`: the authenticated Convex user id from the `auth:signIn`
   * token returned by this ceremony's own server answer (never read from
   * storage).
   */
  | {
      ok: true
      credentialId?: string
      account?: { contractId: string; network: string }
      signedInAccount?: string
    }
  | {
      ok: false
      failure: PasskeyFailure
      credentialId?: string
      /**
       * Signing in: the browser refused faster than a person could see and
       * dismiss a system prompt (`INSTANT_REFUSAL_MS`). Only set on a device
       * `cancelled` refusal, never after an explicit `cancel()`.
       */
      instant?: true
      /**
       * A sign-in bound to one passkey (`credentialId`) that the server does
       * not know: that passkey made no account here. The device still keeps
       * it, unused; the person can remove it from their passwords.
       */
      noAccount?: true
      /**
       * A sign-in bound to one passkey that the server does not know yet,
       * while that passkey's lost answer may still arrive and make the
       * account: try again at `retryAt` (ms since the epoch).
       */
      notYet?: true
      retryAt?: number
    }

/** What one run may be told by its caller. */
export type RunOptions = {
  /**
   * Creating: read once the device has answered, before the answer is
   * sent. True: nothing is sent, so the server makes no account and no
   * session is stored, and the run ends `stopped`. Not read for a lost
   * answer's resend, and once the send has started the run goes on as
   * without it. Absent: the run is as it always was.
   */
  stopped?: () => boolean
}

/**
 * Adding: the device's answer, for the add's own `finish`. `answerExpiresAt`
 * is when its challenge ends by this page's clock (when it arrived plus its
 * life).
 */
export type AddAnswer = {
  challengeId: string
  response: string
  credentialId?: string
  answerExpiresAt: number
}

export type CeremonyDeps = {
  begin: (origin: string) => Promise<Prepared>
  /** Convex Auth's `signIn` from `useAuthActions`. */
  signIn: (
    provider: 'passkey',
    params: Record<string, string>
  ) => Promise<unknown>
  now?: () => number
  /**
   * Creating: where the lost passkey's id is kept across a reload
   * (`lib/passkey/lostPasskey.ts`). Without it, only for this page.
   */
  lost?: LostStore
  /**
   * Told when the held challenge is gone and a fetch for the next one
   * failed (a renewal, or the fetch after a run): the screen should stop
   * offering the button as ready.
   */
  onStale?: () => void
  /**
   * Creating or adding: true once the page is retired (another account's
   * sign-in reached this browser, and the full load was refused). Checked
   * before a challenge is asked for and before the system sheet: such a page
   * makes no passkey (`PAGE_RETIRED`).
   */
  retired?: () => boolean
  /**
   * Creating: true while the page holds a session. Checked at the tap,
   * before the system sheet: a signed-in page makes no passkey account, so
   * no passkey is saved for one (`ALREADY_SIGNED_IN`).
   */
  signedIn?: () => boolean
  /**
   * Whether a challenge may be fetched now without a tap (a renewal, or the
   * fetch after a closed sheet). False holds them back; true by default.
   */
  mayRenew?: () => boolean
  /** This client's deployment URL (or lazy getter) for press-turn allocation. */
  deploymentUrl?: string | (() => string | undefined)
  /** True only when this page read signed out from the server's answer. */
  serverSignedOut?: () => boolean
}

/**
 * Adding: the ceremony's deps with the add's own `finish` in place of
 * `signIn`. `finish` sends the answer; it resolves when the passkey was
 * added and rejects with the refusal (`data.code`) otherwise.
 */
export type AddCeremonyDeps = Omit<CeremonyDeps, 'signIn' | 'lost'> & {
  finish: (answer: AddAnswer) => Promise<unknown>
}

/** Renew a held challenge this long before it ends. */
export const RENEW_BEFORE_MS = 60_000

/** A challenge request with no answer by then is a failure, not a wait. */
export const BEGIN_TIMEOUT_MS = 15_000

/** The one resend of a lost answer needs this much of its challenge left. */
export const RESEND_MARGIN_MS = 10_000

/**
 * A held challenge is used for a tap only with this much left: time for the
 * system sheet and the answer. Renewal starts earlier (`RENEW_BEFORE_MS`),
 * so a tap during a renewal still has the old challenge.
 */
export const USE_MARGIN_MS = 30_000

/**
 * After the answer was sent: true when the server may have acted on it. Only
 * a server refusal carries a code; any other rejection, whatever its name
 * (an abort or a "not allowed" included), may come after the server acted.
 * "Cancelled" is true only before the send.
 */
function outcomeUnknown(error: unknown): boolean {
  return serverCode(error) === null
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          Object.assign(new Error('The passkey request did not answer.'), {
            name: 'TimeoutError',
          })
        ),
      ms
    )
    p.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}

/** True when the browser has WebAuthn at all. Never asks about the platform
 * authenticator: that answer was false in iOS Safari, where passkeys work. */
export { passkeysSupported }

function serverCode(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  return null
}

export function failureOf(error: unknown): PasskeyFailure {
  const code = serverCode(error)
  if (code) return { kind: 'refused', code }
  const name =
    error instanceof WebAuthnError
      ? ((error.cause as Error | undefined)?.name ?? error.name)
      : (error as Error | null)?.name
  if (name === 'NotAllowedError' || name === 'AbortError') {
    return { kind: 'cancelled' }
  }
  if (name === 'NotSupportedError') return { kind: 'unsupported' }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { kind: 'offline' }
  }
  return { kind: 'refused', code: 'PASSKEY_FAILED' }
}

/**
 * Adding: "cancelled" (the calm words) only when the device's create
 * step itself said not allowed (the helper wraps the create step's
 * errors), and a create step without support stops. Every other error
 * may follow a passkey the device saved: the helper lets errors after the
 * device answered through unwrapped, an abort can come from another
 * request, and the other create errors do not say.
 */
export function addFailureOf(error: unknown): PasskeyFailure {
  if (error instanceof WebAuthnError) {
    if (
      error.name === 'NotAllowedError' &&
      error.code === 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY'
    )
      return { kind: 'cancelled' }
    if (error.name === 'NotSupportedError') return { kind: 'unsupported' }
  }
  return { kind: 'refused', code: 'PASSKEY_FAILED' }
}

function withId<R extends PasskeyResult>(
  result: R,
  sent: { credentialId?: string } | null
): R {
  return sent?.credentialId
    ? { ...result, credentialId: sent.credentialId }
    : result
}

/**
 * The challenge `prepare` answers for a lost passkey kept from before a
 * reload: there is none, and no run uses it (the next tap returns `unknown`
 * with that passkey to sign in with).
 */
const NO_CHALLENGE: Prepared = {
  challengeId: '',
  expiresAt: 0,
  options: null as unknown as Prepared['options'],
}

function pageHidden(): boolean {
  return (
    typeof document !== 'undefined' && document.visibilityState === 'hidden'
  )
}

export function createCeremony(kind: 'add', deps: AddCeremonyDeps): Ceremony
export function createCeremony(
  kind: Exclude<PasskeyKind, 'add'>,
  deps: CeremonyDeps
): Ceremony
export function createCeremony(
  kind: PasskeyKind,
  deps: CeremonyDeps | AddCeremonyDeps
): Ceremony {
  const now = deps.now ?? Date.now
  let held: Prepared | null = null
  let fetching: Promise<Prepared> | null = null
  /** Ends the wait for the next renewal; null with none set. */
  let endWait: (() => void) | null = null
  let running = false
  /** Creating: this ceremony's answer made the account. */
  let made = false
  type Answer = {
    p: Prepared
    response: string
    credentialId?: string
    turn?: PressTurn | null
  }
  /**
   * Creating: the passkey whose answer was lost, once one was, and that
   * answer while it may still be sent once more (null once sent again).
   */
  let lost: (KeptPasskey & { answer: Answer | null }) | null = null
  const kept =
    kind === 'register' && 'lost' in deps ? (deps.lost?.read() ?? null) : null
  if (kept) lost = { ...kept, answer: null }

  /** Sets the lost passkey, here and in the store. */
  function keepLost(next: typeof lost) {
    lost = next
    if (kind !== 'register' || !('lost' in deps)) return
    if (next) {
      deps.lost?.write({
        credentialId: next.credentialId,
        answerExpiresAt: next.answerExpiresAt,
        challengeId: next.challengeId,
      })
    } else deps.lost?.clear()
  }

  /**
   * Creating only, in memory for the life of this page: when the device saved
   * a passkey and the server answered `PASSKEY_FAILED` (no account was made,
   * challenge marked retryable), keeping the attestation lets the next press
   * reuse that exact passkey instead of creating a second one on the device.
   */
  let retryAnswer: Answer | null = null
  let endRetry: (() => void) | null = null

  function clearRetry() {
    retryAnswer = null
    endRetry?.()
    endRetry = null
  }

  const retryUsable = () =>
    retryAnswer !== null &&
    earliestEndOf(retryAnswer.p) - now() > RESEND_MARGIN_MS

  function keepRetry(a: Answer) {
    clearRetry()
    endWait?.()
    endWait = null
    retryAnswer = a
    const due = earliestEndOf(a.p) - RESEND_MARGIN_MS
    endRetry = atTime(due, now, () => {
      if (retryAnswer !== a) return
      clearRetry()
      if (!pageHidden()) fetchAhead()
    })
  }

  /** Ends the device's step of the run under way; null with none open. */
  let endDevice: (() => void) | null = null
  /** Ends the current press's prompt-seen timer on teardown. */
  let endSeen: (() => void) | null = null

  // After dispose nothing more is fetched or scheduled: a fetch or a run
  // that ends later must not start renewals no screen is waiting for.
  let disposed = false

  /** Creating or adding on a retired page: no challenge, no system sheet. */
  const retiredHere = () => kind !== 'signIn' && deps.retired?.() === true

  /**
   * Creating: a page whose account is made, or that holds a session, asks
   * for no registration challenge on its own: none could make a passkey
   * (`run` refuses it as signed in), and each one counts against the
   * caller's challenge limits.
   */
  const noChallengeHere = () =>
    kind === 'register' && (made || deps.signedIn?.() === true)

  /** A challenge fetched with no tap, when the caller allows it. */
  function fetchAhead() {
    if (disposed || noChallengeHere() || deps.mayRenew?.() === false) return
    void prepare().catch(() => deps.onStale?.())
  }

  /**
   * Two local-clock bounds per held challenge:
   * - `earliestEnd` (`started + CHALLENGE_LIFE_MS`): conservative earliest time
   *   the challenge may expire on the server — used to decide freshness,
   *   usability, renewal scheduling, and lost-answer resend.
   * - `latestEnd` (arrival `now() + CHALLENGE_LIFE_MS`): conservative latest
   *   time a lost answer could still reach the server and make an account —
   *   used for `answerExpiresAt` so slow `begin()` responses never eat into
   *   `LATE_ANSWER_MARGIN_MS`.
   */
  const earliestEnd = new WeakMap<Prepared, number>()
  const latestEnd = new WeakMap<Prepared, number>()
  const earliestEndOf = (p: Prepared) => earliestEnd.get(p) ?? p.expiresAt
  const latestEndOf = (p: Prepared) =>
    latestEnd.get(p) ?? now() + CHALLENGE_LIFE_MS

  /** No renewal needed yet. */
  const fresh = (p: Prepared | null): p is Prepared =>
    p !== null && earliestEndOf(p) - now() > RENEW_BEFORE_MS
  /** Good for a tap now. */
  const usable = (p: Prepared | null): p is Prepared =>
    p !== null && earliestEndOf(p) - now() > USE_MARGIN_MS

  function schedule(p: Prepared) {
    // After a lost answer no challenge is ever used again: no renewals.
    if (disposed || lost) return
    endWait?.()
    const due = Math.max(now() + 1_000, earliestEndOf(p) - RENEW_BEFORE_MS)
    // The old challenge stays held, and usable, until the new one arrives.
    // A hidden page renews nothing: it asks again when it is shown
    // (`startPasskeyLoader`), so screens left open in the background do not
    // use up their network's challenges.
    // Before `due` the held challenge still counts as fresh and nothing would
    // be fetched, so a timer that fires early waits again (`atTime`).
    endWait = atTime(due, now, () => {
      if (pageHidden()) return
      fetchAhead()
    })
  }

  /** Fetches a challenge ahead of the tap. Safe to call again. */
  function prepare(): Promise<Prepared> {
    if (disposed) return Promise.reject(new Error('passkey ceremony closed'))
    if (retiredHere()) {
      clearRetry()
      return Promise.reject(
        Object.assign(new Error(PAGE_RETIRED), {
          data: { code: PAGE_RETIRED, message: PAGE_RETIRED },
        })
      )
    }
    // Its account is made here: no challenge, asked for or not.
    if (kind === 'register' && made) {
      return Promise.reject(
        Object.assign(new Error(ALREADY_SIGNED_IN), {
          data: { code: ALREADY_SIGNED_IN, message: ALREADY_SIGNED_IN },
        })
      )
    }
    // After a lost answer nothing is fetched: the next tap sends that answer
    // once more, or the screen signs in with that passkey.
    if (lost) return Promise.resolve(lostPrepared ?? NO_CHALLENGE)
    if (kind === 'register' && retryAnswer) {
      if (retryUsable()) return Promise.resolve(retryAnswer.p)
      clearRetry()
    }
    if (fresh(held)) return Promise.resolve(held)
    if (fetching) return fetching
    const started = now()
    fetching = withTimeout(deps.begin(window.location.origin), BEGIN_TIMEOUT_MS)
      .then((p) => {
        // Earliest possible expiry (`started + life`) bounds reuse/renewal/resend;
        // latest possible expiry (`arrived + life`) bounds `answerExpiresAt`.
        earliestEnd.set(p, started + CHALLENGE_LIFE_MS)
        latestEnd.set(p, now() + CHALLENGE_LIFE_MS)
        held = p
        schedule(p)
        return p
      })
      .finally(() => {
        fetching = null
      })
    return fetching
  }

  function start(p: Prepared) {
    return kind === 'signIn'
      ? startAuthentication({
          optionsJSON: p.options as PublicKeyCredentialRequestOptionsJSON,
        })
      : startRegistration({
          optionsJSON: p.options as PublicKeyCredentialCreationOptionsJSON,
        })
  }

  /** Adding: the answer to the add's own finish, never to `signIn`. */
  function deliver(a: Answer): Promise<unknown> {
    if ('finish' in deps) {
      return deps.finish({
        challengeId: a.p.challengeId,
        response: a.response,
        credentialId: a.credentialId,
        answerExpiresAt: latestEndOf(a.p),
      })
    }
    const params: Record<string, string> = {
      flow: kind,
      challengeId: a.p.challengeId,
      response: a.response,
      ...(kind === 'register' && a.p.account
        ? { address: a.p.account.contractId }
        : {}),
    }
    if (a.turn) bindParamsTurn(params, a.turn)
    return deps.signIn('passkey', params)
  }

  const lostResult = (credentialId: string): PasskeyResult => ({
    ok: false,
    failure: { kind: 'unknown' },
    credentialId,
  })

  /** The challenge of the lost answer, for `prepare` while it is lost. */
  let lostPrepared: Prepared | null = null

  /**
   * Sends one answer and reads the outcome. For a creating run whose outcome
   * is not known, it keeps the passkey as lost; `again` marks the one resend.
   */
  function send(a: Answer, again: boolean): Promise<PasskeyResult> {
    running = true
    let moved = false
    return deliver(a)
      .then(
        (answered): PasskeyResult => {
          if (kind === 'register') {
            keepLost(null)
            clearRetry()
            // Signed in now: no challenge is fetched or renewed after it.
            made = true
          }
          const signedInAccount =
            answered &&
            typeof answered === 'object' &&
            typeof (answered as { signedInAccount?: unknown })
              .signedInAccount === 'string' &&
            (answered as { signedInAccount: string }).signedInAccount.length > 0
              ? (answered as { signedInAccount: string }).signedInAccount
              : undefined
          return withId(
            {
              ok: true,
              ...(kind === 'register' && a.p.account
                ? { account: a.p.account }
                : {}),
              ...(signedInAccount ? { signedInAccount } : {}),
            },
            a
          )
        },
        (error: unknown): PasskeyResult => {
          if (isSuperseded(error)) {
            moved = true
            if (kind === 'register') {
              keepLost(null)
              clearRetry()
              if (error.created) made = true
            }
            return withId(
              {
                ok: false,
                failure: {
                  kind: 'superseded',
                  reason: error.reason,
                  created: error.created,
                },
              },
              a
            )
          }
          if (isMoved(error)) {
            moved = true
            if (kind === 'register') {
              // Answered on a page that loads afresh as the new account
              // (lib/auth/accountMove.ts): the account exists, nothing is
              // lost, and nothing goes on here.
              keepLost(null)
              clearRetry()
              throw error
            }
          }
          const code = serverCode(error)
          if (kind === 'register' && a.credentialId) {
            // The first send reached the server: the account may exist.
            if (again && code === 'CHALLENGE_USED') {
              clearRetry()
              keepLost({
                credentialId: a.credentialId,
                answerExpiresAt: latestEndOf(a.p),
                challengeId: a.p.challengeId,
                answer: null,
              })
              lostPrepared = a.p
              return lostResult(a.credentialId)
            }
            if (outcomeUnknown(error)) {
              clearRetry()
              keepLost({
                credentialId: a.credentialId,
                answerExpiresAt: latestEndOf(a.p),
                challengeId: a.p.challengeId,
                // Sent once more at most, while its challenge lasts.
                answer: again ? null : a,
              })
              lostPrepared = a.p
              return lostResult(a.credentialId)
            }
            // A refusal of this answer: no account was made with it.
            keepLost(null)
            // On a transient server failure (`PASSKEY_FAILED`), keep the
            // passkey attestation in memory while its challenge still lasts
            // so the next press reuses this passkey instead of making another.
            if (
              code === 'PASSKEY_FAILED' &&
              earliestEndOf(a.p) - now() > RESEND_MARGIN_MS
            ) {
              keepRetry(a)
            } else {
              clearRetry()
            }
          }
          if (outcomeUnknown(error)) {
            // Never "cancelled" after the send. Creating or adding: the
            // outcome is not known. Signing in: told as a lost sign-in
            // answer, as before (only creating ends `unknown`).
            const failure: PasskeyFailure =
              kind !== 'signIn'
                ? { kind: 'unknown' }
                : typeof navigator !== 'undefined' && navigator.onLine === false
                  ? { kind: 'offline' }
                  : { kind: 'refused', code: 'PASSKEY_FAILED' }
            return withId({ ok: false, failure }, a)
          }
          return withId({ ok: false, failure: failureOf(error) }, a)
        }
      )
      .finally(() => {
        running = false
        // Adding: the controller decides what comes after a sent answer.
        // A moved page is loading afresh and needs no new challenge.
        if (!lost && !retryUsable() && !moved && kind !== 'add') fetchAhead()
      })
  }

  function nextTapTurn(): PressTurn | null {
    if (kind === 'add') return null
    const store = readableStorage()
    if (!store) return null
    const deploymentUrl =
      typeof deps.deploymentUrl === 'function'
        ? deps.deploymentUrl()
        : deps.deploymentUrl
    try {
      return allocatePressTurn(store, {
        deploymentUrl,
        serverSignedOut: deps.serverSignedOut?.() === true,
      })
    } catch {
      // Storage blocked: `enter()` refuses with `SignInStorageUnavailable`.
      return null
    }
  }

  /**
   * Call from the tap. Returns null, and starts nothing, while a run is
   * going or when no usable challenge is held (one is then fetched; the
   * person taps again). After a creating run whose outcome is not known, the
   * next tap sends that same answer once more while its challenge lasts (the
   * server takes it if the first never arrived); after that, every tap
   * returns `unknown` with the passkey to sign in with, and no run ever
   * makes another passkey.
   */
  function run(options?: RunOptions): Promise<PasskeyResult> | null {
    if (running) return null
    // Before anything is sent or shown, a lost answer's resend included.
    if (retiredHere()) {
      clearRetry()
      return Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: PAGE_RETIRED },
      })
    }
    if (kind === 'register' && lost) {
      const a = lost.answer
      if (a && earliestEndOf(a.p) - now() > RESEND_MARGIN_MS) {
        lost.answer = null
        return send({ ...a, turn: nextTapTurn() }, true)
      }
      return Promise.resolve(lostResult(lost.credentialId))
    }
    // Signed in here: no new passkey (a lost answer's resend, above, makes
    // none). The server refuses the account with the same code.
    if (kind === 'register' && deps.signedIn?.() === true) {
      clearRetry()
      return Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: ALREADY_SIGNED_IN },
      })
    }
    // Transient server failure (`PASSKEY_FAILED`) after this page already made
    // a passkey: resend that exact passkey attestation while its challenge
    // lasts instead of opening the system sheet to make a second passkey.
    if (kind === 'register' && retryAnswer) {
      const a = retryAnswer
      if (earliestEndOf(a.p) - now() > RESEND_MARGIN_MS) {
        if (options?.stopped?.() === true) {
          return Promise.resolve({
            ok: false,
            failure: { kind: 'stopped' },
            ...(a.credentialId ? { credentialId: a.credentialId } : {}),
          })
        }
        clearRetry()
        return send({ ...a, turn: nextTapTurn() }, true)
      }
      clearRetry()
    }
    // The library checks again before any prompt, and only for a function:
    // where it says no (WebKit on Linux, whose PublicKeyCredential is an
    // object), this is the same answer as no passkeys, never a failure.
    if (!passkeysSupported() || !browserSupportsWebAuthn()) {
      running = true
      const seen = startPromptSeen()
      endSeen = seen.end
      return seen.wait().then((): PasskeyResult => {
        if (endSeen === seen.end) endSeen = null
        running = false
        return { ok: false, failure: { kind: 'unsupported' } }
      })
    }
    if (!usable(held)) {
      fetchAhead()
      return null
    }
    const ready = held
    held = null
    // Allocate the press turn synchronously at the tap, before the OS sheet
    // opens, so a press in another tab during the OS prompt wins cleanly.
    const tapTurn = nextTapTurn()
    // WebAuthn starts here, inside the tap.
    running = true
    let cancelled = false
    const device = start(ready)
    const seen = startPromptSeen(now)
    endSeen = seen.end
    const ended = new Promise<never>((_, reject) => {
      endDevice = () => {
        endDevice = null
        cancelled = true
        seen.end()
        // The browser closes its sheet; the run ends here even where it
        // does not answer. A later answer of the device is not sent.
        WebAuthnAbortService.cancelCeremony()
        reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))
      }
    })
    return Promise.race([device, ended]).then(
      (r): PasskeyResult | Promise<PasskeyResult> => {
        endDevice = null
        seen.end()
        if (endSeen === seen.end) endSeen = null
        // Let go while the device answered (a sign-out): the answer is not
        // sent, so no account and no session come of it, in any tab. Limit:
        // once `send` has started, the sign-in goes on, and every tab of
        // this browser takes its session.
        if (kind === 'register' && options?.stopped?.() === true) {
          running = false
          fetchAhead()
          return {
            ok: false,
            failure: { kind: 'stopped' },
            ...(typeof r.id === 'string' ? { credentialId: r.id } : {}),
          }
        }
        return send(
          {
            p: ready,
            response: JSON.stringify(r),
            credentialId: typeof r.id === 'string' ? r.id : undefined,
            turn: tapTurn,
          },
          false
        )
      },
      (error: unknown): PasskeyResult | Promise<PasskeyResult> => {
        endDevice = null
        fetchAhead()
        const failure = kind === 'add' ? addFailureOf(error) : failureOf(error)
        const instant =
          kind === 'signIn' &&
          !cancelled &&
          failure.kind === 'cancelled' &&
          seen.instant()
        const result: PasskeyResult = instant
          ? { ok: false, failure, instant: true }
          : { ok: false, failure }
        if (cancelled) {
          if (endSeen === seen.end) endSeen = null
          running = false
          return result
        }
        return seen.wait().then(() => {
          if (endSeen === seen.end) endSeen = null
          running = false
          return result
        })
      }
    )
  }

  function dispose() {
    disposed = true
    endWait?.()
    endWait = null
    endSeen?.()
    endSeen = null
    clearRetry()
  }

  return {
    prepare,
    run,
    dispose,
    isRunning: () => running,
    /** Whether the system sheet is up: nothing was answered or sent yet. */
    atDevice: () => endDevice !== null,
    /**
     * Closes the system sheet for the person: the run ends `cancelled`.
     * False, with nothing done, once the device has answered.
     */
    cancel() {
      if (!endDevice) return false
      endDevice()
      return true
    },
    /**
     * Creating: the passkey whose answer was lost (the outcome is not known),
     * to sign in with; null otherwise. While set, no run makes a passkey.
     */
    lostCredential: () => lost?.credentialId ?? null,
    /** Creating: the lost passkey with its answer's end, for a bound sign-in. */
    lostPasskey: (): KeptPasskey | null =>
      lost
        ? {
            credentialId: lost.credentialId,
            answerExpiresAt: lost.answerExpiresAt,
            challengeId: lost.challengeId,
          }
        : null,
    /**
     * Creating: forget the lost passkey (here and across a reload) so the
     * next tap may make a new one; a challenge is fetched for it. Only with
     * an answer that this passkey made no account here: the bound sign-in's
     * `noAccount` (which comes only once the lost answer can no longer
     * arrive), or the server's `none` (`lostPasskeyOutcome`). Without one,
     * the lost answer may have made the account, and a new passkey would make
     * a second one. Returns whether it forgot.
     */
    forgetLost(answer: PasskeyResult | LostOutcome): boolean {
      if (kind !== 'register' || !lost) return false
      if (answer.credentialId !== lost.credentialId) return false
      const none =
        'outcome' in answer
          ? answer.outcome === 'none'
          : !answer.ok && answer.noAccount === true
      if (!none) return false
      keepLost(null)
      lostPrepared = null
      fetchAhead()
      return true
    },
    /**
     * Whether a usable challenge is held, so a tap starts WebAuthn at once.
     * Never on a retired page: a screen that asks it then fetches again, and
     * hears `PAGE_RETIRED`.
     */
    hasFresh: () =>
      !disposed &&
      !retiredHere() &&
      (usable(held) ||
        (kind === 'register' && (lost !== null || retryUsable()))),
  }
}

export type Ceremony = {
  prepare(): Promise<Prepared>
  run(options?: RunOptions): Promise<PasskeyResult> | null
  dispose(): void
  isRunning(): boolean
  atDevice(): boolean
  cancel(): boolean
  lostCredential(): string | null
  lostPasskey(): KeptPasskey | null
  forgetLost(answer: PasskeyResult | LostOutcome): boolean
  hasFresh(): boolean
}
