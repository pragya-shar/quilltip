'use client'

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { STOP_BUSY, STOP_LABEL } from '@/lib/pocket/stopOthers'
import { useFocusToAnswer } from './answerFocus'

/** The press. Once no other device is left to turn off, its focus goes to
 * the answer. */
export function OtherDevicesPress({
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
  // The press comes by itself, once this browser's keys are read: a tap
  // meant for what stood there turns nothing off.
  const from = useRef(Infinity)
  useLayoutEffect(() => {
    from.current = performance.now() + SELF_CLOSE_HOLD_MS
  }, [])
  const chosen = () => {
    if (performance.now() >= from.current) onPress()
  }
  return (
    <Button variant="secondary" loading={busy} onClick={chosen} ref={button}>
      {busy ? STOP_BUSY : STOP_LABEL}
    </Button>
  )
}
