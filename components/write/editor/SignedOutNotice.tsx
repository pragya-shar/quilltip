'use client'

import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'

/**
 * No one is signed in while a writer's draft is open (the session ended,
 * or they signed out elsewhere): what is true, and the way back to this
 * draft.
 */
export function SignedOutNotice({ onSignIn }: { onSignIn: () => void }) {
  return (
    <Notice
      tone="info"
      live
      title="You are signed out"
      action={
        <Button variant="primary" onClick={onSignIn}>
          Sign in
        </Button>
      }
    >
      Your words are kept. Words not yet in your account are saved on this
      device. Sign in to keep writing this draft.
    </Notice>
  )
}
