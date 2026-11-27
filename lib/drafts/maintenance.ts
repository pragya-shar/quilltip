/**
 * Keeping the device store small and private without ever dropping words.
 * A record goes only when the account holds its latest revision, it is not
 * open, it belongs to the signed-in writer, and it holds nothing that lives
 * only here (an original the editor could not open, a chosen share line).
 */
import {
  clearEmergency,
  readEmergency,
  type DeviceStore,
} from './deviceStore'
import { hasUnsyncedWords, type DraftRecord } from './record'

const LOCK_PREFIX = 'quilltip-draft:'

type LockManagerLike = {
  request: (
    name: string,
    options: { mode?: 'exclusive'; ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<unknown> | unknown
  ) => Promise<unknown>
  query?: () => Promise<{ held?: { name?: string }[] }>
}

function lockManager(): LockManagerLike | null {
  try {
    const locks = (globalThis.navigator as { locks?: LockManagerLike })?.locks
    return locks ?? null
  } catch {
    return null
  }
}

/**
 * Marks a draft open in this tab until `release` is called, so another tab
 * neither removes nor sends it. Without the Web Locks API, nothing is
 * marked and other tabs treat the draft as possibly open.
 */
export function holdOpen(localId: string): () => void {
  const locks = lockManager()
  if (!locks) return () => {}
  let release: () => void = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  void locks
    .request(`${LOCK_PREFIX}${localId}`, { mode: 'exclusive' }, () => released)
    .catch(() => {})
  return release
}

/** The drafts open in any tab of this browser; null when unknown. */
export async function openDraftIds(): Promise<Set<string> | null> {
  const locks = lockManager()
  if (!locks?.query) return null
  try {
    const state = await locks.query()
    return new Set(
      (state.held ?? [])
        .map((lock) => lock.name ?? '')
        .filter((name) => name.startsWith(LOCK_PREFIX))
        .map((name) => name.slice(LOCK_PREFIX.length))
    )
  } catch {
    return null
  }
}

/** Whether a record may be removed by housekeeping. */
export function removable(
  record: DraftRecord,
  userId: string | null,
  open: Set<string> | null
): boolean {
  return (
    userId !== null &&
    record.ownerId === userId &&
    !hasUnsyncedWords(record) &&
    record.original === undefined &&
    record.shareLine === null &&
    open !== null &&
    !open.has(record.localId)
  )
}

/** Removes the signed-in writer's records the account fully holds. */
export async function pruneRecords(
  store: DeviceStore,
  userId: string | null,
  open: Set<string> | null
): Promise<number> {
  let removed = 0
  for (const record of await store.list()) {
    if (!removable(record, userId, open)) continue
    if (await store.remove(record.localId, record.rev)) removed++
  }
  return removed
}

/**
 * On sign-out: removes every account's records that the account fully
 * holds. Records with words the account lacks stay, kept by owner, and are
 * shown only to that writer after they sign in again.
 */
export async function clearSyncedRecords(
  store: DeviceStore,
  storage: Storage | null
): Promise<number> {
  let removed = 0
  for (const record of await store.list()) {
    if (record.ownerId === null || hasUnsyncedWords(record)) continue
    if (record.original !== undefined) continue
    if (await store.remove(record.localId, record.rev)) removed++
  }
  const held = readEmergency(storage)
  if (held && held.ownerId !== null && !hasUnsyncedWords(held))
    clearEmergency(held.localId, storage)
  return removed
}

/** Records with words the given writer's account lacks (for the sign-out
 * warning and the desk). */
export async function unsyncedRecordsOf(
  store: DeviceStore,
  userId: string
): Promise<DraftRecord[]> {
  return (await store.list()).filter(
    (r) => r.ownerId === userId && hasUnsyncedWords(r)
  )
}

/** The drafts the desk may show: the writer's own and this browser's. */
export function visibleRecords(
  records: DraftRecord[],
  userId: string | null
): DraftRecord[] {
  return records.filter((r) => r.ownerId === null || r.ownerId === userId)
}
