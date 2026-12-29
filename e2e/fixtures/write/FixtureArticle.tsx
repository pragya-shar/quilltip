import { useEffect, useRef, useState } from 'react'
import { LiveArrivalSlot } from '../../../components/read/LiveArrivalSlot'
import { useVisibleQuery } from '../../../lib/convex/useQueryState'
import { api } from '../../../lib/convex/api'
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
  const id = arrival?.articleId as Id<'articles'> | undefined
  const published = useVisibleQuery(
    api.articles.getArticleById,
    id ? { id } : 'skip'
  )
  return (
    <article className="qt-page" data-fixture-article={path}>
      <h1 id="read-title" ref={title}>
        Published at {path}
      </h1>
      {id && published?.author && title.current ? (
        <LiveArrivalSlot
          armed
          own
          article={{
            id,
            href: path,
            version: { contentVersion: published.contentVersion },
            writer: { id: published.author.id },
          }}
          onDone={() => setArrival(null)}
        />
      ) : null}
    </article>
  )
}
