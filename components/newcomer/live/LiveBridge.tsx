'use client'

import { useEffect } from 'react'
import { useConvex } from 'convex/react'
import { useAuthActions, useAuthToken } from '@convex-dev/auth/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { NewcomerError } from '../services'
import { joinLiveServices } from './services'
import { sessionToken } from './storedToken'

/**
 * Convex Auth's `signIn` for the first tip, on a page load that may already
 * have held an account. A sign-in that ends as another account retires the
 * page (lib/auth/accountMove.ts), which then loads again as that account:
 * it fails here, so the flow starts no tip on this page. A passkey made
 * here (`register`) is a new account, whose sign-in goes on: failing it
 * would keep the passkey as lost, and the page is retired all the same.
 */
export async function signInHere(
  convex: Pick<GatedConvexClient, 'bound'>,
  signIn: () => Promise<{ signingIn: boolean }>,
  made = false
) {
  const result = await signIn()
  if (result.signingIn && convex.bound && !made) {
    const { tokenAccount } = await import('@/lib/auth/accountMove')
    if (tokenAccount(sessionToken()) !== convex.bound)
      throw new NewcomerError('failed', 'another account')
  }
  return result
}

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
  const { signIn } = useAuthActions()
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
      signIn: (provider, params) =>
        signInHere(
          convex as GatedConvexClient,
          () => signIn(provider, params),
          params.flow === 'register'
        ),
      token: bridgeToken,
    })
  }, [convex, signIn])
  return null
}
