'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation } from 'convex/react'
import { useAuthActions } from '@convex-dev/auth/react'
import { api } from '@/convex/_generated/api'
import { signInSession } from '@/lib/auth/session'
import {
  createCeremony,
  type PasskeyKind,
  type PasskeyResult,
  type Prepared,
} from '@/lib/passkey/ceremony'

/**
 * Creates an account with a passkey, or signs in with one, through Convex
 * Auth's own `signIn('passkey', …)`: the session and its confirmation are the
 * same as a password's. The challenge is fetched when the screen mounts, so
 * `run` (called from the tap) opens the system sheet at once. A second run
 * while one is going returns null. On success the session holds
 * "confirming" until the backend answers the new token.
 */
export function usePasskeyAuth(kind: PasskeyKind) {
  const { signIn } = useAuthActions()
  const beginRegistration = useMutation(api.passkeys.beginRegistration)
  const beginSignIn = useMutation(api.passkeys.beginSignIn)
  const [pending, setPending] = useState(false)
  const deps = useRef({ signIn, beginRegistration, beginSignIn })
  useEffect(() => {
    deps.current = { signIn, beginRegistration, beginSignIn }
  })
  const ceremony = useRef<ReturnType<typeof createCeremony> | null>(null)

  useEffect(() => {
    const c = createCeremony(kind, {
      begin: (origin) =>
        (kind === 'register'
          ? deps.current.beginRegistration({ origin })
          : deps.current.beginSignIn({ origin })) as Promise<Prepared>,
      signIn: (provider, params) => deps.current.signIn(provider, params),
    })
    ceremony.current = c
    // Ahead of the tap; a failure here is retried by the tap itself.
    void c.prepare().catch(() => {})
    return () => {
      c.dispose()
      if (ceremony.current === c) ceremony.current = null
    }
  }, [kind])

  /** Call from the tap handler, with nothing awaited before it. */
  const run = useCallback((): Promise<PasskeyResult> | null => {
    const c = ceremony.current
    if (!c) return null
    const started = c.run()
    if (!started) return null
    setPending(true)
    return started
      .then((result) => {
        if (result.ok) signInSession.markSignedIn()
        return result
      })
      .finally(() => setPending(false))
  }, [])

  return { run, pending }
}
