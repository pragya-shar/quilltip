import { useEffect, useRef, useState } from 'react'
import LiveArrival from '../../../components/write/liveArrival'
import { takeLiveArrival } from '../../../components/read/liveArrival'
import { JUST_PUBLISHED_KEY } from '../../../lib/drafts/justPublished'
import type { Id } from '../../../convex/_generated/dataModel'

/**
 * A published article's address in the write fixture: its title, and the
 * arrival slot as the article view runs it (the token names this article,
 * `?live=1`, the author is reading). The article view itself is another
 * suite's.
 */
export function FixtureArticle({ path }: { path: string }) {
  const title = useRef<HTMLHeadingElement>(null)
  const [arrival, setArrival] = useState<{ articleId: string } | null>(null)
  useEffect(() => {
    let articleId = ''
    try {
      articleId =
        JSON.parse(sessionStorage.getItem(JUST_PUBLISHED_KEY) ?? '{}')
          .articleId ?? ''
    } catch {
      articleId = ''
    }
    if (takeLiveArrival(articleId)) setArrival({ articleId })
  }, [])
  return (
    <article className="qt-page" data-fixture-article={path}>
      <h1 id="read-title" ref={title}>
        Published at {path}
      </h1>
      {arrival && title.current ? (
        <LiveArrival
          articleId={arrival.articleId as Id<'articles'>}
          title={title.current}
          href={path}
          lineHref={(p, k) => `${path}#s-${p}-${k}`}
          done={() => setArrival(null)}
        />
      ) : null}
    </article>
  )
}
