import { Button } from '@/system/components/Button'
import { useLeavingNote } from './leavingNote'

/**
 * The way on from a note that has the tip bar to itself (`data-tight`,
 * shell/dockMeasure.ts): the note goes and the usual bar is back. Shown only
 * there (read.css): a note over the usual bar has that bar's own controls.
 * However the note goes, focus that was here goes to the bar's button.
 * Loaded with the notes, never with the page.
 */
export function KeepReading({ onPress }: { onPress: () => void }) {
  const button = useLeavingNote<HTMLButtonElement & HTMLAnchorElement>()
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
