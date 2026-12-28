import './texts.css'
import { LIBRARY_NAME } from '@/lib/library/credit'
import { LIBRARY_TEXTS } from '@/lib/library/texts'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { Heading } from '@/system/components/Heading'
import { LibraryTextRow } from './LibraryTextRow'

/**
 * The Quilltip Library: the texts in the public domain that Quilltip put up
 * itself, by author. Apart from the articles, which people on Quilltip wrote.
 * The list is the one in the repository; the page asks first whether the
 * Library is open.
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
            <LibraryTextRow
              key={slug}
              handle={handle}
              slug={slug}
              title={title}
              author={author}
              year={year}
            />
          ))}
        </ul>
      </div>
    </PushedScreen>
  )
}
