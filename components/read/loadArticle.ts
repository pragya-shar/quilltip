import { READ_LIMIT_MS, withinReadLimit } from '@/shell/public/boundedRead'

/** What the article route answers with. */
export type ArticleLoad<A> =
  | { kind: 'found'; article: A }
  /** Unknown, draft or private: a real 404. */
  | { kind: 'missing' }
  /** A writer's earlier handle: redirect. */
  | { kind: 'moved'; to: string }
  /** The backend did not answer in time, or failed: never "not found". */
  | { kind: 'unreachable' }

export type ArticleReads<A> = {
  /** A published article, null when there is none, undefined on failure. */
  article(username: string, slug: string): Promise<A | null | undefined>
  /**
   * The current path of a moved handle; null when it has not moved,
   * undefined when the lookup failed.
   */
  moved(username: string, slug: string): Promise<string | null | undefined>
  /**
   * True when the proxy's own check already answered "missing" for this
   * path, moved handles included: then nothing more is asked.
   */
  proxyMissing?(): Promise<boolean>
}

/**
 * Loads the article for the first response under one time limit for all
 * of its reads, so the page never waits longer than that limit: the
 * moved-handle lookup, which runs only for a missing article, gets what is
 * left of it.
 */
export async function loadArticle<A>(
  username: string,
  slug: string,
  reads: ArticleReads<A>,
  limitMs: number = READ_LIMIT_MS
): Promise<ArticleLoad<A>> {
  const deadline = Date.now() + limitMs
  let article: A | null | undefined
  try {
    article = await withinReadLimit(reads.article(username, slug), limitMs)
  } catch {
    return { kind: 'unreachable' }
  }
  if (article === undefined) return { kind: 'unreachable' }
  if (article !== null) return { kind: 'found', article }
  if (await reads.proxyMissing?.()) return { kind: 'missing' }
  try {
    const left = deadline - Date.now()
    if (left <= 0) return { kind: 'unreachable' }
    const to = await withinReadLimit(reads.moved(username, slug), left)
    // Only "not moved" is not found. A failed lookup is unreachable, so an
    // earlier handle never answers 404 only because the backend was slow.
    if (to === undefined) return { kind: 'unreachable' }
    return to ? { kind: 'moved', to } : { kind: 'missing' }
  } catch {
    return { kind: 'unreachable' }
  }
}
