/**
 * The drafts this browser published, by the device id they were written
 * under: after publishing, the draft's device copy goes, but its address
 * (`/write/l-…`) may still be in the history or the tab. Opening it again
 * shows the published article, never a new empty draft.
 */
import { isServerId } from './record'

export const PUBLISHED_DRAFTS_KEY = 'quilltip:published-drafts:v1'
/** The most recent ones are enough: an older address opens as not here. */
const KEEP = 50

function read(storage: Storage | null): [string, string][] {
  if (!storage) return []
  try {
    const value = JSON.parse(storage.getItem(PUBLISHED_DRAFTS_KEY) ?? '[]')
    if (!Array.isArray(value)) return []
    return value.filter(
      (pair): pair is [string, string] =>
        Array.isArray(pair) &&
        typeof pair[0] === 'string' &&
        typeof pair[1] === 'string' &&
        isServerId(pair[1])
    )
  } catch {
    return []
  }
}

/** Notes that the draft written under `localId` is the article `serverId`. */
export function rememberPublished(
  localId: string,
  serverId: string,
  storage: Storage | null
): void {
  if (!storage) return
  const pairs = read(storage).filter(([id]) => id !== localId)
  pairs.push([localId, serverId])
  try {
    storage.setItem(PUBLISHED_DRAFTS_KEY, JSON.stringify(pairs.slice(-KEEP)))
  } catch {
    // Blocked storage: the address then opens as not here.
  }
}

/** The article a draft written under `localId` was published as, if known. */
export function publishedAs(
  localId: string,
  storage: Storage | null
): string | null {
  return read(storage).find(([id]) => id === localId)?.[1] ?? null
}
