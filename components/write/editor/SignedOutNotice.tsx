'use client'

import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import { useConvex } from 'convex/react'
import type { GatedConvexClient } from '@/components/providers/AuthSessionProvider'

/**
 * No one is signed in while a writer's draft is open (the session ended,
 * or they signed out elsewhere): what is true, and the way back to this
 * draft. On a page retired by an account change (lib/auth/accountMove.ts)
 * the way back is a full load of the page, offered here once its own load
 * was refused. `notSaved` is the not-saved sentence when the words could
 * not be kept on this device. `inAccount`: the draft is only in an
 * account (its address opened signed out), and nothing of it is here.
 */
export function SignedOutNotice({
  onSignIn,
  notSaved,
  inAccount = false,
}: {
  onSignIn: () => void
  notSaved?: string
  inAccount?: boolean
}) {
  const retired = (useConvex() as GatedConvexClient).retired
  return (
    <Notice
      tone={notSaved ? 'failure' : 'info'}
      live
      title="You are signed out"
      action={
        retired ? (
          <Button variant="primary" onClick={() => window.location.reload()}>
            Load the page again
          </Button>
        ) : (
          <Button variant="primary" onClick={onSignIn}>
            Sign in
          </Button>
        )
      }
    >
      {notSaved ??
        (inAccount
          ? 'This draft is in an account. Sign in to open it.'
          : 'Your words are kept. Words not yet in your account are saved on this device. Sign in to keep writing this draft.')}
    </Notice>
  )
}
