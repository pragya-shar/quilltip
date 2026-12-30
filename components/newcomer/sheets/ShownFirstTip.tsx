import { memo } from 'react'
import { FirstTip } from './FirstTip'

/** The first tip's sheet as it is drawn. Once the tip goes on (`away`) the bar
 * carries it, and the sheet closes, in sight for a moment more: it keeps what it
 * last showed. Drawn again then, it offered a passkey to a reader who had just
 * made one. The same for a press that was let go (`gone`). */
export const ShownFirstTip = memo(
  FirstTip,
  (last, { view, props }) =>
    last.props === props &&
    (view.name === 'away' || (view.name === 'preparing' && !!view.gone))
)
