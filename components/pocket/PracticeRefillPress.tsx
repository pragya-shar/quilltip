'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { rescueFocus } from '@/system/focusRescue'
import { REFILL_ASKING, REFILL_LABEL } from '@/lib/pocket/practiceRefill'

/** The press. Answered with nothing more to press, its focus goes to the
 * answer. */
export function PracticeRefillPress({
  busy,
  to,
  onPress,
}: {
  busy: boolean
  to: RefObject<HTMLElement | null>
  onPress: () => void
}) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    const node = button.current
    return () => rescueFocus(node, to.current)
  }, [to])
  return (
    <Button variant="secondary" loading={busy} onClick={onPress} ref={button}>
      {busy ? REFILL_ASKING : REFILL_LABEL}
    </Button>
  )
}
