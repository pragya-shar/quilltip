'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useConvex } from 'convex/react'
import { useSignIn } from './useSignIn'
import type { AuthFailure } from '@/lib/auth/authErrors'
import type {
  PasskeyFailure,
  PasskeyKind,
  PasskeyResult,
} from '@/lib/passkey/ceremony'
import { passkeysSupported } from '@/lib/passkey/support'
import type { FlowLoader, LoaderState } from '@/lib/passkey/loader'

const noLoader = () => () => {}
const idle = (): LoaderState => 'idle'
/** Same bound as `LOAD_TIMEOUT_MS` in `lib/passkey/loader.ts`. */
const AUTH_LOAD_TIMEOUT_MS = 20_000

/**
 * Creates an account with a passkey, or signs in with one, through Convex
 * Auth's own `signIn('passkey', …)`: the session and its confirmation are the
 * same as a password's.
 *
 * Nothing of the ceremony loads with the page. Once the page knows it is
 * signed out, the flow's code is loaded and its challenge fetched
 * (`lib/passkey/loader.ts`), so a tap once `ready` opens the system sheet
 * at once. While a held session is still being checked (a page opened as a
 * sign-out ends), nothing is loaded or asked: a heavier first load or a
 * request then raced that check, and the page could take the reader for
 * signed in and leave.
 *
 * A browser without WebAuthn loads nothing and asks for no challenge: it is
 * offered the email form alone (`usePasskeySupported`), and a challenge it
 * cannot use would only spend the server's shared challenge window.
 *
 * `state` is for the button: busy while `idle` or `loading`; after
 * `failed`, a tap loads again; `busy` (creating) means this network has
 * made enough accounts for now, asked again later by itself or on a tap;
 * `unavailable` means the server refuses passkeys on this page, so no tap
 * is offered; `retired` (creating) means the page was signed out by another
 * account's session, so only a full load goes on. `run` returns null unless
 * `ready` with a fresh challenge.
 *
 * The challenge goes over plain HTTP with no session, not through the
 * page's Convex client: that client counts every request in flight as
 * unsaved, so leaving the page would ask "Leave page?". The same flow
 * without React is `createPasskeyFlow` (`lib/passkey/flow.ts`).
 */
export function usePasskeyAuth(
  kind: Exclude<PasskeyKind, 'add'>,
  { enabled = true }: { enabled?: boolean } = {}
) {
  const convex = useConvex()
  const signIn = useSignIn()
  const { isLoading, isAuthenticated } = useVisibleAuth()
  // `enabled` false: nothing loads and no challenge is asked for (a screen
  // that does not yet know passkeys can be made here).
  const signedOut = enabled && !isLoading && !isAuthenticated
  const [pending, setPending] = useState(false)
  const signInRef = useRef(signIn)
  useEffect(() => {
    signInRef.current = signIn
  })
  const [loader, setLoader] = useState<FlowLoader | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const failureOfRef = useRef<
    ((failure: PasskeyFailure) => AuthFailure | null) | null
  >(null)

  useEffect(() => {
    if (!signedOut || !passkeysSupported()) return
    let gone = false
    let failed = false
    let stop: (() => void) | null = null
    let made: FlowLoader | null = null
    const timeout = setTimeout(() => {
      if (gone || made) return
      gone = true
      failed = true
      setLoadFailed(true)
    }, AUTH_LOAD_TIMEOUT_MS)
    void import('@/lib/passkey/authLoader')
      .then(({ startAuthPasskeyLoader }) => {
        clearTimeout(timeout)
        if (gone) return
        const started = startAuthPasskeyLoader({
          kind,
          convex,
          doc: document,
          signIn: (provider, params) => signInRef.current(provider, params),
        })
        if (!started) return
        made = started.loader
        stop = started.stop
        failureOfRef.current = started.failureOf
        setLoadFailed(false)
        setLoader(made)
      })
      .catch(() => {
        clearTimeout(timeout)
        if (!gone) {
          failed = true
          setLoadFailed(true)
        }
      })
    return () => {
      clearTimeout(timeout)
      gone = true
      stop?.()
      if (made) setLoader((current) => (current === made ? null : current))
      if (failed) setLoadFailed(false)
    }
  }, [signedOut, kind, convex, retry])

  const liveState = useSyncExternalStore(
    loader?.subscribe ?? noLoader,
    loader?.state ?? idle,
    idle
  )
  const state: LoaderState = !signedOut
    ? 'idle'
    : loader
      ? liveState
      : loadFailed
        ? 'failed'
        : 'idle'

  /** Call from the tap handler, with nothing awaited before it. */
  const run = useCallback((): Promise<PasskeyResult> | null => {
    if (!loader && loadFailed) {
      setLoadFailed(false)
      setRetry((n) => n + 1)
      return null
    }
    const started = loader?.run() ?? null
    if (!started) return null
    setPending(true)
    return started.finally(() => setPending(false))
  }, [loader, loadFailed])

  /** Closes the system sheet of the run under way, which then ends
   * `cancelled`; false once the device has answered. */
  const cancel = useCallback(() => loader?.cancel() ?? false, [loader])

  /** Sign-in failure copy loaded alongside the flow, synchronously ready
   * before the button leaves its busy state. */
  const failureOf = useCallback(
    (failure: PasskeyFailure): AuthFailure | null =>
      failureOfRef.current ? failureOfRef.current(failure) : null,
    []
  )

  return { run, cancel, pending, state, failureOf }
}
