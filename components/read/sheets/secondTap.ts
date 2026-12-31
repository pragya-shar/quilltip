import { useCallback, useState, type MouseEvent } from 'react'
import {
  SELF_CLOSE_HOLD_MS,
  isPointerClick,
  lastPointerAt,
  pressedAt,
} from '@/system/pressGuard'

/**
 * A second tap of the one that opened a sheet from the tip bar. On a short
 * screen a row of the sheet comes right under the finger, and a row opens a
 * wallet: for a second after that press, a pointer's press that lies on the
 * bar's button (`from`, still in its place under the sheet) does nothing in
 * the sheet. A press beside it, a key and an assistive click work at once.
 */
export function useNoSecondTap(from: string) {
  // The press that opened this sheet, or a later one made before it came.
  const [openedAt] = useState(lastPointerAt)
  return useCallback(
    (event: MouseEvent) => {
      const click = event.nativeEvent as PointerEvent
      const at = pressedAt(click)
      if (at - openedAt >= SELF_CLOSE_HOLD_MS || !isPointerClick(click, at))
        return
      const { clientX: x, clientY: y } = click
      for (const button of document.querySelectorAll(from)) {
        const box = button.getBoundingClientRect()
        if (
          x >= box.left &&
          x <= box.right &&
          y >= box.top &&
          y <= box.bottom
        ) {
          event.preventDefault()
          event.stopPropagation()
          return
        }
      }
    },
    [from, openedAt]
  )
}
