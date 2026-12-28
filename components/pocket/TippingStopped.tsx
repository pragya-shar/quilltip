'use client'

import { Button } from '@/system/components/Button'
import type { BalanceView } from '@/lib/pocket/types'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'
import { PASSKEYS_SHEET } from '../you/sheetIds'
import { stoppedWords, TIPPING_STOPPED } from './stoppedWords'

/**
 * Tipping is stopped while a passkey of this account is being removed, or
 * after one changed outside Quilltip. Above the figures, so a writer reads it
 * too. A press only where the person has something to do or to read: it opens
 * their passkeys over the balance.
 */
export function TippingStopped({
  closed,
}: {
  closed: NonNullable<BalanceView['backupClosed']>
}) {
  const { body, label } = stoppedWords(closed)
  return (
    <section
      className="qt-pocket__closing qt-pocket__stopped"
      aria-label={TIPPING_STOPPED}
    >
      <p className="qt-pocket__closing-title">{TIPPING_STOPPED}</p>
      <p className="qt-pocket__fine">{body}</p>
      {label ? (
        <Button
          variant="primary"
          {...warmSheet(PASSKEYS_SHEET)}
          onClick={() => sheetStack.open(PASSKEYS_SHEET)}
        >
          {label}
        </Button>
      ) : null}
    </section>
  )
}
