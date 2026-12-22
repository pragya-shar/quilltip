import { sheetStack } from '@/shell/sheetStack'
import { useLeavingNote } from './leavingNote'

/** The way to the balance at the end of a sentence that has the tip bar to
 * itself, where the balance figure has left (read.css). */
export function OpenBalance() {
  const way = useLeavingNote<HTMLSpanElement>()
  return (
    <span ref={way} className="qt-read__off-way">
      {' '}
      <button
        type="button"
        className="qt-read__note-act"
        onClick={() => sheetStack.open('pocket')}
      >
        Open balance
      </button>
    </span>
  )
}
