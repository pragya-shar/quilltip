'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'

/**
 * Drafts written on this browser while signed out. They move to the
 * account only when the writer taps, never by signing in alone: the
 * browser may be shared.
 */
export function DeskOnDevice({
  count,
  onAdd,
}: {
  count: number
  onAdd: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Notice
      tone="info"
      title={
        count === 1
          ? '1 draft on this device'
          : `${count} drafts on this device`
      }
      action={
        <Button
          variant="secondary"
          loading={busy}
          onClick={async () => {
            setBusy(true)
            try {
              await onAdd()
            } finally {
              setBusy(false)
            }
          }}
        >
          Add to your account
        </Button>
      }
    >
      Written here while signed out. Add {count === 1 ? 'it' : 'them'} to keep{' '}
      {count === 1 ? 'it' : 'them'} on every device.
    </Notice>
  )
}
