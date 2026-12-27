import { useVisibleQuery as useQuery } from '@/lib/convex/useQueryState'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/types/convex'

export function useArticleHighlightsQuery(
  articleId: Id<'articles'> | undefined,
  enabled = true
) {
  return useQuery(
    api.highlights.getArticleHighlights,
    enabled && articleId ? { articleId } : 'skip'
  )
}

export function useUserHighlightsQuery(userId: Id<'users'> | undefined) {
  return useQuery(
    api.highlights.getUserHighlights,
    userId ? { userId } : 'skip'
  )
}
