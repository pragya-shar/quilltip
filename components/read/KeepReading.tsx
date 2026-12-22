import { useLayoutEffect, useRef } from 'react'
import { Button } from '@/system/components/Button'
import { slotControl } from '@/system/focusSlot'

/**
 * The way on from a note that has the tip bar to itself (`data-tight`,
 * shell/dockMeasure.ts): the note goes and the usual bar is back. Shown only
 * there (read.css): a note over the usual bar has that bar's own controls.
 * However the note goes, focus that was here goes to the bar's button.
 * Loaded with the notes, never with the page.
 */
export function KeepReading({ onPress }: { onPress: () => void }) {
  const button = useRef<HTMLButtonElement & HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    const own = button.current
    return () => {
      if (!own || document.activeElement !== own) return
      const dock = own.closest('.qt-read__dock')
      // The usual rows first, so there is a place for it.
      dock?.removeAttribute('data-tight')
      slotControl(dock?.querySelector('[data-focus-slot]'))?.focus({
        preventScroll: true,
      })
    }
  }, [])
  return (
    <Button
      ref={button}
      variant="primary"
      block
      className="qt-read__keep-on"
      onClick={(event) => {
        // A tap gives a button no focus in Safari.
        event.currentTarget.focus({ preventScroll: true })
        onPress()
      }}
    >
      Keep reading
    </Button>
  )
}
