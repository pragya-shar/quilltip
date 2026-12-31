'use client'

import type { ReactNode, RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { useFreshAction } from '@/hooks/addMoney/useFreshAction'
import { useFocusToAnswer } from './answerFocus'

/**
 * "Send $1" for a tip kept unsent. It sends on the press, so it holds as the
 * buttons that ask a wallet do (`AskButton`): a press made before `asks`
 * could be read does nothing. It goes with the press, and where no tip can go
 * out: a press with no answer yet is never offered again. Then it gives its
 * focus to the sentence that says what is so.
 */
export function SendPress({
  asks,
  to,
  onPress,
  children,
}: {
  /** The one tip it sends, and which press on it this is. */
  asks: string
  to: RefObject<HTMLElement | null>
  onPress: () => void
  children: ReactNode
}) {
  const button = useFreshAction<HTMLButtonElement & HTMLAnchorElement>(asks)
  useFocusToAnswer(button, to)
  return (
    <Button variant="primary" onClick={onPress} data-asks="" ref={button}>
      {children}
    </Button>
  )
}
