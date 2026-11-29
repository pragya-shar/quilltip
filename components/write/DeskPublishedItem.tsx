import { ListRow } from '@/system/components/ListRow'
import type { PublishedRow } from '@/hooks/write/useDrafts'
import { deskTipsWords } from '@/lib/drafts/deskTips'

function publishedOn(at: number): string {
  return new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })
}

/** One published article on the desk: its title, when it went live, and
 * its tips (`deskTipsWords`), from the desk's own row. */
export function DeskPublishedItem({ row }: { row: PublishedRow }) {
  const tips = deskTipsWords(row.tips)
  return (
    <ListRow
      title={row.title}
      subtitle={`Published ${publishedOn(row.at)}${tips ? ` · ${tips}` : ''}`}
      href={row.href ?? undefined}
    />
  )
}
