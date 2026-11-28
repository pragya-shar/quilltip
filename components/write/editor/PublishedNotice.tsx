'use client'

import { useQuery } from 'convex/react'
import { useRouter } from 'next/navigation'
import { Notice } from '@/system/components/Notice'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { buildArticlePublicPath } from '@/lib/articles/public-url'
import { TipsStep } from '../sheets/TipsStep'

/**
 * A published article opened in the editor: it is not edited here, and
 * its tips can be turned on (also after a reload in the middle of doing
 * so: the account's record says where it stands).
 */
export function PublishedNotice({
  articleId,
  title,
}: {
  articleId: string
  title: string
}) {
  const router = useRouter()
  const row = useQuery(api.articles.getArticleById, {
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
      <TipsStep
        articleId={articleId}
        title={title}
        onGo={() => {
          if (path) router.push(path)
        }}
      />
    </>
  )
}
