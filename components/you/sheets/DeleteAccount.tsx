'use client'

import { useSyncExternalStore } from 'react'
import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { MoneyFigure } from '@/system/components/MoneyFigure'
import { TestnetNote } from '@/system/components/TestnetNote'
import { TextLink } from '@/system/components/TextLink'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { LEGAL_CONTACT_EMAIL } from '@/lib/copy/legal-shared'
import { useBalanceReading } from '@/shell/balance'
import { figuresShown, paymentsStore } from '@/lib/payments/store'
import { POCKET } from '@/shell/navigation'
import { sheetStack } from '@/shell/sheetStack'
import { FEEDBACK_SHEET } from '../sheetIds'

/**
 * Delete account: what deleting removes and what it cannot, and the one
 * thing the person can do now, which is to ask. Quilltip cannot delete an
 * account from the app yet, so nothing here deletes: "Ask to delete my
 * account" opens the feedback form as a deletion request from this
 * account. When the backend can delete safely, a typed confirmation and a
 * real delete arrive here, never on a link.
 *
 * The balance comes from the shell's one reading (`useBalanceReading`),
 * which shows figures only while the payments store is bound to the
 * session the token names. When it shows money held, the sheet says so
 * with the figure and the testnet line; otherwise it states the rule.
 * A balance of nothing but practice money (the money layer's `holds:
 * 'practice'`, read from its store here: this sheet loads on its own, so
 * the first load carries none of it) has no cash value and can only be
 * tipped away, so it keeps no account from being deleted; money of the
 * reader's own does. Earnings are not in that reading, so the rule
 * about them is always stated.
 */
/** Whose money the balance is, only while the figures are shown. */
const holdsNow = () => {
  const s = paymentsStore.get()
  return figuresShown(s) ? (s.balance?.holds ?? null) : null
}
const noHolds = () => null
/** Tipping is stopped while a passkey of the account is being removed. */
const stoppedNow = () => {
  const s = paymentsStore.get()
  return figuresShown(s) && !!s.balance?.backupClosed
}

export default function DeleteAccountSheet({ close }: SheetBodyProps) {
  const reading = useBalanceReading()
  const held =
    reading.auth === 'signed-in' &&
    reading.status === 'ready' &&
    reading.available !== null &&
    reading.available.cents > 0
      ? reading.available
      : null
  const holds = useSyncExternalStore(paymentsStore.subscribe, holdsNow, noHolds)
  const practiceOnly = held !== null && holds === 'practice'
  const stopped = useSyncExternalStore(
    paymentsStore.subscribe,
    stoppedNow,
    () => false
  )
  const ask = () => {
    close()
    sheetStack.open(FEEDBACK_SHEET, { request: 'delete' })
  }
  return (
    <div className="qt-you__delete">
      <p className="qt-you__plain">
        Quilltip cannot delete an account from the app yet. You can send a
        request to delete it. Sending it deletes nothing.
      </p>

      {held ? (
        <div className="qt-you__held">
          <MoneyFigure
            value={held}
            status="ready"
            size="s"
            label={stopped ? 'In your balance' : 'Ready to tip'}
          />
          {practiceOnly ? (
            <p className="qt-you__plain">
              This is practice money. It does not keep the account from being
              deleted. Earnings on their way or ready to withdraw do.{' '}
              <TextLink href={POCKET.href}>See your balance</TextLink>
            </p>
          ) : (
            <p className="qt-you__plain">
              This account holds money, so it cannot be deleted. Earnings on
              their way or ready to withdraw also keep an account from being
              deleted. <TextLink href={POCKET.href}>See your balance</TextLink>
            </p>
          )}
          <TestnetNote short />
        </div>
      ) : (
        <p className="qt-you__plain">
          An account that holds its own money cannot be deleted: a balance, or
          earnings on their way or ready to withdraw. Practice money does not
          count. <TextLink href={POCKET.href}>See your balance</TextLink>
        </p>
      )}

      <Heading level={3} variant="section">
        What deleting removes
      </Heading>
      <ul className="qt-you__list">
        <li>Your name, line and photo.</li>
        <li>Your handle is retired. No one else can ever take it.</li>
        <li>Your sign-in, and the lines you kept.</li>
        <li>Your drafts.</li>
      </ul>

      <Heading level={3} variant="section">
        What it cannot remove
      </Heading>
      <ul className="qt-you__list">
        <li>Tips already sent. They are final.</li>
        <li>
          Articles you published. They stay published, and a permanent copy can
          never be removed.
        </li>
      </ul>
      <p className="qt-you__plain">Deleting cannot be undone.</p>

      <Button variant="secondary" block onClick={ask}>
        Send a deletion request
      </Button>
      <p className="qt-you__plain">
        You can also write to{' '}
        <TextLink href={`mailto:${LEGAL_CONTACT_EMAIL}`}>
          {LEGAL_CONTACT_EMAIL}
        </TextLink>
        .
      </p>
    </div>
  )
}
