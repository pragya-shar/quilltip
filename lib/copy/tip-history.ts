import { NO_LONGER_PUBLISHED } from '@/lib/copy/article-state'

/**
 * The wallet page's tip history notices (#830). A read that failed and a read
 * that has not answered yet are different events, so each says what is true;
 * both keep the wallet settings in view and offer the same control.
 */
export const TIP_HISTORY = {
  loading: 'Loading your tips…',
  failed:
    'Tip history couldn’t load. Your wallet settings are still available.',
  slow: 'Tip history is taking longer than usual. Your wallet settings are still available.',
  retry: 'Try again',
  /**
   * A tip on an article that is no longer published: no link (#707). The
   * words other rows use for such an article (#972).
   */
  unpublished: NO_LONGER_PUBLISHED,
  earningsLink: 'See your earnings',
} as const

/**
 * The note under a received list that reached its read limit (#707): each
 * received read returns at most `limit` rows, while the earnings figures
 * count every tip.
 */
export function receivedLimitNote(
  limit: number,
  atLimit: { articles: boolean; passages: boolean }
): string | null {
  const kinds =
    atLimit.articles && atLimit.passages
      ? `received tips on articles and your latest ${limit} on passages`
      : atLimit.articles
        ? 'received tips on articles'
        : atLimit.passages
          ? 'received tips on passages'
          : null
  if (!kinds) return null
  return `This list has your latest ${limit} ${kinds}. Your earnings count every tip.`
}
