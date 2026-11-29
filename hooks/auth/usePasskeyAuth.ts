'use client'

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useConvex, useConvexAuth } from 'convex/react'
import { ConvexHttpClient } from 'convex/browser'
import { useAuthActions } from '@convex-dev/auth/react'
import type { PasskeyKind, PasskeyResult } from '@/lib/passkey/ceremony'
import { passkeysSupported } from '@/lib/passkey/support'
import {
  createFlowLoader,
  type FlowLoader,
  type LoaderState,
} from '@/lib/passkey/loader'

const noLoader = () => () => {}
const idle = (): LoaderState => 'idle'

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
 * `failed`, a tap loads again; `unavailable` means the server refuses
 * passkeys on this page, so no tap is offered. `run` returns null unless
 * `ready` with a fresh challenge.
 *
 * The challenge goes over plain HTTP with no session, not through the
 * page's Convex client: that client counts every request in flight as
 * unsaved, so leaving the page would ask "Leave page?". The same flow
 * without React is `createPasskeyFlow` (`lib/passkey/flow.ts`).
 */
export function usePasskeyAuth(kind: PasskeyKind) {
  const convex = useConvex()
  const { signIn } = useAuthActions()
  const { isLoading, isAuthenticated } = useConvexAuth()
  const signedOut = !isLoading && !isAuthenticated
  const [pending, setPending] = useState(false)
  const signInRef = useRef(signIn)
  useEffect(() => {
    signInRef.current = signIn
  })
  const [loader, setLoader] = useState<FlowLoader | null>(null)

  useEffect(() => {
    if (!signedOut || !passkeysSupported()) return
    let http: ConvexHttpClient | null = null
    const made = createFlowLoader(() =>
      import('@/lib/passkey/flow').then(({ createPasskeyFlow }) =>
        createPasskeyFlow(kind, {
          // Made at the first fetch, inside it: with no client (a page
          // without a backend) the fetch is refused and the tap tries
          // again, and the screen still draws.
          convex: {
            mutation: async (fn, args) => {
              http ??= new ConvexHttpClient(convex.url)
              return http.mutation(fn, args)
            },
          },
          signIn: (provider, params) => signInRef.current(provider, params),
          // A renewal that failed: the button stops reading ready.
          onStale: () => made.refresh(),
        })
      )
    )
    setLoader(made)
    made.start()
    // Timers are held back in a hidden tab or a sleeping phone: on return,
    // a challenge that ended is fetched again before the next tap.
    const onVisible = () => {
      if (document.visibilityState === 'visible') made.refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      made.dispose()
      setLoader((current) => (current === made ? null : current))
    }
  }, [signedOut, kind, convex])

  const state = useSyncExternalStore(
    loader?.subscribe ?? noLoader,
    loader?.state ?? idle,
    idle
  )

  /** Call from the tap handler, with nothing awaited before it. */
  const run = useCallback((): Promise<PasskeyResult> | null => {
    const started = loader?.run() ?? null
    if (!started) return null
    setPending(true)
    return started.finally(() => setPending(false))
  }, [loader])

  return { run, pending, state }
}
