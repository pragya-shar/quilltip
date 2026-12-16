/**
 * Articles where tipping stopped for this reader: a refusal no retry can
 * change (`final`). Held for the life of the page session, so every bar of
 * the article (the article's own, the writer page's dock, a bar mounted
 * again after moving between pages) stays stopped, and the same refusal is
 * never met again here. A second tab may meet it once. The stops belong to
 * one reader's session (`paymentsStore`'s `<userId>|<sessionId>` pair): a
 * sign-out or another reader clears them. A reader over today's limit is
 * stopped on every article until the day ends (`readToday`).
 */
let owner: string | null = null
let stopped: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
const emit = () => {
  for (const listener of listeners) listener()
}

export const tipStops = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  /** Whether tipping on this article stopped for the current reader. */
  has(articleId: string): boolean {
    return stopped.has(articleId)
  },
  /** Stops tipping on this article for the reader of `session`. */
  stop(session: string | null, articleId: string): void {
    tipStops.follow(session)
    if (stopped.has(articleId)) return
    stopped = new Set(stopped).add(articleId)
    emit()
  },
  /** The session now: another one (a sign-out, another reader) clears
   * every stop. */
  follow(session: string | null): void {
    if (session === owner) return
    owner = session
    if (stopped.size === 0) return
    stopped = new Set()
    emit()
  },
}

/** Today, as the server counts a day for its limit (UTC): what a reader
 * over that limit is stopped under, on every article, until it ends. */
export const readToday = () => `day:${new Date().toISOString().slice(0, 10)}`
