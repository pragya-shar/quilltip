'use client'

import type { ReactNode } from 'react'
import { Button } from './Button'

type ChoicesProps = {
  /** What the choice is about, first: the chosen line, a title, a name. */
  lead?: ReactNode
  /** One plain sentence on why these are the choices. */
  note?: ReactNode
  /** The ways forward, in order: `Choice` (./Choice), `CopyLinkChoice`
   * (./CopyLinkChoice). */
  children: ReactNode
  /** The last, full-width way out. It only closes; nothing else changes. */
  dismissLabel?: string
  onDismiss: () => void
}

/**
 * A sheet body that offers ways forward instead of doing one thing: the lead,
 * one sentence, the choices in order, then a full-width way out. Nothing in it
 * acts by itself; every choice waits for a press.
 *
 *   <Choices lead={line} note="This browser cannot tip from your balance."
 *     onDismiss={close}>
 *     <CopyLinkChoice primary href={address}>Copy link to this line</CopyLinkChoice>
 *   </Choices>
 */
export function Choices({
  lead,
  note,
  children,
  dismissLabel = 'Keep reading',
  onDismiss,
}: ChoicesProps) {
  return (
    <div className="qt-choices">
      {lead ? <div className="qt-choices__lead">{lead}</div> : null}
      {note ? <p className="qt-choices__note">{note}</p> : null}
      <div className="qt-choices__list">{children}</div>
      <Button variant="secondary" block onClick={onDismiss}>
        {dismissLabel}
      </Button>
    </div>
  )
}
