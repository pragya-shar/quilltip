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
import { useSignIn } from './useSignIn'
import type { PasskeyKind, PasskeyResult } from '@/lib/passkey/ceremony'
import { passkeysSupported } from '@/lib/passkey/support'
import { clientRetired } from '@/lib/passkey/pageRetired'
import {
  startPasskeyLoader,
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
  const { isLoading, isAuthenticated } = useConvexAuth()
  // `enabled` false: nothing loads and no challenge is asked for (a screen
  // that does not yet know passkeys can be made here).
  const signedOut = enabled && !isLoading && !isAuthenticated
  const [pending, setPending] = useState(false)
  const signInRef = useRef(signIn)
  useEffect(() => {
    signInRef.current = signIn
  })
  const [loader, setLoader] = useState<FlowLoader | null>(null)

  useEffect(() => {
    if (!signedOut) return
    let http: ConvexHttpClient | null = null
    const started = startPasskeyLoader({
      supported: passkeysSupported,
      doc: document,
      loadFlow: (onStale) =>
        import('@/lib/passkey/flow').then(({ createPasskeyFlow }) =>
          createPasskeyFlow(kind, {
            // Made at the first fetch, inside it: with no client (a page
            // without a backend) the fetch is refused and the tap tries
            // again, and the screen still draws.
            convex: {
              mutation: async (fn, args) => {
                http ??= new ConvexHttpClient(convex.url)
                // A pass-through: the flow pairs each function with its args.
                return http.mutation(fn, args as never)
              },
            },
            signIn: (provider, params) => signInRef.current(provider, params),
            // A renewal that failed: the button stops reading ready.
            onStale,
            // Creating: a page another account's session retired makes no
            // passkey. The provider's client is the page's gate; a retired
            // page holds a fresh client that is retired too.
            retired: () => clientRetired(convex),
          })
        ),
    })
    if (!started) return
    const made = started.loader
    setLoader(made)
    return () => {
      started.stop()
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

  /** Closes the system sheet of the run under way, which then ends
   * `cancelled`; false once the device has answered. */
  const cancel = useCallback(() => loader?.cancel() ?? false, [loader])

  return { run, cancel, pending, state }
}
