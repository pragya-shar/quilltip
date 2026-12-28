'use client'

import { useRef, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { OPEN_AGAIN_BUSY, OPEN_AGAIN_LABEL } from '@/lib/pocket/openAgain'
import { useFocusToAnswer } from './answerFocus'

/** The press. Once there is nothing more to press, its focus goes to the
 * line. */
export function OpenAgainPress({
  busy,
  to,
  onPress,
}: {
  busy: boolean
  to: RefObject<HTMLElement | null>
  onPress: () => void
}) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  useFocusToAnswer(button, to)
  return (
    <Button variant="secondary" loading={busy} onClick={onPress} ref={button}>
      {busy ? OPEN_AGAIN_BUSY : OPEN_AGAIN_LABEL}
    </Button>
  )
}
