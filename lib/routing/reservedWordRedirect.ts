import { isReservedFirstSegment } from './publicContentPath'

/**
 * Where a reserved first segment goes when it reaches the writer page: only
 * a reserved word with no page of its own gets there (a route outranks the
 * writer page), and it is never a writer. Temporary, because a word
 * reserved before it ships gets its page later. Null for a writer's handle.
 */
export function reservedWordRedirect(handle: string): string | null {
  return isReservedFirstSegment(handle) ? '/' : null
}
