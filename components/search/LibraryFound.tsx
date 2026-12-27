import { LIBRARY_NAME } from '@/lib/library/credit'
import { AppLink } from '@/system/components/AppLink'
import { Heading } from '@/system/components/Heading'
import type { SearchLibraryText } from './types'

/**
 * Texts of the Quilltip Library a query found, after the writers and the
 * articles, and always under their own heading: nobody on Quilltip wrote
 * them.
 */
export function LibraryFound({ texts }: { texts: SearchLibraryText[] }) {
  return (
    <section
      aria-labelledby="search-library"
      className="qt-search__section qt-search__library"
    >
      <Heading level={2} variant="section" id="search-library">
        {`From the ${LIBRARY_NAME}`}
      </Heading>
      <ul className="qt-search__list">
        {texts.map(({ href, title, author }) => (
          <li key={href} className="qt-search__item">
            <Heading level={3} variant="title" className="qt-search__title">
              {title}
            </Heading>
            <p className="qt-search__meta">
              <span className="qt-search__by">{author}</span>
              <AppLink
                href={href}
                className="qt-search__link qt-search__read"
                aria-label={`Read more: ${title}`}
              >
                Read more
              </AppLink>
            </p>
          </li>
        ))}
      </ul>
    </section>
  )
}
