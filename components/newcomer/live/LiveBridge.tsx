'use client'

import { useEffect } from 'react'
import { useConvex } from 'convex/react'
import { useAuthActions, useAuthToken } from '@convex-dev/auth/react'
import { joinLiveServices } from './services'

/** The session's token as the last mounted bridge saw it. */
let latestToken: string | null = null

/**
 * Hands the live services what only React holds: the page's Convex client,
 * Convex Auth's `signIn` and the session's token. Mounted by the first-tip
 * sheet when its services are the live ones (a fixture installs its own),
 * and by the article bar while a first tip opens there, after the sheet
 * closed. Draws nothing.
 */
export default function LiveBridge() {
  const convex = useConvex()
  const { signIn } = useAuthActions()
  const token = useAuthToken()
  useEffect(() => {
    latestToken = token
  }, [token])
  useEffect(() => {
    joinLiveServices({
      convex,
      signIn: (provider, params) => signIn(provider, params),
      token: () => latestToken,
    })
  }, [convex, signIn])
  return null
}
