import { KeepReading } from './KeepReading'
import { useLeavingNote } from './leavingNote'
import { OpenBalance } from './OpenBalance'

export type OffRowProps = {
  id: string
  off: string | null
  end: string | null
  figure: string | undefined
  onRead: () => void
  onEndRead: (() => void) | undefined
}

/**
 * The row over the bar's first row: why tipping is off here (`offSaid`), or
 * how an earlier tip for this choice ended. With the bar to itself
 * (read.css) an end has its own way on, and the balance figure leaves with
 * the words about it: the way to the balance is then at the sentence's end.
 * Read by focus (`onRead`), the sentence is not said by the status too.
 */
export function OffRow({
  id,
  off,
  end,
  figure,
  onRead,
  onEndRead,
}: OffRowProps) {
  const row = useLeavingNote<HTMLDivElement>()
  const cut = off && figure && off.endsWith(figure) ? off.length : null
  return (
    <>
      <div ref={row} className="qt-read__off">
        <p id={id} data-row={off ? 'stopped' : 'earlier-end'} onFocus={onRead}>
          {cut ? off!.slice(0, cut - figure!.length) : off || end}
          {cut ? <span className="qt-read__off-figure">{figure}</span> : null}
        </p>
        {off ? <OpenBalance /> : null}
      </div>
      {!off && onEndRead ? <KeepReading onPress={onEndRead} /> : null}
    </>
  )
}
