'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConvex, useConvexAuth } from 'convex/react'
import { ConvexHttpClient } from 'convex/browser'
import { useAuthActions } from '@convex-dev/auth/react'
import type { PasskeyKind, PasskeyResult } from '@/lib/passkey/ceremony'
import type { PasskeyFlow } from '@/lib/passkey/flow'

/**
 * Creates an account with a passkey, or signs in with one, through Convex
 * Auth's own `signIn('passkey', …)`: the session and its confirmation are the
 * same as a password's.
 *
 * Nothing of the ceremony loads with the page. Once the page knows it is
 * signed out, the flow's code is loaded and its challenge fetched, so `run`
 * (called from the tap) opens the system sheet at once. While a held session
 * is still being checked (a page opened as a sign-out ends), nothing is
 * loaded or asked: a heavier first load or a request then raced that check,
 * and the page could take the reader for signed in and leave.
 *
 * The challenge goes over plain HTTP with no session, not through the
 * page's Convex client: that client counts every request in flight as
 * unsaved, so leaving the page would ask "Leave page?". A run before the
 * flow has loaded, or while one is going, returns null. The same flow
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
  const flow = useRef<PasskeyFlow | null>(null)

  useEffect(() => {
    if (!signedOut) return
    let gone = false
    let made: PasskeyFlow | null = null
    void import('@/lib/passkey/flow')
      .then(({ createPasskeyFlow }) => {
        if (gone) return
        let http: ConvexHttpClient | null = null
        made = createPasskeyFlow(kind, {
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
        })
        flow.current = made
        // Ahead of the tap; a failure here is retried by the tap itself.
        return made.prepare()
      })
      .catch(() => {})
    return () => {
      gone = true
      made?.dispose()
      if (flow.current === made) flow.current = null
    }
  }, [signedOut, kind, convex])

  /** Call from the tap handler, with nothing awaited before it. */
  const run = useCallback((): Promise<PasskeyResult> | null => {
    const started = flow.current?.run() ?? null
    if (!started) return null
    setPending(true)
    return started.finally(() => setPending(false))
  }, [])

  return { run, pending }
}
