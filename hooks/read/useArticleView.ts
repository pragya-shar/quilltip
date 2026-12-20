'use client'

import { useQuery } from 'convex/react'
import { api } from '@/lib/convex/api'

/** The fields that change when a writer edits a published article. */
export type ArticleVersion = {
  _id: string
  updatedAt?: number
  contentVersion?: number
}

/**
 * The page against the live article (from the legacy reader's live-or-server
 * choice). The server copy is what the reader sees; the live query only
 * says whether that copy is still the article:
 * - `server`: the live answer has not arrived (or there is no backend).
 * - `current`: the live article is the one on the page.
 * - `changed`: the writer edited it since this page was rendered.
 * - `gone`: it was unpublished or deleted. The text stays on the page.
 * - `unknown`: the live read failed. The text stays; nothing is known of
 *   the article now, so nothing that moves money is offered.
 */
export type ArticleViewStatus =
  | 'server'
  | 'current'
  | 'changed'
  | 'gone'
  | 'unknown'

export function articleViewStatus(
  server: ArticleVersion,
  live: ArticleVersion | null | undefined
): ArticleViewStatus {
  if (live === undefined) return 'server'
  if (live === null || live._id !== server._id) return 'gone'
  // Only the text's version: tips, storage status and collectibles also
  // move `updatedAt`, and none of them changes what the reader is reading.
  return (live.contentVersion ?? 0) !== (server.contentVersion ?? 0)
    ? 'changed'
    : 'current'
}

/**
 * The status after a live read reports `next`. `server` means the read has
 * no answer yet, which tells nothing new: the page starts there, and a read
 * asked again after a failure stays `unknown` until the backend answers, so
 * tipping does not open on the server copy while the backend still refuses
 * (#663).
 */
export function statusAfter(
  now: ArticleViewStatus,
  next: ArticleViewStatus
): ArticleViewStatus {
  return next === 'server' ? now : next
}

/**
 * Whether the server copy on the page is still the published article. The
 * text never waits for this: it is a quiet enhancement after the page is
 * readable.
 */
export function useArticleView(
  username: string,
  slug: string,
  server: ArticleVersion
): ArticleViewStatus {
  // Its id and text version only: never the article's tip figures.
  const live = useQuery(api.articles.getArticleVersion, { username, slug })
  return articleViewStatus(server, live)
}
