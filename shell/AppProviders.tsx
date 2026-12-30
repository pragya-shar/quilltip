'use client'

import { useState, type ReactNode } from 'react'
import { ConvexAuthProvider } from '@convex-dev/auth/react'
import {
  AuthSessionProvider,
  GatedConvexClient,
} from '@/components/providers/AuthSessionProvider'
import { authStorage } from './prePaint'
import { BalanceSourceContext } from './balance'
import { useLiveBalance } from './liveBalance'
import { LiveSignOutViewer } from './signOut/liveViewer'
import { SignOutWatch } from './SignOutWatch'

// The same deployment and the same Convex Auth storage key as the legacy
// pages, so a session survives the full page load between the two.
const convex = new GatedConvexClient(process.env.NEXT_PUBLIC_CONVEX_URL!)

/**
 * The application's providers: Convex with auth, the one auth state, the
 * balance source the bar and the Pocket read, and who is signing out.
 * They render their children on the server as they are; nothing here waits
 * or suspends, so content is in the first response.
 */
export function AppProviders({ children }: { children: ReactNode }) {
  // The page's client, or the one that takes its place when the page load
  // is retired (lib/auth/accountMove.ts): the same provider with a new
  // client re-renders, so nothing below loses its state.
  const [client, swap] = useState(convex)
  client.swap = swap
  return (
    <ConvexAuthProvider client={client} storage={authStorage()}>
      <AuthSessionProvider client={client}>
        <BalanceSourceContext.Provider value={useLiveBalance}>
          <LiveSignOutViewer>{children}</LiveSignOutViewer>
        </BalanceSourceContext.Provider>
        <SignOutWatch />
      </AuthSessionProvider>
    </ConvexAuthProvider>
  )
}
