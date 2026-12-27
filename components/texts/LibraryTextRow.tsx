'use client'

import type { LibraryText } from '@/lib/library/texts'
import { AppLink } from '@/system/components/AppLink'
import { Heading } from '@/system/components/Heading'
import { MetaDot } from '@/system/components/MetaDot'

/**
 * One text of the Library. A client component for the page's size: the
 * server then sends the row's few words a second time, not its markup.
 */
export function LibraryTextRow({
  handle,
  slug,
  title,
  author,
  year,
}: Pick<LibraryText, 'handle' | 'slug' | 'title' | 'author' | 'year'>) {
  return (
    <li className="qt-texts__item">
      <Heading level={2} variant="title" className="qt-texts__title">
        {title}
      </Heading>
      <p className="qt-texts__meta">
        <span>
          {author}
          <MetaDot />
          {year}
        </span>
        {/* Its box covers the row, as on Today. */}
        <AppLink
          href={`/${handle}/${slug}`}
          className="qt-texts__link"
          prefetch={false}
          aria-label={`Read more: ${title}`}
        >
          Read more
        </AppLink>
      </p>
    </li>
  )
}
