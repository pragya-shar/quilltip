'use client'

import { useId, type ReactNode } from 'react'
import { Button } from './Button'

type ChoiceProps = {
  /** The one main way forward. At most one per sheet. */
  primary?: boolean
  /** What this choice costs or changes, said before the press. Shown above
   * the button and read with it. */
  cost?: ReactNode
  onSelect: () => void
  loading?: boolean
  unavailable?: boolean | string
  children: ReactNode
}

/** One way forward in `Choices`: a full-width button, with its cost first. */
export function Choice({
  primary,
  cost,
  onSelect,
  loading,
  unavailable,
  children,
}: ChoiceProps) {
  const costId = useId()
  return (
    <div className="qt-choice">
      {cost ? (
        <p className="qt-choice__cost" id={costId}>
          {cost}
        </p>
      ) : null}
      <Button
        variant={primary ? 'primary' : 'secondary'}
        block
        loading={loading}
        unavailable={unavailable}
        aria-describedby={cost ? costId : undefined}
        onClick={onSelect}
      >
        {children}
      </Button>
    </div>
  )
}
