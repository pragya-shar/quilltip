'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { Notice } from '@/system/components/Notice'
import type { DeskDraft } from '@/lib/drafts/desk'
import { ADD_TO_ACCOUNT } from '@/lib/drafts/status'
import { DeskDraftName } from './DeskDraftName'

/**
 * Drafts written on this browser while signed out. They move to the
 * account only when the writer taps, never by signing in alone: the
 * browser may be shared. With more than one, only those the writer
 * chooses: one of them may be someone else's, or the older version of a
 * draft that the writer went on with.
 */
export function DeskOnDevice({
  drafts,
  onAdd,
}: {
  drafts: readonly DeskDraft[]
  onAdd: (drafts: readonly DeskDraft[]) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set())
  const one = drafts.length === 1
  const chosen = one ? drafts : drafts.filter((d) => marked.has(d.key))
  const mark = (key: string, on: boolean) =>
    setMarked((now) => {
      const next = new Set(now)
      if (on) next.add(key)
      else next.delete(key)
      return next
    })
  return (
    <Notice
      tone="info"
      title={
        one
          ? '1 draft on this device'
          : `${drafts.length} drafts on this device`
      }
      action={
        <Button
          variant="secondary"
          loading={busy}
          unavailable={chosen.length ? undefined : 'Choose a draft first.'}
          onClick={async () => {
            setBusy(true)
            try {
              await onAdd(chosen)
            } finally {
              setBusy(false)
              setMarked(new Set())
            }
          }}
        >
          {ADD_TO_ACCOUNT}
        </Button>
      }
    >
      {one
        ? 'Written here while signed out. Add it to keep it on every device.'
        : 'Written here while signed out. Choose the ones to keep on every device.'}
      <ul className="qt-write-desk__choose">
        {drafts.map((draft) => (
          <li key={draft.key}>
            {one ? (
              <DeskDraftName draft={draft} />
            ) : (
              <label>
                <input
                  type="checkbox"
                  checked={marked.has(draft.key)}
                  disabled={busy}
                  onChange={(event) => mark(draft.key, event.target.checked)}
                />
                <DeskDraftName draft={draft} />
              </label>
            )}
          </li>
        ))}
      </ul>
    </Notice>
  )
}
