'use client'

import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'

/**
 * The Shelf did not load from the account. What this browser has stays on
 * screen below this notice; Try again asks the account again.
 */
export function FailedNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <Notice
      tone="failure"
      live
      title="Your shelf did not load."
      action={
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      }
    >
      What is saved in this browser shows below.
    </Notice>
  )
}
