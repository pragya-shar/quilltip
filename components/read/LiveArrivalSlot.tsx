'use client'

import { useEffect, useState, type ComponentType } from 'react'
import { useVisibleAuth } from '@/lib/auth/privateView'
import { useQueryState } from '@/lib/convex/useQueryState'
import { api } from '@/lib/convex/api'
import { readAnchor } from '@/lib/tiptap/readAnchors'
import { JUST_PUBLISHED_LINE_KEY } from './liveArrival'
import { loadLiveArrival, type LiveArrivalProps } from './liveArrivalLoader'
import { READ_TITLE_ID } from './readIds'
import type { IslandArticle } from './readModel'

/**
 * The slot above the tip bar where the Write package's arrival runs, once:
 * only when `armed` (see `liveArrival.ts`), only for the article's author,
 * with Write loaded on demand. It unmounts on `done`, on
 * Escape, and when the reader leaves the page.
 */
export function LiveArrivalSlot({
  article,
  armed,
  own,
  onDone,
}: {
  article: Pick<IslandArticle, 'id' | 'href' | 'version'> & {
    writer: Pick<IslandArticle['writer'], 'id'>
  }
  armed: boolean
  own: boolean
  onDone: () => void
}) {
  // Spend the selection even when authentication fails, the account
  // changed or the writer module never loads. Render itself stays pure.
  const [selectedLine] = useState(() => {
    try {
      return armed ? sessionStorage.getItem(JUST_PUBLISHED_LINE_KEY) : null
    } catch {
      return null
    }
  })
  useEffect(() => {
    if (!armed) return
    try {
      sessionStorage.removeItem(JUST_PUBLISHED_LINE_KEY)
    } catch {
      // The browser may block storage.
    }
  }, [armed])
  // The payout wallet can be shared by two accounts. Only the signed-in
  // writer may see this tab's line and publication actions.
  const { isAuthenticated } = useVisibleAuth()
  const check = armed && own && isAuthenticated
  const viewer = useQueryState(api.users.getCurrentUser, check ? {} : 'skip')
  const run =
    check &&
    viewer.status === 'success' &&
    !!viewer.data &&
    viewer.data._id === article.writer.id
  // An optional writer card must never replace the article with an error.
  const dismiss = check && viewer.status !== 'pending' && !run
  useEffect(() => {
    if (dismiss) onDone()
  }, [dismiss, onDone])
  const [Arrival, setArrival] =
    useState<ComponentType<LiveArrivalProps> | null>(null)

  useEffect(() => {
    if (!run) return
    let live = true
    loadLiveArrival().then(
      (module) => {
        if (live) setArrival(() => module.default)
      },
      // No arrival is no loss: the article is already there.
      () => {
        if (live) onDone()
      }
    )
    return () => {
      live = false
    }
  }, [run, onDone])

  useEffect(() => {
    if (!run) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDone()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run, onDone])

  const title = run ? document.getElementById(READ_TITLE_ID) : null
  if (!run || !Arrival || !title) return null
  return (
    <div className="qt-read__arrival">
      <Arrival
        key={article.id}
        articleId={article.id}
        contentVersion={article.version.contentVersion}
        selectedLine={selectedLine}
        title={title}
        href={article.href}
        lineHref={(p, k) => `${article.href}#${readAnchor(p, k)}`}
        done={onDone}
      />
    </div>
  )
}
