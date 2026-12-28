import './texts.css'
import { LIBRARY_NAME } from '@/lib/library/credit'
import type { LibraryText } from '@/lib/library/texts'
import { PushedHeader } from '@/shell/PushedHeader'
import { PushedScreen } from '@/shell/PushedScreen'
import { Heading } from '@/system/components/Heading'
import { LibraryTextRow } from './LibraryTextRow'

/**
 * The Quilltip Library: the texts in the public domain that Quilltip put up
 * itself, by author. Apart from the articles, which people on Quilltip wrote.
 * `texts`: those of the list in the repository that can be opened now.
 */
export function LibraryTexts({ texts }: { texts: readonly LibraryText[] }) {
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
          {texts.length} texts in the public domain, chosen by Quilltip. Tips
          here go to Quilltip, not to the authors.
        </p>
        <ul className="qt-texts__list">
          {texts.map(({ handle, slug, title, author, year }) => (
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
