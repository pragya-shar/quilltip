/**
 * Keeping the device store small and private without ever dropping words.
 * A record goes only when the account holds its latest revision, it is not
 * open, it belongs to the signed-in writer, and it holds nothing that lives
 * only here (an original the editor could not open, a chosen share line,
 * fields of the earlier editor's backup).
 */
import {
  clearEmergency,
  clearEmergencyIf,
  emergencyCopies,
  tookThePlaceOf,
  type DeviceStore,
} from './deviceStore'
import {
  fingerprint,
  hasUnsyncedWords,
  holdsDeviceOnly,
  holdsVersion,
  needsAdding,
  slotIsLater,
  twoDrafts,
  visibleTo,
  type DraftRecord,
} from './record'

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
    !holdsDeviceOnly(record) &&
    open !== null &&
    !open.has(record.localId)
  )
}

/** Whether a version goes with `record`, a draft's latest, which the account
 * fully holds: the version itself, one its words were built on, or another
 * tab's the account holds too. */
function goesWith(record: DraftRecord): (stored: DraftRecord) => boolean {
  return (stored) =>
    stored.ownerId === record.ownerId &&
    !holdsDeviceOnly(stored) &&
    (!hasUnsyncedWords(stored) || holdsVersion(record, stored))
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
    if (await store.remove(record.localId, goesWith(record))) removed++
  }
  return removed
}

/**
 * On sign-out: removes every account's records that the account fully
 * holds. Records with words the account lacks, or with something that
 * lives only here (an original, a share line, the earlier editor's
 * fields), stay, kept by owner, and are shown only to that writer after
 * they sign in again.
 */
export async function clearSyncedRecords(
  store: DeviceStore,
  storage: Storage | null
): Promise<number> {
  let removed = 0
  for (const record of await store.list()) {
    if (record.ownerId === null || hasUnsyncedWords(record)) continue
    if (holdsDeviceOnly(record)) continue
    if (!(await store.remove(record.localId, goesWith(record)))) continue
    removed++
    // With it gone, nothing tells an earlier version of it in the slot from
    // words the account lacks.
    clearEmergency(record.localId, storage, goesWith(record))
  }
  for (const held of emergencyCopies(storage))
    if (
      held.ownerId !== null &&
      !hasUnsyncedWords(held) &&
      !holdsDeviceOnly(held)
    )
      // This version only: another place may hold words of the same draft
      // that the account lacks.
      clearEmergencyIf(held, storage)
  return removed
}

/**
 * A draft the writer deleted for good leaves this device: its record, and
 * every place of the emergency slot that holds it, whatever the version,
 * by its id here or by its article's. A copy left would come back. Another
 * account's draft under the same id here (added in another tab) stays.
 */
export async function removeDeleted(
  store: DeviceStore,
  storage: Storage | null,
  draft: {
    localId: string | null
    serverId: string | null
    /** The account it belonged to on the desk; null: written signed out. */
    ownerId: string | null
    /** No account had it when the writer deleted it. */
    ownerless?: boolean
  }
): Promise<void> {
  const same = (record: DraftRecord) =>
    draft.serverId !== null && record.serverId !== null
      ? record.serverId === draft.serverId
      : record.localId === draft.localId
  const its = (record: DraftRecord) =>
    same(record) &&
    (record.ownerId === null ||
      (record.ownerId === draft.ownerId &&
        // The account has it by now: that is no longer the draft deleted.
        (!draft.ownerless || needsAdding(record))))
  for (const record of (await store.list()).filter(its))
    await store.remove(record.localId, its)
  for (const held of emergencyCopies(storage).filter(its))
    clearEmergency(held.localId, storage, its)
}

/**
 * The drafts on this device, each once: the store's, and each emergency copy
 * of a draft the store lacks, or that stands before the stored one (it
 * refused that write: `slotIsLater`). Another tab's version of a stored
 * draft is not shown in its place: the editor opens the stored one, and the
 * next page keeps the other as a copy. Nor is a private draft beside the one
 * its writer made of it, while the store has not taken it away.
 */
export async function deviceRecords(
  store: DeviceStore,
  storage: Storage | null
): Promise<DraftRecord[]> {
  const records = await store.list()
  if (store.kind !== 'indexeddb') return records
  for (const slot of emergencyCopies(storage)) {
    const at = records.findIndex((r) => r.localId === slot.localId)
    if (at === -1) records.push(slot)
    else if (slotIsLater(slot, records[at]!)) records[at] = slot
  }
  return records.filter((r) => !records.some((d) => tookThePlaceOf(d, r)))
}

/** Records with words the given writer's account lacks, each draft once (for
 * the sign-out warning). Another tab's words of a draft count also where the
 * account has every word of the version above them. */
export async function unsyncedRecordsOf(
  store: DeviceStore,
  userId: string,
  storage: Storage | null = null
): Promise<DraftRecord[]> {
  const waits = (r: DraftRecord) => r.ownerId === userId && hasUnsyncedWords(r)
  const records = await deviceRecords(store, storage)
  const waiting = records.filter(waits)
  for (const held of emergencyCopies(storage).filter(waits)) {
    if (waiting.some((r) => r.localId === held.localId)) continue
    // A private draft whose writer added it: counted as what it is now.
    if (records.some((r) => tookThePlaceOf(r, held))) continue
    const listed = records.find((r) => r.localId === held.localId)
    const inIt =
      listed &&
      !twoDrafts(listed, held) &&
      (holdsVersion(listed, held) ||
        fingerprint(listed.title, listed.doc) ===
          fingerprint(held.title, held.doc))
    if (!inIt) waiting.push(held)
  }
  return waiting
}

/**
 * The earlier editor's backups whose article the signed-in writer's account
 * lists as theirs (`articleIds`): theirs now, shown and saved like any of
 * their drafts. Returns how many.
 */
export async function claimBackups(
  store: DeviceStore,
  userId: string,
  articleIds: ReadonlySet<string>
): Promise<number> {
  let claimed = 0
  for (const record of await store.list()) {
    const articleId = record.awaitsOwner
    if (articleId === undefined || !articleIds.has(articleId)) continue
    const next = await store.update(record.localId, (stored) => {
      if (stored.awaitsOwner !== articleId) return null
      const mine: DraftRecord = { ...stored, ownerId: userId }
      delete mine.awaitsOwner
      return mine
    })
    if (next) claimed++
  }
  return claimed
}

/** The drafts the desk may show: the writer's own and this browser's. */
export function visibleRecords(
  records: DraftRecord[],
  userId: string | null
): DraftRecord[] {
  return records.filter((r) => visibleTo(r, userId))
}
