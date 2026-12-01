'use client'

import { useEffect } from 'react'
import { useConvex } from 'convex/react'
import { useAuthActions } from '@convex-dev/auth/react'
import { joinLiveServices } from './services'

/**
 * Hands the live services what only React holds: the page's Convex client
 * and Convex Auth's `signIn`. Mounted by the first-tip sheet when its
 * services are the live ones (a fixture installs its own). Draws nothing.
 */
export default function LiveBridge() {
  const convex = useConvex()
  const { signIn } = useAuthActions()
  useEffect(() => {
    joinLiveServices({
      convex,
      signIn: (provider, params) => signIn(provider, params),
    })
  }, [convex, signIn])
  return null
}
