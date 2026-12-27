'use client'

import { lazy, Suspense, useEffect } from 'react'
import { useVisibleAuth } from '@/lib/auth/privateView'
import { markSignedIn } from './signOut/state'

/** The quiet key renewal, only with the first tip on: the switch is a build
 * constant, so with it off this is `null` and nothing of it is built in. */
const QuietRenewal =
  process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey'
    ? lazy(() => import('./QuietRenewal'))
    : null

const storage = () => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/**
 * Keeps sign-out whole (shell/signOut/session.ts): while signed in it keeps
 * the "signed in here" marker; signed out, on this load or after a change,
 * it removes wallet records and, if the marker is there, runs the cleanups.
 * That work loads only then, after the first paint. Renders nothing.
 */
export function SignOutWatch() {
  const { isAuthenticated, isLoading } = useVisibleAuth()
  useEffect(() => {
    if (isLoading) return
    if (isAuthenticated) {
      markSignedIn(storage())
      return
    }
    let alive = true
    void import('./signOut/session').then((m) => {
      if (alive) void m.settleSignedOut(storage())
    })
    return () => {
      alive = false
    }
  }, [isAuthenticated, isLoading])
  return QuietRenewal && isAuthenticated ? (
    <Suspense fallback={null}>
      <QuietRenewal />
    </Suspense>
  ) : null
}
