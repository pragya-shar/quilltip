'use client'

import { useVisibleAuth } from '@/lib/auth/privateView'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  CONFIRM_MS,
  authPhase,
  signInSession,
  type AuthPhase,
} from '@/lib/auth/session'
import { atTime } from '@/lib/scheduling/atTime'

/**
 * Who is here, with the moment after a sign-in read as "confirming" rather
 * than "signed out" while the backend has not answered the new token yet.
 * Surfaces that gate on sign-in read this, never `isAuthenticated` alone.
 */
export function useAuthPhase(): AuthPhase {
  const auth = useVisibleAuth()
  const since = useSyncExternalStore(
    signInSession.subscribe,
    signInSession.confirmingSince,
    () => null
  )
  const [now, setNow] = useState(() => Date.now())
  const phase = authPhase(auth, since, now)
  useEffect(() => {
    if (phase === 'signed-in') signInSession.settle()
    if (phase !== 'confirming' || since === null) return
    // Re-read when the confirming window ends, never before: an early read
    // still says confirming, and nothing would read again.
    return atTime(since + CONFIRM_MS, Date.now, () => setNow(Date.now()))
  }, [phase, since])
  return phase
}
