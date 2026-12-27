import './texts.css'
import { LIBRARY_NAME } from '@/lib/library/credit'
import { LIBRARY_TEXTS } from '@/lib/library/texts'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { AppLink } from '@/system/components/AppLink'
import { Heading } from '@/system/components/Heading'
import { MetaDot } from '@/system/components/MetaDot'

/**
 * The Quilltip Library: the texts in the public domain that Quilltip put up
 * itself, by author. Apart from the articles, which people on Quilltip wrote.
 * Server HTML from the list in the repository: it reads nothing.
 */
export function LibraryTexts() {
  return (
    <PushedScreen>
      <div className="qt-page qt-texts" data-width="read">
        <PushedHeader
          fallbackHref="/"
          backLabel="Back to Today"
          title={LIBRARY_NAME}
        />
        <Heading level={1} variant="display">
          {LIBRARY_NAME}
        </Heading>
        <p className="qt-texts__intro">
          {LIBRARY_TEXTS.length} texts in the public domain, chosen by Quilltip.
          Tips here go to Quilltip, not to the authors.
        </p>
        <ul className="qt-texts__list">
          {LIBRARY_TEXTS.map(({ handle, slug, title, author, year }) => (
            <li key={slug} className="qt-texts__item">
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
          ))}
        </ul>
      </div>
    </PushedScreen>
  )
}
