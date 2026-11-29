import { READ_LIMIT_MS, withinReadLimit } from '@/shell/public/boundedRead'

/** What the writer route answers with. */
export type WriterLoad<P> =
  | { kind: 'found'; page: P }
  /** No writer with this handle: a real 404. */
  | { kind: 'missing' }
  /** An earlier handle of a writer: redirect to the current one. */
  | { kind: 'moved'; to: string }
  /** The backend did not answer in time, or failed: never "not found". */
  | { kind: 'unreachable' }

export type WriterReads<P> = {
  /** The writer and their articles, null when there is no such writer,
   * undefined on failure. */
  page(username: string): Promise<P | null | undefined>
  /** The current path of a moved handle, null when it did not move,
   * undefined on failure. */
  moved(username: string): Promise<string | null | undefined>
}

/**
 * Loads the writer for the first response under one time limit: the page
 * read, then, only for an unknown handle, the moved-handle lookup in what
 * is left. A late or failed read is `unreachable`, never a 404, because an
 * earlier handle must not answer 404 only because the backend was slow.
 */
export async function loadWriter<P>(
  username: string,
  reads: WriterReads<P>,
  limitMs: number = READ_LIMIT_MS
): Promise<WriterLoad<P>> {
  const deadline = Date.now() + limitMs
  let page: P | null | undefined
  try {
    page = await withinReadLimit(reads.page(username), limitMs)
  } catch {
    return { kind: 'unreachable' }
  }
  if (page === undefined) return { kind: 'unreachable' }
  if (page !== null) return { kind: 'found', page }
  try {
    const left = deadline - Date.now()
    if (left <= 0) return { kind: 'unreachable' }
    const to = await withinReadLimit(reads.moved(username), left)
    if (to === undefined) return { kind: 'unreachable' }
    return to ? { kind: 'moved', to } : { kind: 'missing' }
  } catch {
    return { kind: 'unreachable' }
  }
}
