import { useLayoutEffect, useRef } from 'react'
import { slotControl } from '@/system/focusSlot'
import { holdTips } from './holdTips'

/**
 * For a part of the tip bar's note that goes, by itself or by its own press.
 * Returns the part's ref.
 *
 * - With the bar to itself (`data-tight`), the usual buttons come to where
 *   the part was: a second tap on Keep reading, or a tap meant for a
 *   sentence that has just gone, must not tip (`holdTips`).
 * - Focus that was in it goes to the bar's button, never to the page.
 */
export function useLeavingNote<T extends HTMLElement>() {
  const part = useRef<T>(null)
  useLayoutEffect(() => {
    const own = part.current
    return () => {
      const dock = own?.closest('.qt-read__dock')
      if (!dock) return
      if (dock.hasAttribute('data-tight')) holdTips(dock)
      if (!own!.contains(document.activeElement)) return
      // The usual rows first, so there is a place for it.
      dock.removeAttribute('data-tight')
      slotControl(dock.querySelector('[data-focus-slot]'))?.focus({
        preventScroll: true,
      })
    }
  }, [])
  return part
}
