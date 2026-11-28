import type { ReactNode } from 'react'
import { Heading } from '@/system/components/Heading'
import type { PublishedRow } from '@/hooks/write/useDrafts'
import { DeskPublishedItem } from './DeskPublishedItem'

/** Articles already published: title, date and tips (no figures until the
 * account keeps a running count for each). */
export function DeskPublished({
  rows,
  children,
}: {
  rows: readonly PublishedRow[]
  /** Below the list: Show more, while there are more. */
  children?: ReactNode
}) {
  return (
    <section className="qt-write-desk__published" aria-labelledby="published-h">
      <Heading level={2} id="published-h">
        Published
      </Heading>
      <ul className="qt-write-desk__list">
        {rows.map((row) => (
          <li key={row.id}>
            <DeskPublishedItem row={row} />
          </li>
        ))}
      </ul>
      {children}
    </section>
  )
}
