'use client'

import { useEffect } from 'react'
import { useConvex } from 'convex/react'
import { useAuthToken } from '@convex-dev/auth/react'
import { useSignInAfterSignOut } from '@/hooks/auth/useSignInAfterSignOut'
import { joinLiveServices } from './services'

/** The session's token as the mounted bridges see it, and how many are
 * mounted. With none mounted the getter answers null, so nothing of an
 * earlier session outlives its bridge: the services then read the token
 * Convex Auth stores, and send only if it names the request's reader. */
let latestToken: string | null = null
let mounted = 0

/** What the live services read: the token while a bridge is mounted. */
export const bridgeToken = (): string | null =>
  mounted > 0 ? latestToken : null

/**
 * Hands the live services what only React holds: the page's Convex client,
 * Convex Auth's `signIn` and the session's token. Mounted by the first-tip
 * sheet when its services are the live ones (a fixture installs its own),
 * and by the article bar while a first tip opens there, after the sheet
 * closed. Draws nothing.
 */
export default function LiveBridge() {
  const convex = useConvex()
  // A session still held here ends first (lib/auth/signOutFirst.ts); the
  // first tip that asked for this sign-in keeps its own record and flow.
  const signIn = useSignInAfterSignOut({ keepFirstTip: true })
  const token = useAuthToken()
  useEffect(() => {
    // Signed out: null at once.
    latestToken = token
  }, [token])
  useEffect(() => {
    mounted += 1
    return () => {
      mounted -= 1
      if (mounted === 0) latestToken = null
    }
  }, [])
  useEffect(() => {
    joinLiveServices({
      convex,
      signIn: (provider, params) => signIn(provider, params),
      token: bridgeToken,
    })
  }, [convex, signIn])
  return null
}
