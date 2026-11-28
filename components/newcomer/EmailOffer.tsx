'use client'

import { useState } from 'react'
import { Button } from '@/system/components/Button'
import { IconButton } from '@/system/components/IconButton'
import { CloseIcon } from '@/system/icons'
import { words } from './words'

/** Remembered in this browser: the offer is made once. */
export const EMAIL_OFFER_KEY = 'quilltip:email-offered'

function seen(): boolean {
  try {
    return window.localStorage.getItem(EMAIL_OFFER_KEY) !== null
  } catch {
    return false
  }
}
function remember() {
  try {
    window.localStorage.setItem(EMAIL_OFFER_KEY, String(Date.now()))
  } catch {
    // Without storage the offer may come again; nothing worse.
  }
}

/**
 * After a passkey reader's first tip, once: an email brings back the
 * profile on a new phone, never money (Quilltip cannot move a reader's
 * money). A slot, not a step: it waits beside the reading until the
 * reader adds an email or closes it.
 */
export function EmailOffer({ onAdd }: { onAdd: () => void }) {
  const [open, setOpen] = useState(() => !seen())
  if (!open) return null
  return (
    <aside className="qt-newcomer-email" aria-labelledby="qt-newcomer-email">
      <div className="qt-newcomer-email__words">
        <h2 id="qt-newcomer-email" className="qt-newcomer-email__title">
          {words.emailTitle}
        </h2>
        <p className="qt-newcomer-email__body">{words.emailBody}</p>
      </div>
      <Button
        variant="secondary"
        onClick={() => {
          remember()
          setOpen(false)
          onAdd()
        }}
      >
        {words.emailAction}
      </Button>
      <IconButton
        icon={CloseIcon}
        label={words.emailClose}
        variant="plain"
        onClick={() => {
          remember()
          setOpen(false)
        }}
      />
    </aside>
  )
}
