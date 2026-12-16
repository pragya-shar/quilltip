'use client'

import { Button } from '@/system/components/Button'
import { ListRow } from '@/system/components/ListRow'
import type { PublishedRow } from '@/hooks/write/useDrafts'
import { deskTipsWords } from '@/lib/drafts/deskTips'
import { sheetStack } from '@/shell/sheetStack'
import { warmSheet } from '@/shell/sheets/preload'

/** The day it went live, in UTC as the article itself says it
 * (`publishedLabel`), so both name the same day in every time zone. */
export function publishedOn(at: number): string {
  return new Date(at).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/** One published article on the desk: its title, when it went live, and
 * its tips (`deskTipsWords`), from the desk's own row. */
export function DeskPublishedItem({ row }: { row: PublishedRow }) {
  const tips = deskTipsWords(row.tips)
  return (
    <div className="qt-write-desk__row qt-write-desk__row--published">
      <ListRow
        title={row.title}
        subtitle={`Published ${publishedOn(row.at)}${tips ? ` · ${tips}` : ''}`}
        href={row.href ?? undefined}
      />
      <Button
        variant="quiet"
        aria-label={`Details for ${row.title}`}
        {...warmSheet('write-article-details')}
        onClick={() => sheetStack.open('write-article-details', { id: row.id })}
      >
        Details
      </Button>
    </div>
  )
}
