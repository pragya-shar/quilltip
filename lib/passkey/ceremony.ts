/**
 * A passkey ceremony in the browser: create an account, or sign in.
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
 */
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import { isMoved } from '@/lib/auth/moved'
import { passkeysSupported } from './support'
import { PAGE_RETIRED } from './pageRetired'

import {
  CHALLENGE_LIFE_MS,
  type KeptPasskey,
  type LostOutcome,
  type LostStore,
} from './lostPasskey'

export type PasskeyKind = 'register' | 'signIn'

export type Prepared = {
  challengeId: string
  expiresAt: number
  options:
    | PublicKeyCredentialCreationOptionsJSON
    | PublicKeyCredentialRequestOptionsJSON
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
 * `credentialId`: the passkey the run used, when one was made or chosen
 * (base64url). After a creating run whose outcome is not known, it is the
 * passkey to sign in with (`beginSignIn({ credentialId })`), never a reason
 * to create another.
 */
export type PasskeyResult =
  | { ok: true; credentialId?: string }
  | {
      ok: false
      failure: PasskeyFailure
      credentialId?: string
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
   * Creating: true once the page is retired (another account's session
   * reached this browser, and the full load was refused). Read before a
   * challenge is asked for and before the system sheet: such a page makes
   * no passkey (`PAGE_RETIRED`).
   */
  retired?: () => boolean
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
 * True when the server may have acted on the answer: no refusal came back
 * (only a server refusal carries a code).
 */
function outcomeUnknown(error: unknown): boolean {
  return serverCode(error) === null && failureOf(error).kind !== 'cancelled'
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

export function createCeremony(kind: PasskeyKind, deps: CeremonyDeps) {
  const now = deps.now ?? Date.now
  let held: Prepared | null = null
  let fetching: Promise<Prepared> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  type Answer = { p: Prepared; response: string; credentialId?: string }
  /**
   * Creating: the passkey whose answer was lost, once one was, and that
   * answer while it may still be sent once more (null once sent again).
   */
  let lost: (KeptPasskey & { answer: Answer | null }) | null = null
  const kept = kind === 'register' ? (deps.lost?.read() ?? null) : null
  if (kept) lost = { ...kept, answer: null }

  /** Sets the lost passkey, here and in the store. */
  function keepLost(next: typeof lost) {
    lost = next
    if (kind !== 'register') return
    if (next) {
      deps.lost?.write({
        credentialId: next.credentialId,
        answerExpiresAt: next.answerExpiresAt,
        challengeId: next.challengeId,
      })
    } else deps.lost?.clear()
  }

  // After dispose nothing more is fetched or scheduled: a fetch or a run
  // that ends later must not start renewals no screen is waiting for.
  let disposed = false

  /** Creating on a retired page: no challenge, no system sheet. */
  const retiredHere = () => kind === 'register' && deps.retired?.() === true

  /** When each held challenge ends by this page's clock. */
  const endsHere = new WeakMap<Prepared, number>()

  /** No renewal needed yet. */
  const fresh = (p: Prepared | null): p is Prepared =>
    p !== null && p.expiresAt - now() > RENEW_BEFORE_MS
  /** Good for a tap now. */
  const usable = (p: Prepared | null): p is Prepared =>
    p !== null && p.expiresAt - now() > USE_MARGIN_MS

  function schedule(p: Prepared) {
    // After a lost answer no challenge is ever used again: no renewals.
    if (disposed || lost) return
    if (timer) clearTimeout(timer)
    const wait = Math.max(1_000, p.expiresAt - now() - RENEW_BEFORE_MS)
    // The old challenge stays held, and usable, until the new one arrives.
    // A hidden page renews nothing: it asks again when it is shown
    // (`startPasskeyLoader`), so screens left open in the background do not
    // use up their network's challenges.
    timer = setTimeout(() => {
      if (pageHidden()) return
      void prepare().catch(() => deps.onStale?.())
    }, wait)
  }

  /** Fetches a challenge ahead of the tap. Safe to call again. */
  function prepare(): Promise<Prepared> {
    if (disposed) return Promise.reject(new Error('passkey ceremony closed'))
    if (retiredHere()) {
      return Promise.reject(
        Object.assign(new Error(PAGE_RETIRED), {
          data: { code: PAGE_RETIRED, message: PAGE_RETIRED },
        })
      )
    }
    // After a lost answer nothing is fetched: the next tap sends that answer
    // once more, or the screen signs in with that passkey.
    if (lost) return Promise.resolve(lostPrepared ?? NO_CHALLENGE)
    if (fresh(held)) return Promise.resolve(held)
    if (fetching) return fetching
    fetching = withTimeout(deps.begin(window.location.origin), BEGIN_TIMEOUT_MS)
      .then((p) => {
        // It was issued before it arrived: it ends at most its life from now.
        endsHere.set(p, now() + CHALLENGE_LIFE_MS)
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
    return kind === 'register'
      ? startRegistration({
          optionsJSON: p.options as PublicKeyCredentialCreationOptionsJSON,
        })
      : startAuthentication({
          optionsJSON: p.options as PublicKeyCredentialRequestOptionsJSON,
        })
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
    return deps
      .signIn('passkey', {
        flow: kind,
        challengeId: a.p.challengeId,
        response: a.response,
      })
      .then(
        (): PasskeyResult => {
          if (kind === 'register') keepLost(null)
          return withId({ ok: true }, a)
        },
        (error: unknown): PasskeyResult => {
          if (kind === 'register' && isMoved(error)) {
            // Answered on a page that loads afresh as the new account
            // (lib/auth/accountMove.ts): the account exists, nothing is
            // lost, and nothing goes on here.
            keepLost(null)
            throw error
          }
          const code = serverCode(error)
          if (kind === 'register' && a.credentialId) {
            // The first send reached the server: the account may exist.
            if (again && code === 'CHALLENGE_USED') {
              keepLost({
                credentialId: a.credentialId,
                answerExpiresAt: endsHere.get(a.p) ?? now() + CHALLENGE_LIFE_MS,
                challengeId: a.p.challengeId,
                answer: null,
              })
              return lostResult(a.credentialId)
            }
            if (outcomeUnknown(error)) {
              keepLost({
                credentialId: a.credentialId,
                answerExpiresAt: endsHere.get(a.p) ?? now() + CHALLENGE_LIFE_MS,
                challengeId: a.p.challengeId,
                // Sent once more at most, while its challenge lasts.
                answer: again ? null : a,
              })
              lostPrepared = a.p
              return lostResult(a.credentialId)
            }
            // A refusal of this answer: no account was made with it.
            keepLost(null)
          }
          return withId({ ok: false, failure: failureOf(error) }, a)
        }
      )
      .finally(() => {
        running = false
        if (!disposed && !lost) void prepare().catch(() => deps.onStale?.())
      })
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
  function run(): Promise<PasskeyResult> | null {
    if (running) return null
    // Before anything is sent or shown, a lost answer's resend included.
    if (retiredHere()) {
      return Promise.resolve({
        ok: false,
        failure: { kind: 'refused', code: PAGE_RETIRED },
      })
    }
    if (kind === 'register' && lost) {
      const a = lost.answer
      if (a && a.p.expiresAt - now() > RESEND_MARGIN_MS) {
        lost.answer = null
        return send(a, true)
      }
      return Promise.resolve(lostResult(lost.credentialId))
    }
    // The library checks again before any prompt, and only for a function:
    // where it says no (WebKit on Linux, whose PublicKeyCredential is an
    // object), this is the same answer as no passkeys, never a failure.
    if (!passkeysSupported() || !browserSupportsWebAuthn()) {
      return Promise.resolve({ ok: false, failure: { kind: 'unsupported' } })
    }
    if (!usable(held)) {
      if (!disposed) void prepare().catch(() => deps.onStale?.())
      return null
    }
    const ready = held
    held = null
    // WebAuthn starts here, inside the tap.
    running = true
    return start(ready).then(
      (r) =>
        send(
          {
            p: ready,
            response: JSON.stringify(r),
            credentialId: typeof r.id === 'string' ? r.id : undefined,
          },
          false
        ),
      (error: unknown): PasskeyResult => {
        running = false
        if (!disposed) void prepare().catch(() => deps.onStale?.())
        return { ok: false, failure: failureOf(error) }
      }
    )
  }

  function dispose() {
    disposed = true
    if (timer) clearTimeout(timer)
    timer = null
  }

  return {
    prepare,
    run,
    dispose,
    isRunning: () => running,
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
      if (!disposed) void prepare().catch(() => deps.onStale?.())
      return true
    },
    /** Whether a usable challenge is held, so a tap starts WebAuthn at once. */
    hasFresh: () =>
      !disposed && (usable(held) || (kind === 'register' && lost !== null)),
  }
}
