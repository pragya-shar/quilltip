import type { IslandArticle } from './readModel'
import { writtenBy } from './writtenBy'

/**
 * The bar's sentence for who wrote what its press is for. Where the author is
 * not who is paid (a text of the Quilltip Library), it says that too, in the
 * words under the text's title (CreditByline.tsx): a reader whom a shared line
 * brought into the middle of the text has not passed them.
 */
export function WhoWrote({
  article,
  line,
}: {
  article: Pick<IslandArticle, 'writer' | 'credit'>
  line: boolean
}) {
  if (article.credit && !article.credit.library)
    return 'Written to test Quilltip.'
  const wrote = (
    <>
      <bdi>{writtenBy(article)}</bdi> wrote this {line ? 'line' : 'article'}.
    </>
  )
  if (!article.credit) return wrote
  return (
    <>
      <span className="qt-read__wrote">{wrote} </span>
      <span className="qt-read__payee">
        Tips go to Quilltip, not to the author.
      </span>
    </>
  )
}
