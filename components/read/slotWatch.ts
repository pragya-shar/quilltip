import { useEffect } from 'react'
import { watchFocusSlot } from '@/system/focusSlot'

/**
 * Keeps the reader's focus in the tip bar's slot (`data-focus-slot`) while a
 * state change replaces its button, for as long as the money layer is here.
 * It loads with that layer, not with the page. `LiveTip` calls it before its
 * other effects, so it runs when the layer's first report replaces the first
 * paint's button. While the layer is not here, the bar keeps the focus
 * itself (`TipBar`).
 */
export function useSlotWatch() {
  useEffect(() => {
    const slot = document.querySelector('[data-focus-slot]')
    return slot ? watchFocusSlot(slot) : undefined
  }, [])
}
