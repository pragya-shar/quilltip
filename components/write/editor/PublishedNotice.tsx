'use client'

import { useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { Notice } from '@/system/components/Notice'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { useSteadyQuery } from '@/lib/convex/useSteadyQuery'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { sheetStack } from '@/shell/sheetStack'
import { TipsStep } from '../sheets/TipsStep'
import { noteLeaving } from '@/shell/address'

const publishSheetOpen = () =>
  sheetStack.get().some((entry) => entry.id === 'write-publish' && entry.open)

/**
 * A published article opened in the editor: it is not edited here, and
 * its tips can be turned on (also after a reload in the middle of doing
 * so: the account's record says where it stands). While the Publish
 * sheet is open it holds the tips step, so the page does not draw a
 * second one under it.
 */
export function PublishedNotice({
  articleId,
  title,
}: {
  articleId: string
  title: string
}) {
  const router = useRouter()
  const sheetOpen = useSyncExternalStore(
    sheetStack.subscribe,
    publishSheetOpen,
    () => false
  )
  const row = useSteadyQuery(api.articles.getArticleById, {
    id: articleId as Id<'articles'>,
  })
  const path =
    row?.authorUsername && row.slug
      ? buildArticlePublicPath(row.authorUsername, row.slug)
      : null
  return (
    <>
      <Notice tone="info">
        This article is published. Published articles cannot be changed here
        yet.
      </Notice>
      {sheetOpen ? null : (
        <TipsStep
          articleId={articleId}
          title={title}
          path={path}
          onGo={() => {
            if (!path) return
            noteLeaving(path)
            router.push(path)
          }}
        />
      )}
    </>
  )
}
