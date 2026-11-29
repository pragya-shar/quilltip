/**
 * What every tab of this browser knows about a tip after it leaves the
 * outbox: the ids it has had and, once a tab knows it, how it ended. The tab
 * that renames a tip (a fresh prepare) or ends it writes a small record to
 * storage, under each id the tip has had, kept a day. A tab whose control
 * still waits on that tip reads it first, so a tab that was frozen or
 * suspended while another tab renamed and ended the tip still learns every
 * id, and the end, without having rendered any of it.
 *
 * A record is a hint between tabs of one browser, never proof from the
 * server: an end is written only by a tab that had the server's answer (an
 * acceptance, a refusal by the server, or the reconciliation's proof).
 */
import type { JobStatus } from './tip-machine'

const PREFIX = 'quilltip-tip-end:'
/** Records older than this are removed when read. */
export const TIP_END_MAX_AGE_MS = 24 * 60 * 60 * 1000

export type TipEnd = {
  /** Every id the tip has had, its first id first. */
  ids: string[]
  /** How it ended, once a tab knows; null while it is not known. */
  end: JobStatus | null
  at: number
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> &
  Partial<Pick<Storage, 'key' | 'length'>>

function defaultStore(): Store | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

const keyOf = (userId: string, id: string) => `${PREFIX}${userId}:${id}`

function parse(raw: string | null): TipEnd | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as TipEnd
    return Array.isArray(v?.ids) && typeof v.at === 'number'
      ? {
          ids: v.ids.filter((x) => typeof x === 'string'),
          end: v.end ?? null,
          at: v.at,
        }
      : null
  } catch {
    return null
  }
}

/** The record for a tip by any id it has had, or null. */
export function readTipEnd(
  userId: string,
  id: string,
  store: Store | null = defaultStore(),
  now = Date.now()
): TipEnd | null {
  if (!store) return null
  try {
    const record = parse(store.getItem(keyOf(userId, id)))
    if (!record) return null
    if (now - record.at > TIP_END_MAX_AGE_MS) {
      for (const x of record.ids) store.removeItem(keyOf(userId, x))
      return null
    }
    return record
  } catch {
    return null
  }
}

/**
 * Adds ids to a tip's record and, when given, its end, under every id. An
 * end once written stays: a later write without one keeps it.
 */
export function noteTipEnd(
  userId: string,
  ids: string[],
  end: JobStatus | null = null,
  store: Store | null = defaultStore(),
  now = Date.now()
): void {
  if (!store || ids.length === 0) return
  try {
    const known = ids
      .map((id) => readTipEnd(userId, id, store, now))
      .filter((r): r is TipEnd => r !== null)
    const all = [...new Set([...ids, ...known.flatMap((r) => r.ids)])]
    const was = known.find((r) => r.end)?.end ?? null
    const record: TipEnd = { ids: all, end: end ?? was, at: now }
    const raw = JSON.stringify(record)
    for (const id of all) store.setItem(keyOf(userId, id), raw)
  } catch {
    // Storage refused: the server's answer still ends the tip, later.
  }
}

/** Removes every record (a sign-out): no tip of the last reader stays. */
export function forgetTipEnds(store: Store | null = defaultStore()): void {
  if (!store || typeof store.key !== 'function') return
  try {
    const keys: string[] = []
    for (let i = 0; i < (store.length ?? 0); i++) {
      const k = store.key(i)
      if (k?.startsWith(PREFIX)) keys.push(k)
    }
    for (const k of keys) store.removeItem(k)
  } catch {
    // Nothing to do.
  }
}
