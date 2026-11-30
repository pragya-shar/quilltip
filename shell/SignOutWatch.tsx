'use client'

import { useEffect } from 'react'
import { useConvex, useConvexAuth } from 'convex/react'
import { markSignedIn } from './signOut/state'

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
  const { isAuthenticated, isLoading } = useConvexAuth()
  const convex = useConvex()
  useEffect(() => {
    if (isLoading) return
    if (isAuthenticated) {
      markSignedIn(storage())
      // A passkey reader's practice key, renewed quietly at app open (at
      // most every 10 minutes). Only with the first tip on: the build
      // constant keeps it, and its code, out of the build when off.
      if (process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey')
        void Promise.all([
          import('./firstTipBar'),
          import('@/components/newcomer/live/services'),
        ]).then(([bar, live]) => {
          live.joinLiveServices({ convex })
          bar.renewPracticeKeyQuietly()
        })
      return
    }
    let alive = true
    void import('./signOut/session').then((m) => {
      if (alive) void m.settleSignedOut(storage())
    })
    return () => {
      alive = false
    }
  }, [isAuthenticated, isLoading, convex])
  return null
}
