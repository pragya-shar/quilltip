import { LIBRARY_NAME, LIBRARY_PATH } from '@/lib/library/credit'
import { LIBRARY_TEXTS } from '@/lib/library/texts'
import { TextLink } from '@/system/components/TextLink'

/**
 * The way to the Quilltip Library, after everything people wrote: never
 * between the articles, and counted with none of them. Only while the Library
 * is open (`library` in Today's answer). The link says what it does in the
 * words at the end of a Library text (components/read/ArticleEnd.tsx).
 */
export function LibraryRow() {
  return (
    <p className="qt-today__library">
      <TextLink href={LIBRARY_PATH} variant="standalone" prefetch={false}>
        {`Read more from the ${LIBRARY_NAME}`}
      </TextLink>
      <span>{LIBRARY_TEXTS.length} texts in the public domain</span>
    </p>
  )
}
