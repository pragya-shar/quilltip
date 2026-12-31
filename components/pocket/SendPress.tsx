'use client'

import type { ReactNode, RefObject } from 'react'
import { Button } from '@/system/components/Button'
import { useFreshAction } from '@/hooks/addMoney/useFreshAction'
import { useFocusToAnswer } from './answerFocus'

/**
 * "Send $1" for a tip kept unsent. It sends on the press, so it holds as the
 * buttons that ask a wallet do (`AskButton`): a press made before `asks`
 * could be read does nothing. It goes when no tip can go out any more, and
 * then gives its focus to the sentence that says why.
 */
export function SendPress({
  asks,
  busy,
  to,
  onPress,
  children,
}: {
  /** The one tip it sends, and which press on it this is. */
  asks: string
  busy: boolean
  to: RefObject<HTMLElement | null>
  onPress: () => void
  children: ReactNode
}) {
  const button = useFreshAction<HTMLButtonElement & HTMLAnchorElement>(
    busy ? null : asks
  )
  useFocusToAnswer(button, to)
  return (
    <Button
      variant="primary"
      loading={busy}
      onClick={onPress}
      data-asks=""
      ref={button}
    >
      {children}
    </Button>
  )
}
