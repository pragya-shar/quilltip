'use client'

import { Button } from '@/system/components/Button'
import { Heading } from '@/system/components/Heading'
import { TestnetNote } from '@/system/components/TestnetNote'
import { TextLink } from '@/system/components/TextLink'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { LEGAL_CONTACT_EMAIL } from '@/lib/copy/legal-shared'
import { POCKET } from '@/shell/navigation'

/**
 * Delete account: how to ask, what deleting removes and what it cannot.
 * Quilltip cannot delete an account from the app yet, so this sheet
 * has no delete button: it says how to ask, and nothing here deletes
 * anything. When the backend can delete safely, a typed confirmation and
 * the button arrive here, never on a link.
 */
export default function DeleteAccountSheet({ close }: SheetBodyProps) {
  return (
    <div className="qt-you__delete">
      <p className="qt-you__plain">
        You cannot delete your account from the app yet. To ask us to delete it,
        write to{' '}
        <TextLink href={`mailto:${LEGAL_CONTACT_EMAIL}`}>
          {LEGAL_CONTACT_EMAIL}
        </TextLink>{' '}
        from the email address on your account.
      </p>

      <p className="qt-you__plain">
        An account that holds money cannot be deleted: a balance, or earnings on
        their way or ready to withdraw.{' '}
        <TextLink href={POCKET.href}>See your balance</TextLink>
      </p>

      <Heading level={3} variant="section">
        What deleting removes
      </Heading>
      <ul className="qt-you__list">
        <li>Your name, handle, line and photo.</li>
        <li>Your sign-in, and the lines you kept.</li>
        <li>Your drafts.</li>
      </ul>

      <Heading level={3} variant="section">
        What it cannot remove
      </Heading>
      <ul className="qt-you__list">
        <li>Tips already sent. They are final.</li>
        <li>
          Articles you published. A published article cannot be deleted from
          Quilltip, and a permanent copy of one cannot be removed at all.
        </li>
      </ul>
      <p className="qt-you__plain">Deleting cannot be undone.</p>

      <TestnetNote />
      <Button variant="secondary" block onClick={close}>
        Keep my account
      </Button>
    </div>
  )
}
