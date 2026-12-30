'use client'

import { useRef, type MouseEvent, type PointerEvent } from 'react'
import { secondOfDoublePress } from '../pressGuard'

/**
 * Closes a modal by a press on its scrim: the dialog itself, outside the
 * panel. The press must begin and end there (a text selection dragged out of
 * the panel is not one), and must not be the second half of the double click
 * that opened the modal: the scrim came under the pointer between the two.
 * Escape and the close button do not pass here.
 */
export function useScrimPress(onClose: () => void) {
  const began = useRef(false)
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      began.current =
        event.target === event.currentTarget && !secondOfDoublePress()
    },
    onClick: (event: MouseEvent<HTMLElement>) => {
      // `detail`: a slower double click, where the system is set to take one.
      if (
        began.current &&
        event.target === event.currentTarget &&
        event.detail < 2
      )
        onClose()
      began.current = false
    },
  }
}
