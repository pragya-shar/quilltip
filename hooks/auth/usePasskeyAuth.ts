'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useConvex } from 'convex/react'
import { useAuthActions } from '@convex-dev/auth/react'
import type { PasskeyKind, PasskeyResult } from '@/lib/passkey/ceremony'
import { createPasskeyFlow, type PasskeyFlow } from '@/lib/passkey/flow'

/**
 * Creates an account with a passkey, or signs in with one, through Convex
 * Auth's own `signIn('passkey', …)`: the session and its confirmation are the
 * same as a password's. The challenge is fetched when the screen mounts, so
 * `run` (called from the tap) opens the system sheet at once. A second run
 * while one is going returns null. The same flow without React is
 * `createPasskeyFlow` (`lib/passkey/flow.ts`).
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
    const f = createPasskeyFlow(kind, {
      convex,
      signIn: (provider, params) => signInRef.current(provider, params),
    })
    flow.current = f
    // Ahead of the tap; a failure here is retried by the tap itself.
    void f.prepare().catch(() => {})
    return () => {
      f.dispose()
      if (flow.current === f) flow.current = null
    }
  }, [kind, convex])

  /** Call from the tap handler, with nothing awaited before it. */
  const run = useCallback((): Promise<PasskeyResult> | null => {
    const started = flow.current?.run() ?? null
    if (!started) return null
    setPending(true)
    return started.finally(() => setPending(false))
  }, [])

  return { run, pending }
}
