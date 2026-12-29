/**
 * Every id a tip has had, for the other tabs of this browser. The tab that
 * runs a tip writes its record before the first prepare, while it holds the
 * tip's lock, and again on every rename before the new id is used, so a
 * live record lists every id the tip has had. One record per tip, under its
 * first id; each later id points to it. Kept a day, swept on start and
 * hourly, cleared at sign-out.
 *
 * A record holds ids only, never an end and never words: another tab
 * learns how a tip ended only from the server, asking about every id the
 * record lists. Without a live record a tab cannot know every id, so it
 * never decides a refusal (lib/payments/reconcile.ts, `conclude`).
 */
import { earlierEnds } from './earlierEnds'

const RECORD = 'quilltip-tip-ids:'
const ALIAS = 'quilltip-tip-alias:'
/** Records an earlier build wrote (ids with an end): never read, removed by
 * the sweep and at sign-out. */
const LEGACY = 'quilltip-tip-end:'
/** Records older than this are not trusted and are swept. */
export const TIP_IDS_MAX_AGE_MS = 24 * 60 * 60 * 1000
/** The most records kept; the oldest go first. */
export const TIP_IDS_MAX = 200

export type TipIds = {
  /** Every id the tip has had, its first id first. */
  ids: string[]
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

const recordKey = (userId: string, first: string) =>
  `${RECORD}${userId}:${first}`
const aliasKey = (userId: string, id: string) => `${ALIAS}${userId}:${id}`

function parse(raw: string | null): TipIds | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as TipIds
    return Array.isArray(v?.ids) &&
      v.ids.length > 0 &&
      v.ids.every((x) => typeof x === 'string') &&
      typeof v.at === 'number'
      ? { ids: v.ids, at: v.at }
      : null
  } catch {
    return null
  }
}

/** The live record of a tip, by any id it has had; null when there is
 * none or it is older than a day. */
export function readTipIds(
  userId: string,
  id: string,
  store: Store | null = defaultStore(),
  now = Date.now()
): TipIds | null {
  if (!store) return null
  try {
    const first = store.getItem(aliasKey(userId, id)) ?? id
    const record = parse(store.getItem(recordKey(userId, first)))
    if (!record || !record.ids.includes(id)) return null
    return now - record.at > TIP_IDS_MAX_AGE_MS ? null : record
  } catch {
    return null
  }
}

/**
 * Writes the tip's record: these ids, first id first, added to what the
 * record already lists. Called by the tab that holds the tip's lock. False
 * when storage refused it.
 */
export function writeTipIds(
  userId: string,
  ids: string[],
  store: Store | null = defaultStore(),
  now = Date.now()
): boolean {
  const first = ids[0]
  if (!store || !first) return false
  try {
    const was = parse(store.getItem(recordKey(userId, first)))
    const all = [...new Set([...(was?.ids ?? []), ...ids])]
    store.setItem(
      recordKey(userId, first),
      JSON.stringify({ ids: all, at: now })
    )
    for (const id of all.slice(1)) store.setItem(aliasKey(userId, id), first)
    return true
  } catch {
    return false
  }
}

function ourKeys(store: Store): string[] {
  const keys: string[] = []
  for (let i = 0; i < (store.length ?? 0); i++) {
    const k = store.key?.(i)
    if (
      k &&
      (k.startsWith(RECORD) || k.startsWith(ALIAS) || k.startsWith(LEGACY))
    )
      keys.push(k)
  }
  return keys
}

/**
 * Removes records older than a day, and the oldest beyond `TIP_IDS_MAX`,
 * with their aliases, for every user on the device.
 */
export function sweepTipIds(
  store: Store | null = defaultStore(),
  now = Date.now()
): void {
  if (!store || typeof store.key !== 'function') return
  try {
    const records = ourKeys(store)
      .filter((k) => k.startsWith(RECORD))
      .map((k) => ({ k, r: parse(store.getItem(k)) }))
    const live = records
      .filter((x) => x.r && now - x.r.at <= TIP_IDS_MAX_AGE_MS)
      .sort((a, b) => b.r!.at - a.r!.at)
    const keep = new Set(live.slice(0, TIP_IDS_MAX).map((x) => x.k))
    for (const { k } of records) if (!keep.has(k)) store.removeItem(k)
    // An earlier build's records: never trusted, always removed.
    for (const k of ourKeys(store).filter((x) => x.startsWith(LEGACY)))
      store.removeItem(k)
    // An alias whose record is gone goes too.
    for (const k of ourKeys(store).filter((x) => x.startsWith(ALIAS))) {
      const user = k.slice(ALIAS.length).split(':')[0]
      const first = store.getItem(k)
      if (!first || !keep.has(recordKey(user!, first))) store.removeItem(k)
    }
  } catch {
    // Nothing to do.
  }
}

/** Removes every record (a sign-out): nothing of the last reader stays. */
export function forgetTipIds(store: Store | null = defaultStore()): void {
  earlierEnds.keepOnly(null)
  if (!store || typeof store.key !== 'function') return
  try {
    for (const k of ourKeys(store)) store.removeItem(k)
  } catch {
    // Nothing to do.
  }
}
