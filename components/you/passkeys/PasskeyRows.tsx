import { ListRow } from '@/system/components/ListRow'
import { ActButton } from './ActButton'
import type { Does, Screen } from './screens'

/** The account's passkeys, one or two. The lost one is the one that is not in
 * use here, so its press stands under it. */
export function PasskeyRows({
  rows,
  onAct,
}: {
  rows: Screen['rows']
  onAct: (does: Does) => void
}) {
  return (
    <ul className="qt-passkeys__rows" aria-label="Your passkeys">
      {rows.map((row) => (
        <li key={row.id}>
          <ListRow title={row.title} subtitle={row.line} />
          {row.lost ? <ActButton act={row.lost} onAct={onAct} /> : null}
        </li>
      ))}
    </ul>
  )
}
