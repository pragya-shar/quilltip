import { APP_ROUTE_SEGMENTS } from './publicContentPath'

/**
 * Where an app route's reserved word goes when it reaches the writer page:
 * only a word with no page of its own gets there (a route outranks the
 * writer page), and it is never a writer. Temporary, because a word
 * reserved before it ships gets its page later. Null for a writer's handle,
 * and for framework and route-handler paths (`api`, `_next`), which stay a
 * not-found.
 */
export function reservedWordRedirect(handle: string): string | null {
  return APP_ROUTE_SEGMENTS.has(handle.toLowerCase()) ? '/' : null
}
