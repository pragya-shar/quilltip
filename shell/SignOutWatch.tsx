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
  // With the first tip on, a signed-in reader's practice key is renewed
  // quietly. The switch is a build constant: with it off this is `null`,
  // and nothing below is in the build.
  return process.env.NEXT_PUBLIC_FIRST_TIP === 'passkey' && isAuthenticated ? (
    <QuietRenewal />
  ) : null
}

/**
 * A passkey reader's practice key, renewed quietly when the app opens
 * signed in (at most every 10 minutes, shell/firstTipBar.ts). Mounted only
 * with the first tip on; its code loads after it mounts.
 */
function QuietRenewal() {
  const convex = useConvex()
  useEffect(() => {
    void Promise.all([
      import('./firstTipBar'),
      import('@/components/newcomer/live/services'),
    ]).then(([bar, live]) => {
      live.joinLiveServices({ convex })
      bar.renewPracticeKeyQuietly()
    })
  }, [convex])
  return null
}
