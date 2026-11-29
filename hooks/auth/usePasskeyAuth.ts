'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConvex, useConvexAuth } from 'convex/react'
import { ConvexHttpClient } from 'convex/browser'
import { useAuthActions } from '@convex-dev/auth/react'
import type { PasskeyKind, PasskeyResult } from '@/lib/passkey/ceremony'
import { createPasskeyFlow, type PasskeyFlow } from '@/lib/passkey/flow'

/**
 * Creates an account with a passkey, or signs in with one, through Convex
 * Auth's own `signIn('passkey', …)`: the session and its confirmation are the
 * same as a password's. The challenge is fetched once the screen is up and
 * signed out, so `run` (called from the tap) opens the system sheet at once.
 * It is fetched
 * over plain HTTP with no session, not through the page's Convex client:
 * that client counts every request in flight as unsaved, so a mount-time
 * fetch made leaving the page ask "Leave page?" and rode on a session that
 * was being signed out. A second run while one is going returns null. The
 * same flow without React is `createPasskeyFlow` (`lib/passkey/flow.ts`).
 */
export function usePasskeyAuth(kind: PasskeyKind) {
  const convex = useConvex()
  const { signIn } = useAuthActions()
  const [pending, setPending] = useState(false)
  const signInRef = useRef(signIn)
  useEffect(() => {
    signInRef.current = signIn
  })
  const flow = useRef<PasskeyFlow | null>(null)

  useEffect(() => {
    let http: ConvexHttpClient | null = null
    const f = createPasskeyFlow(kind, {
      // Made at the first fetch, inside it: with no client (a page without
      // a backend) the fetch is refused and the tap tries again, and the
      // screen still draws.
      convex: {
        mutation: async (fn, args) => {
          http ??= new ConvexHttpClient(convex.url)
          return http.mutation(fn, args)
        },
      },
      signIn: (provider, params) => signInRef.current(provider, params),
    })
    flow.current = f
    return () => {
      f.dispose()
      if (flow.current === f) flow.current = null
    }
  }, [kind, convex])

  // Ahead of the tap, once the page knows it is signed out. While a held
  // session is still being checked (a page opened as a sign-out ends),
  // nothing is asked: a request then raced the session's own check. A tap
  // before this fetches the challenge itself.
  const { isLoading, isAuthenticated } = useConvexAuth()
  const signedOut = !isLoading && !isAuthenticated
  useEffect(() => {
    if (signedOut) void flow.current?.prepare().catch(() => {})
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
