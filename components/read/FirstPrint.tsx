import { firstPrintOf } from '@/lib/library/texts'
import type { ReadArticle } from './readModel'

/**
 * Under the last line of a text from the Quilltip Library: where it was
 * printed first. That last line names the book the text was taken from, with
 * the book's year, and 12 of the texts were in print before their book. It
 * stands outside the article's text, so nobody can choose it as a line, and
 * it is in no hash, highlight or search. Server code only: the list it reads
 * never loads in the browser.
 */
export function FirstPrint({ credit }: Pick<ReadArticle, 'credit'>) {
  const print =
    credit?.from.kind === 'library' ? firstPrintOf(credit.from) : undefined
  return print ? (
    <p className="qt-read__credit">{`First printed in ${print}.`}</p>
  ) : null
}
