import type { ActivityItem } from './types'

/**
 * Who wrote a text that Quilltip put up itself, as the article page gives it,
 * in the shape the server gives for an accepted tip. Kept with a tip while it
 * is sent, so its receipt names who is paid from the first moment.
 */
export function creditOnTip(article: {
  title: string
  credit?: { by: string; library: boolean }
}): ActivityItem['credit'] {
  const { credit } = article
  if (!credit) return undefined
  return credit.library
    ? { kind: 'library', author: credit.by }
    : { kind: 'sample' }
}
