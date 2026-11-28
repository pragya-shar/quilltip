import { ListRow } from '@/system/components/ListRow'
import { Heading } from '@/system/components/Heading'
import type { PublishedRow } from '@/hooks/write/useDrafts'

function publishedOn(at: number): string {
  return new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/** Articles already published: title and date (no figures until the
 * account keeps a running count for each). */
export function DeskPublished({ rows }: { rows: readonly PublishedRow[] }) {
  return (
    <section className="qt-write-desk__published" aria-labelledby="published-h">
      <Heading level={2} id="published-h">
        Published
      </Heading>
      <ul className="qt-write-desk__list">
        {rows.map((row) => (
          <li key={row.id}>
            <ListRow
              title={row.title}
              subtitle={`Published ${publishedOn(row.at)}`}
              href={row.href ?? undefined}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}
