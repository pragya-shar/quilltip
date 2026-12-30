'use client'

import { useCallback, useEffect, useRef } from 'react'
import { useAuthActions } from '@convex-dev/auth/react'
import { useConvex } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'
import { endDroppedSession } from '@/lib/auth/pressTurn'
import {
  BROWSER_SIGNED_IN_NOW,
  keepSignInEmail,
} from '@/lib/auth/supersededCopy'
import { tokenAccount } from '@/lib/auth/tokenSubject'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { SignOutViewerContext, useSignOutViewer } from '@/shell/signOut/viewer'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { focusDestination } from '@/system/inputModality'

export type AnotherAccountPanelProps = {
  /** Same-site path to open if the person continues with the signed-in account. */
  destination: string
  /** Current /signin URL (with query string) to reload after signing out. */
  signInUrl: string
  /** Email already typed on /signin; kept on "Sign out first", never password. */
  typedEmail: string
}

function storedJwt(url: string): string | null {
  try {
    const key = `__convexAuthJWT_${url.replace(/[^a-zA-Z0-9]/g, '')}`
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

/**
 * Shown on an open /signin tab once another tab signs into an account.
 * Never names the other account, creates no second session, lets the person
 * either continue with the signed-in account or run the normal sign-out flow
 * (including any unsaved-work warnings) while keeping only their typed email.
 */
export default function AnotherAccountPanel({
  destination,
  signInUrl,
  typedEmail,
}: AnotherAccountPanelProps) {
  const convex = useConvex() as GatedConvexClient
  const { signOut } = useAuthActions()
  const outerViewer = useSignOutViewer()
  const noticeRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    focusDestination(noticeRef.current)
  }, [])

  const viewer = useCallback(async () => {
    const fromShell = await outerViewer().catch(() => null)
    if (fromShell) return fromShell
    return tokenAccount(storedJwt(convex.url))
  }, [outerViewer, convex.url])

  const signOutCurrent = useCallback(async () => {
    // Keep the typed email at the confirmed press: SignInPage can trigger a
    // fresh load as soon as the session leaves storage, before leaveHere returns.
    keepSignInEmail(typedEmail)
    const jwt = storedJwt(convex.url)
    if (jwt) await endDroppedSession(convex.url, jwt)
    await signOut()
  }, [convex.url, signOut, typedEmail])

  return (
    <div className="qt-signin" data-another-account="">
      <div ref={noticeRef} tabIndex={-1} className="qt-signin__notice">
        <Notice tone="info" live>
          {BROWSER_SIGNED_IN_NOW}
        </Notice>
      </div>
      <Button
        variant="primary"
        size="l"
        block
        onClick={() => window.location.assign(destination)}
      >
        Continue with the signed-in account
      </Button>
      <SignOutViewerContext.Provider value={viewer}>
        <SignOutControl
          signOut={signOutCurrent}
          signedOutTo={signInUrl}
          label="Sign out first"
          variant="secondary"
          size="l"
          block
          onUnverified={() => keepSignInEmail('')}
        />
      </SignOutViewerContext.Provider>
    </div>
  )
}
