'use client'

import { useConvexAuth, useMutation, useQuery } from 'convex/react'
import { useMemo } from 'react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import type { ShelfSource } from '@/components/shelf/source'
import type {
  KeptLine,
  KeptView,
  ShelfTipsView,
} from '@/components/shelf/types'

/** The path of an article at one of its lines, built from stored parts. */
function lineHref(
  article: { slug: string; authorUsername: string } | null,
  highlightId: string
): string | null {
  if (!article?.slug || !article.authorUsername) return null
  return `/${encodeURIComponent(article.authorUsername)}/${encodeURIComponent(
    article.slug
  )}?highlight=${encodeURIComponent(highlightId)}`
}

function useAuth() {
  const { isLoading, isAuthenticated } = useConvexAuth()
  return isLoading ? 'loading' : isAuthenticated ? 'signed-in' : 'signed-out'
}

/**
 * The reader's tips. The money layer's activity is not part of this build
 * yet, so the Shelf says where tips are listed for now. When it lands, this
 * reads `useActivity('reader')` and maps each item to `ShelfTip`.
 */
function useTips(): ShelfTipsView {
  return { status: 'not-connected' }
}

/** Lines kept on the account: the reader's own highlights, newest first. */
function useKept(signedIn: boolean): KeptView {
  const rows = useQuery(
    api.highlights.getUserHighlights,
    signedIn ? {} : 'skip'
  )
  return useMemo((): KeptView => {
    if (!signedIn) return { status: 'ready', items: [] }
    if (rows === undefined) return { status: 'loading' }
    const items: KeptLine[] = rows.map((row) => ({
      id: row._id,
      text: row.text,
      href: lineHref(row.article, row._id),
      articleTitle: row.article?.title ?? null,
      writer: row.article?.authorUsername ?? null,
      at: row.createdAt,
    }))
    return { status: 'ready', items }
  }, [rows, signedIn])
}

function useRemoveKept() {
  const remove = useMutation(api.highlights.deleteHighlight)
  const restore = useMutation(api.highlights.restoreHighlight)
  return useMemo(
    () => ({
      remove: async (id: string) => {
        await remove({ id: id as Id<'highlights'> })
      },
      restore: async (id: string) => {
        await restore({ id: id as Id<'highlights'> })
      },
    }),
    [remove, restore]
  )
}

/** The live Shelf: Convex auth and highlights; the money layer later. */
export const liveShelf: ShelfSource = {
  useAuth,
  useTips,
  useKept,
  useRemoveKept,
}
