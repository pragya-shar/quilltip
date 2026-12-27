'use client'

import { useMemo } from 'react'
import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/lib/convex/api'
import type { Id } from '@/convex/_generated/dataModel'

export type KeptLine = {
  id: Id<'highlights'>
  startOffset: number
  endOffset: number
  /** The text kept: a line is marked only where the article still reads
   * it at these offsets (an edit can move or remove it). */
  text: string
}

/**
 * The lines this reader kept in this article, from the server, so they are
 * marked again on every open (and Keep never duplicates one). Signed out,
 * there are none. Live: a Keep or a removal shows up here once it is saved.
 * It reads the reader's own lines only (`getMyKeptLines`), bounded.
 */
export function useKeptLines(
  articleId: Id<'articles'>,
  signedIn: boolean
): KeptLine[] | undefined {
  const rows = useQuery(
    api.highlights.getMyKeptLines,
    signedIn ? { articleId } : 'skip'
  )
  return useMemo(() => {
    if (!signedIn) return []
    if (!rows) return undefined
    return rows.map((row) => ({
      id: row._id,
      startOffset: row.startOffset,
      endOffset: row.endOffset,
      text: row.text,
    }))
  }, [rows, signedIn])
}
