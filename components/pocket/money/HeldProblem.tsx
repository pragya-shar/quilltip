'use client'

import { Button } from '@/system/components/Button'
import { OTHER_REQUEST_ENDING, heldElsewhereWords } from '@/lib/addMoney/words'
import { useOpensAt } from './useOpensAt'

/**
 * Another Quilltip tab holds the reader's quick tips setup until `until`
 * (device ms). Try again is unavailable until then; at that time it opens,
 * with no countdown, and the sentence, in a polite live region, says "now".
 */
export function HeldProblem(props: {
  until: number
  onRetry: () => void
  onCancel: () => void
}) {
  const { until, onRetry, onCancel } = props
  const open = useOpensAt(until)
  return (
    <>
      <p className="qt-add__body" aria-live="polite">
        {`${heldElsewhereWords(until, open ? until : until - 1)} ${OTHER_REQUEST_ENDING}`}
      </p>
      <Button
        variant="primary"
        size="l"
        block
        unavailable={!open}
        onClick={onRetry}
      >
        Try again
      </Button>
      <Button data-leaves="" variant="quiet" block onClick={onCancel}>
        Cancel
      </Button>
    </>
  )
}
