'use client'

import { useEffect } from 'react'
import { useConvex } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { dropSavedTips } from './signOut/savedTipNote'

/**
 * A passkey reader's practice key, renewed quietly when the app opens
 * signed in (at most every 10 minutes, shell/firstTipBar.ts), and the
 * server's word of a reader's saved first tip, for as long as the page is
 * open (shell/savedTip.ts). The saved tips an earlier sign-out here is still
 * to drop are asked for on these pages too: whoever is here now, the reader
 * who signed out was told so. Loaded and drawn by SignOutWatch only with the
 * first tip on, for a signed-in reader. Draws nothing.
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
  useEffect(() => dropSavedTips(), [])
  useEffect(() => {
    let gone = false
    let stop = () => {}
    void import('./savedTip').then(({ hearSavedTip }) => {
      if (gone) return
      const saved = convex.watchQuery(api.savedTips.mine)
      const hear = () => {
        try {
          const answer = saved.localQueryResult()
          if (answer !== undefined) hearSavedTip(answer)
        } catch {
          // A server without this answer: nothing is said of a saved tip.
        }
      }
      stop = saved.onUpdate(hear)
      hear()
    })
    return () => {
      gone = true
      stop()
    }
  }, [convex])
  return null
}
