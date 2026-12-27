import type { IslandArticle } from './readModel'
import { writtenBy } from './writtenBy'

/** The bar's sentence for who wrote what its press is for. */
export function WhoWrote({
  article,
  line,
}: {
  article: Pick<IslandArticle, 'writer' | 'credit'>
  line: boolean
}) {
  if (article.credit && !article.credit.library)
    return 'Written to test Quilltip.'
  return (
    <>
      <bdi>{writtenBy(article)}</bdi> wrote this {line ? 'line' : 'article'}.
    </>
  )
}
