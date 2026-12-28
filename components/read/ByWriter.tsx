import type { IslandArticle } from './readModel'
import { writtenBy } from './writtenBy'

/** Who wrote it, in the end of a row that has little room: "By Tomás Reyes",
 * or what a text that nobody wrote for readers is ("Quilltip sample"). */
export function ByWriter({
  article,
}: {
  article: Pick<IslandArticle, 'writer' | 'credit'>
}) {
  const name = <bdi>{writtenBy(article)}</bdi>
  return (
    <span className="qt-read__by">
      <span>
        {article.credit && !article.credit.library ? name : <>By {name}</>}
      </span>
    </span>
  )
}
