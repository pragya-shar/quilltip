import { useQuery } from 'convex/react'
import { ListRow } from '@/system/components/ListRow'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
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
 * its tips (`deskTipsWords`). */
export function DeskPublishedItem({ row }: { row: PublishedRow }) {
  const state = useQuery(api.publishing.registrationState, {
    articleId: row.id as Id<'articles'>,
  })
  const tips = deskTipsWords(state)
  return (
    <ListRow
      title={row.title}
      subtitle={`Published ${publishedOn(row.at)}${tips ? ` · ${tips}` : ''}`}
      href={row.href ?? undefined}
    />
  )
}
