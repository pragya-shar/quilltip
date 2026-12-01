'use client'

import { useEffect } from 'react'
import { useConvex } from 'convex/react'

/**
 * A passkey reader's practice key, renewed quietly when the app opens
 * signed in (at most every 10 minutes, shell/firstTipBar.ts). Loaded and
 * drawn by SignOutWatch only with the first tip on, for a signed-in reader.
 * Draws nothing.
 */
export default function QuietRenewal() {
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
