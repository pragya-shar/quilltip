'use client'

import { useEffect } from 'react'
import type { Id } from '@/convex/_generated/dataModel'
import { useKeptLines, type KeptLine } from '@/hooks/read/useKeptLines'
import {
  useArticleView,
  type ArticleVersion,
  type ArticleViewStatus,
} from '@/hooks/read/useArticleView'

/**
 * The article's optional live reads, each drawn alone inside its own
 * `LiveBoundary` (ReaderIsland), so a read that throws (a function not
 * deployed yet, a server error) is reported and never takes the article
 * off the page. They draw nothing.
 */
export function ArticleViewRead({
  username,
  slug,
  server,
  onStatus,
}: {
  username: string
  slug: string
  server: ArticleVersion
  onStatus: (status: ArticleViewStatus) => void
}) {
  const status = useArticleView(username, slug, server)
  useEffect(() => onStatus(status), [status, onStatus])
  return null
}

export function KeptLinesRead({
  articleId,
  signedIn,
  onLines,
}: {
  articleId: Id<'articles'>
  signedIn: boolean
  onLines: (lines: KeptLine[] | undefined) => void
}) {
  const lines = useKeptLines(articleId, signedIn)
  useEffect(() => onLines(lines), [lines, onLines])
  return null
}
