/**
 * A passkey ceremony in the browser: create an account, or sign in.
 *
 * Safari may refuse WebAuthn when anything was awaited between the tap and
 * the call, so the server's challenge is fetched ahead (`prepare`, when the
 * screen opens) and renewed before it ends; `run` is called from the tap
 * handler and starts `navigator.credentials.create` or `get` at once. Only
 * when no fresh challenge is held does `run` fetch one first (a fallback
 * that a strict browser may refuse; the person then taps again).
 *
 * A challenge is used once: after every run, successful or not, a new one
 * is fetched.
 */
import {
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from '@simplewebauthn/browser'
import { passkeysSupported } from './support'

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

export type PasskeyResult =
  | { ok: true }
  | { ok: false; failure: PasskeyFailure }

export type CeremonyDeps = {
  begin: (origin: string) => Promise<Prepared>
  /** Convex Auth's `signIn` from `useAuthActions`. */
  signIn: (
    provider: 'passkey',
    params: Record<string, string>
  ) => Promise<unknown>
  now?: () => number
  /**
   * Told when the held challenge is gone and a fetch for the next one
   * failed (a renewal, or the fetch after a run): the screen should stop
   * offering the button as ready.
   */
  onStale?: () => void
}

/** Renew a held challenge this long before it ends. */
export const RENEW_BEFORE_MS = 60_000

/** A challenge request with no answer by then is a failure, not a wait. */
export const BEGIN_TIMEOUT_MS = 15_000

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

export function createCeremony(kind: PasskeyKind, deps: CeremonyDeps) {
  const now = deps.now ?? Date.now
  let held: Prepared | null = null
  let fetching: Promise<Prepared> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false

  // After dispose nothing more is fetched or scheduled: a fetch or a run
  // that ends later must not start renewals no screen is waiting for.
  let disposed = false

  const fresh = (p: Prepared | null): p is Prepared =>
    p !== null && p.expiresAt - now() > RENEW_BEFORE_MS

  function schedule(p: Prepared) {
    if (disposed) return
    if (timer) clearTimeout(timer)
    const wait = Math.max(1_000, p.expiresAt - now() - RENEW_BEFORE_MS)
    timer = setTimeout(() => {
      held = null
      void prepare().catch(() => deps.onStale?.())
    }, wait)
  }

  /** Fetches a challenge ahead of the tap. Safe to call again. */
  function prepare(): Promise<Prepared> {
    if (disposed) return Promise.reject(new Error('passkey ceremony closed'))
    if (fresh(held)) return Promise.resolve(held)
    if (fetching) return fetching
    fetching = withTimeout(deps.begin(window.location.origin), BEGIN_TIMEOUT_MS)
      .then((p) => {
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

  /**
   * Call from the tap. Returns null when a run is already going.
   */
  function run(): Promise<PasskeyResult> | null {
    if (running) return null
    if (!passkeysSupported()) {
      return Promise.resolve({ ok: false, failure: { kind: 'unsupported' } })
    }
    running = true
    const ready = fresh(held) ? held : null
    held = null
    // With a fresh challenge, WebAuthn starts here, inside the tap.
    const credential = ready
      ? start(ready).then((r) => ({ p: ready, r }))
      : prepare().then((p) => {
          held = null
          return start(p).then((r) => ({ p, r }))
        })
    return credential
      .then(({ p, r }) =>
        deps.signIn('passkey', {
          flow: kind,
          challengeId: p.challengeId,
          response: JSON.stringify(r),
        })
      )
      .then(
        (): PasskeyResult => ({ ok: true }),
        (error: unknown): PasskeyResult => ({
          ok: false,
          failure: failureOf(error),
        })
      )
      .finally(() => {
        running = false
        if (!disposed) void prepare().catch(() => deps.onStale?.())
      })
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
    /** Whether a fresh challenge is held, so a tap starts WebAuthn at once. */
    hasFresh: () => !disposed && fresh(held),
  }
}
