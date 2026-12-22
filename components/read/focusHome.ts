import { useLayoutEffect, useRef } from 'react'
import { slotControl } from '@/system/focusSlot'

/**
 * For a part of the tip bar that goes by itself, or by its own press, with
 * the reader's focus in it: focus goes to the bar's button, never to the
 * page. A button that came at a moment the reader did not choose takes no
 * press at first (TipBar). Returns the part's ref.
 */
export function useFocusHome<T extends HTMLElement>() {
  const part = useRef<T>(null)
  useLayoutEffect(() => {
    const own = part.current
    return () => {
      if (!own?.contains(document.activeElement)) return
      const dock = own.closest('.qt-read__dock')
      // The usual rows first, so there is a place for it.
      dock?.removeAttribute('data-tight')
      slotControl(dock?.querySelector('[data-focus-slot]'))?.focus({
        preventScroll: true,
      })
    }
  }, [])
  return part
}
