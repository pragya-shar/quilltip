'use client'

import { useEffect, useState, useSyncExternalStore } from 'react'
import { paymentsStore } from '@/lib/payments/store'

/**
 * Whose account this page is: the user id, `null` signed out, `undefined`
 * while that is not settled. It is the shell's one reading of auth and of
 * the session token (`PaymentsShell` keeps both in the store, with no
 * payments engine), so it stays known when payments fail.
 */
export function accountNow(): string | null | undefined {
  const { auth, session } = paymentsStore.get()
  if (auth === 'signed-out') return null
  if (auth === 'loading') return undefined
  return session?.split('|')[0] || undefined
}

/**
 * `accountNow`, for what a screen keeps or asks for one person. A sign-in, a
 * sign-out and another account are each told, and between two accounts it is
 * `undefined` once: what was asked for the first is let go before anything
 * is asked for the second, so no answer is ever another person's.
 */
export function useAccount(): string | null | undefined {
  const now = useSyncExternalStore(
    paymentsStore.subscribe,
    accountNow,
    () => undefined
  )
  const [held, setHeld] = useState(now)
  useEffect(() => setHeld(now), [now])
  return held === now ? now : undefined
}
