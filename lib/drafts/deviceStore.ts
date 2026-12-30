/**
 * Drafts kept on this device: IndexedDB `quilltip-drafts`, store `drafts`,
 * keyed by `localId`, with an emergency copy of each open draft the store
 * has not confirmed in localStorage. Loaded after first paint only; nothing
 * here runs on the server.
 *
 * Writes compare revisions: a writer says which revision it last saw, and a
 * write over a newer revision (another tab, or a late write) is refused
 * and reported, never applied. A known article id is never dropped by a
 * write, so a retry can never create a second article.
 */
import {
  DRAFTS_DB,
  DRAFTS_DB_VERSION,
  DRAFTS_STORE,
  EMERGENCY_KEY,
  OWN_EMERGENCY_KEY,
  extendLineage,
  fingerprint,
  forkTitle,
  hasUnsyncedWords,
  draftIdOf,
  holdsDeviceOnly,
  holdsVersion,
  isPrivateId,
  keptCopyId,
  newIdLike,
  parseRecord,
  privateIdOf,
  revEntry,
  slotIsLater,
  takesFromOwner,
  twoDrafts,
  unownedAccountCopy,
  type DraftRecord,
} from './record'
import { documentSignature } from './documentText'
import { markDraftsHere } from './draftsHere'

export type WriteResult =
  | {
      ok: true
      record: DraftRecord
      /** Neither this draft was here, nor the private one that it may have
       * been. */
      alone?: boolean
    }
  | { ok: false; reason: 'conflict'; stored: DraftRecord }
  | { ok: false; reason: 'failed'; error: unknown }

export type DeviceStore = {
  /** 'indexeddb', or 'emergency' when IndexedDB cannot be used and the
   * emergency copies in localStorage are all there is. */
  readonly kind: 'indexeddb' | 'emergency'
  get(localId: string): Promise<DraftRecord | null>
  /** The draft that holds an article, its latest version (the last edited
   * draft if several hold it). */
  findByServerId(serverId: string): Promise<DraftRecord | null>
  /** Every readable record; damaged ones are skipped, never deleted. */
  list(): Promise<DraftRecord[]>
  /**
   * Writes `record` if the stored revision is `expectedRev` (null: the
   * writer has seen none) and, when the record names the versions it was
   * built on, is one of them: two tabs count their own revisions, so the
   * number alone may be another tab's. A missing record is written whatever
   * was expected. Never lowers a revision, never drops a known article id,
   * keeps the highest confirmed revision. A draft that was private takes its
   * private record's place in the same step, if it holds that one's words.
   */
  write(record: DraftRecord, expectedRev: number | null): Promise<WriteResult>
  /** Read, change and write one record in one transaction. What is stored
   * may be another tab's version of the draft: `change` says what is true of
   * the version it is given (null: nothing), and where two versions are
   * held it is asked about each. */
  update(
    localId: string,
    change: (stored: DraftRecord) => DraftRecord | null
  ): Promise<DraftRecord | null>
  /** Removes a record, or only what `when` picks: asked in the transaction
   * about the version stored then, which may be another tab's (a revision
   * number would not tell them apart), and about each where two are held.
   * Says whether anything went. */
  remove(
    localId: string,
    when?: (stored: DraftRecord) => boolean
  ): Promise<boolean>
  /**
   * Keeps `copy`, a draft's words beside another version of that draft, in
   * one transaction, and returns the record that holds them (null: not
   * stored):
   * - nothing is kept when `how.wanted`, asked inside the transaction, says
   *   the copy is no longer wanted;
   * - a copy that holds the same words already (same owner, same title,
   *   whether or not the account has it) is returned, and nothing is
   *   written;
   * - else a record `how.onto` picks (a kept copy of a version these words
   *   were built on, unchanged since) takes them as its next revision;
   * - else `copy` is stored under its own id if that id is free, and under a
   *   new id if a record holds it (a copy the writer has changed since).
   * `from`: the draft the copy is made from, never taken for it (a copy of
   * a kept copy has the same title).
   */
  keep(
    copy: DraftRecord,
    from?: string,
    how?: KeepHow
  ): Promise<DraftRecord | null>
}

export type KeepHow = {
  onto?: (record: DraftRecord) => boolean
  /** The stored records whose place the copy takes: they go in the same step.
   * Their emergency places are the caller's to clear. */
  instead?: (record: DraftRecord) => boolean
  wanted?: () => boolean
}

/** Both private, or neither: a private draft's words are never kept in a
 * draft that an account is sent, nor the other way round. */
const alikeKept = (a: DraftRecord, b: DraftRecord) =>
  isPrivateId(a.localId) === isPrivateId(b.localId)

/** Whether `record` holds the same words as `copy`, as its kept copy. A
 * copy the account has (sent from the desk) is the same copy: a published
 * one is no longer on this device. */
function sameKept(record: DraftRecord, copy: DraftRecord): boolean {
  return (
    alikeKept(record, copy) &&
    record.ownerId === copy.ownerId &&
    record.title === copy.title &&
    fingerprint(record.title, record.doc) === fingerprint(copy.title, copy.doc)
  )
}

/** Which record keeps `copy` among `records` (`DeviceStore.keep`): one that
 * holds the same words (`put` false: nothing to write), the next revision
 * of one its words were built on, or the copy itself. */
function keptAs(
  records: DraftRecord[],
  copy: DraftRecord,
  from?: string,
  onto?: (record: DraftRecord) => boolean
): { kept: DraftRecord; put: boolean } {
  const others = records.filter((r) => r.localId !== from)
  const same = others.find((r) => sameKept(r, copy))
  if (same) return { kept: same, put: false }
  const base = onto && others.find(onto)
  if (base)
    // Built on that copy's words: its next revision, which names it.
    return {
      kept: {
        ...base,
        title: copy.title,
        doc: copy.doc,
        rev: base.rev + 1,
        savedAt: copy.savedAt,
        lineage: extendLineage(base.lineage, [revEntry(base)]),
      },
      put: true,
    }
  const taken = records.some((r) => r.localId === copy.localId)
  return {
    kept: taken ? { ...copy, localId: newIdLike(copy.localId) } : copy,
    put: true,
  }
}

/** Picks a kept copy of `old` whose words are a version `builtFrom` was
 * built on, unchanged since (its title is still the copy's). */
export function keptBase(
  old: DraftRecord,
  builtFrom: DraftRecord
): ((record: DraftRecord) => boolean) | undefined {
  const names = new Set(
    (builtFrom.lineage ?? []).map((entry) =>
      entry.slice(entry.indexOf(':') + 1)
    )
  )
  if (!names.size) return undefined
  const title = forkTitle(old.title)
  return (r) =>
    r.localId !== old.localId &&
    alikeKept(r, old) &&
    r.ownerId === old.ownerId &&
    r.title === title &&
    r.awaitsOwner === undefined &&
    names.has(fingerprint(old.title, r.doc))
}

/** The record of an account's draft among `records`, the last edited one
 * if several hold it. */
function ofArticle(
  records: DraftRecord[],
  serverId: string
): DraftRecord | null {
  const its = records
    .filter((r) => r.serverId === serverId && !unownedAccountCopy(r))
    .sort((a, b) => b.savedAt - a.savedAt || b.rev - a.rev)
  return its[0] ?? null
}

/** Whether a record holds anything a writer would miss: a title, words or
 * media, or an original the editor could not open. */
export function hasWords(record: DraftRecord): boolean {
  return (
    record.title.trim() !== '' ||
    documentSignature(record.doc) !== '' ||
    record.original !== undefined
  )
}

/** Whether nothing was ever written in this record: an address was opened
 * and no draft came. Earlier versions stored it. It is deleted, so its words
 * are looked at too, not its number alone. */
function neverWritten(record: DraftRecord): boolean {
  return record.rev === 0 && !hasWords(record)
}

/**
 * A copy of an account's draft that no account made (`unownedAccountCopy`:
 * earlier versions stored one when the draft's address opened signed out,
 * and let the person write in it), as a draft of this device: a new id, no
 * account draft, and its words, title, time and unsaved state as they
 * were. It reaches an account only as a new draft ("Add to your account"),
 * never as the draft whose id it carried. The same copy always gets the
 * same id, so two pages moving it make one draft.
 */
export function asDeviceDraft(record: DraftRecord): DraftRecord {
  const { sentFingerprints: _sent, lineage: _lineage, ...rest } = record
  return {
    ...rest,
    localId: keptCopyId(record.localId, fingerprint(record.title, record.doc)),
    serverId: null,
    baseUpdatedAt: null,
    baseFingerprint: null,
    syncedRev: null,
  }
}

export type StoreEnv = {
  indexedDB?: IDBFactory | null
  storage?: Storage | null
  /** How long to wait for IndexedDB to open before using the emergency slot. */
  openTimeoutMs?: number
}

/** Merges what a writer wants with what is stored, keeping facts only the
 * stored copy may know (the article id, the confirmed revision). */
function merged(stored: DraftRecord | null, next: DraftRecord): DraftRecord {
  if (!stored) return next
  const out: DraftRecord = {
    ...next,
    // A new revision is built on the stored one (the write named it), and
    // on the versions its writer put in the emergency slot since.
    lineage:
      next.rev > stored.rev
        ? extendLineage(stored.lineage, [
            revEntry(stored),
            ...(next.lineage ?? []).filter((entry) => {
              const rev = Number(entry.slice(0, entry.indexOf(':')))
              return rev > stored.rev && rev < next.rev
            }),
          ])
        : stored.lineage,
    serverId: next.serverId ?? stored.serverId,
    syncedRev:
      stored.syncedRev === null
        ? next.syncedRev
        : next.syncedRev === null
          ? stored.syncedRev
          : Math.max(stored.syncedRev, next.syncedRev),
  }
  if (out.syncedRev !== null && out.syncedRev > out.rev) out.syncedRev = out.rev
  // The account has answered for the stored one: an editor that has not
  // heard it does not ask again.
  if (stored.ownerId === out.ownerId && !stored.askedToAdd)
    delete out.askedToAdd
  if (stored.original && !next.original) out.original = stored.original
  if (
    next.sentFingerprints === undefined &&
    stored.sentFingerprints !== undefined
  )
    out.sentFingerprints = stored.sentFingerprints
  return out
}

/** A stored value as the draft it is, or null. A record nobody ever wrote
 * in (`neverWritten`) is no draft: no reader gets it. */
function readDraft(raw: unknown): DraftRecord | null {
  const record = parseRecord(raw)
  return record && !neverWritten(record) ? record : null
}

/** Whether `draft` is what `held`, a private draft, became at its writer's
 * press, and holds everything of this version of it: that one goes. A tab
 * that typed on in the private draft keeps it. */
export function tookThePlaceOf(draft: DraftRecord, held: DraftRecord): boolean {
  return (
    isPrivateId(held.localId) &&
    draft.localId === draftIdOf(held.localId) &&
    held.ownerId === draft.ownerId &&
    holdsVersion(draft, held)
  )
}

/** The decision for one write against the stored value. */
function decide(
  storedRaw: unknown,
  record: DraftRecord,
  expectedRev: number | null
): { put: DraftRecord; keepDamaged?: unknown } | { conflict: DraftRecord } {
  if (storedRaw === undefined || storedRaw === null) return { put: record }
  const stored = parseRecord(storedRaw)
  if (!stored) return { put: record, keepDamaged: storedRaw }
  // An editor of an earlier version may put one here at any time.
  if (neverWritten(stored)) return { put: record }
  if (stored.rev !== expectedRev || record.rev < stored.rev)
    return { conflict: stored }
  if (record.lineage?.length && !holdsVersion(record, stored))
    return { conflict: stored }
  if (takesFromOwner(stored, record)) return { conflict: stored }
  return { put: merged(stored, record) }
}

// ---------------------------------------------------------------------------
// IndexedDB

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'))
    tx.onerror = () => reject(tx.error ?? new Error('Transaction failed'))
  })
}

function openDatabase(
  factory: IDBFactory,
  timeoutMs: number
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      settled = true
      reject(new Error('IndexedDB did not open'))
    }, timeoutMs)
    let req: IDBOpenDBRequest
    try {
      req = factory.open(DRAFTS_DB, DRAFTS_DB_VERSION)
    } catch (error) {
      clearTimeout(timer)
      reject(error)
      return
    }
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const store = db.createObjectStore(DRAFTS_STORE, {
          keyPath: 'localId',
        })
        store.createIndex('serverId', 'serverId', { unique: false })
      }
    }
    req.onsuccess = () => {
      clearTimeout(timer)
      if (settled) {
        req.result.close()
        return
      }
      settled = true
      resolve(req.result)
    }
    req.onerror = () => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(req.error)
      }
    }
    req.onblocked = () => {
      // Another tab holds an older version open; wait for the timeout.
    }
  })
}

function damagedKey(localId: string) {
  return `${localId}#damaged-${Date.now()}`
}

function indexedDbStore(db: IDBDatabase, storage: Storage | null): DeviceStore {
  const tx = (mode: IDBTransactionMode) => {
    const t = db.transaction(DRAFTS_STORE, mode)
    return { t, store: t.objectStore(DRAFTS_STORE) }
  }
  // Said before the emergency copy of the same draft may go, so one of the
  // two always tells the desk's first paint that a draft is here.
  const draftKept = () => markDraftsHere(storage, true)
  const all = async (): Promise<DraftRecord[]> => {
    const { store } = tx('readonly')
    const values = await request(store.getAll())
    return values.map(readDraft).filter((r): r is DraftRecord => r !== null)
  }
  return {
    kind: 'indexeddb',
    async get(localId) {
      const { store } = tx('readonly')
      return readDraft(await request(store.get(localId)))
    },
    async findByServerId(serverId) {
      const { store } = tx('readonly')
      const values = await request(store.index('serverId').getAll(serverId))
      const records = values
        .map(readDraft)
        .filter((r): r is DraftRecord => r !== null)
      return ofArticle(records, serverId)
    },
    list: all,
    async write(record, expectedRev) {
      // An account's draft is stored only as a copy that account made.
      if (unownedAccountCopy(record))
        return { ok: false, reason: 'failed', error: new Error('unowned') }
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        let result: WriteResult | null = null
        const stored = await request(store.get(record.localId))
        const decision = decide(stored, record, expectedRev)
        if ('conflict' in decision) {
          result = { ok: false, reason: 'conflict', stored: decision.conflict }
        } else {
          if (decision.keepDamaged !== undefined)
            store.put({
              ...(decision.keepDamaged as object),
              localId: damagedKey(record.localId),
            })
          store.put(decision.put)
          result = { ok: true, record: decision.put }
          const id = privateIdOf(decision.put.localId)
          const held = readDraft(await request(store.get(id)))
          if (held && tookThePlaceOf(decision.put, held)) store.delete(id)
          result.alone = !held && !readDraft(stored)
        }
        await finished
        if (result.ok) draftKept()
        return result
      } catch (error) {
        return { ok: false, reason: 'failed', error }
      }
    },
    async update(localId, change) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        const stored = readDraft(await request(store.get(localId)))
        let next: DraftRecord | null = null
        if (stored) {
          next = change(stored)
          if (next) store.put(merged(stored, next))
        }
        await finished
        return next
      } catch {
        return null
      }
    },
    async remove(localId, when = () => true) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        const stored = readDraft(await request(store.get(localId)))
        let removed = false
        if (stored && when(stored)) {
          store.delete(localId)
          removed = true
        }
        await finished
        return removed
      } catch {
        return false
      }
    },
    async keep(copy, from, how) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        const values = await request(store.getAll())
        if (how?.wanted && !how.wanted()) {
          await finished
          return null
        }
        const records = values
          .map(readDraft)
          .filter((r): r is DraftRecord => r !== null)
        const { kept, put } = keptAs(records, copy, from, how?.onto)
        if (put) store.put(kept)
        for (const record of records)
          if (how?.instead?.(record)) store.delete(record.localId)
        await finished
        draftKept()
        return kept
      } catch {
        return null
      }
    },
  }
}

// ---------------------------------------------------------------------------
// The emergency slot
//
// A draft's words, written synchronously while the store does not answer or
// the page goes away. The first place holds one draft. A draft that finds
// another draft's unsaved words there gets a place of its own, so two drafts
// at once are both kept. The next page to open the store moves them all in.
// A page of an earlier version knows the first place only, and leaves the
// others as they are. So, or when two tabs write at once, one draft can have
// a version in two places. Neither is taken for the other: the draft is its
// latest version wherever one is asked for (`latestCopies`), a fact or a
// removal is about the version it names, and the next page that opens the
// store keeps the other version as a copy (`recoverCopy`, `settleVersions`).

/** How many drafts may have a place of their own at once. One more is
 * refused and said to be not saved: no place is ever given up for it. */
export const MAX_OWN_PLACES = 8

export type SlotWrite =
  | 'written'
  /** The slot holds another tab's version of this draft (or a later
   * revision), which is never replaced. */
  | 'taken'
  /** Storage is blocked or full, or every place is in use. */
  | 'refused'

/** The places that hold a draft: the first one, then drafts' own. */
const emergencyPlaces = (storage: Storage | null | undefined) =>
  slotPlaces(storage).filter(({ held }) => !neverWritten(held))

/** The places that hold a record, a draft or not. */
function slotPlaces(
  storage: Storage | null | undefined
): { key: string; held: DraftRecord }[] {
  if (!storage) return []
  try {
    const own: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (key?.startsWith(OWN_EMERGENCY_KEY)) own.push(key)
    }
    return [EMERGENCY_KEY, ...own.sort()].flatMap((key) => {
      const held = readPlace(key, storage)
      return held ? [{ key, held }] : []
    })
  } catch {
    return []
  }
}

function readPlace(key: string, storage: Storage): DraftRecord | null {
  try {
    const raw = storage.getItem(key)
    return raw ? parseRecord(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

/** Every draft in the emergency slot. */
export function emergencyCopies(
  storage: Storage | null | undefined = safeLocalStorage()
): DraftRecord[] {
  return emergencyPlaces(storage).map(({ held }) => held)
}

/** Of two versions of a draft, the later one first: the one that heard from
 * the account last (words built on an older account copy cannot go on top of
 * a newer one), else the higher revision. */
const laterFirst = (a: DraftRecord, b: DraftRecord) =>
  (b.baseUpdatedAt ?? -1) - (a.baseUpdatedAt ?? -1) || b.rev - a.rev

/** Each draft in the emergency slot, once: its latest version (of two alike,
 * the one in a place of its own: a page of an earlier version may have
 * written the other). */
function latestCopies(storage: Storage | null | undefined): DraftRecord[] {
  const latest = new Map<string, DraftRecord>()
  for (const held of emergencyCopies(storage)) {
    const known = latest.get(held.localId)
    if (!known || laterFirst(known, held) >= 0) latest.set(held.localId, held)
  }
  return [...latest.values()]
}

/** The latest version of draft `localId` in the emergency slot. */
export function readEmergency(
  storage: Storage | null | undefined,
  localId: string
): DraftRecord | null {
  return latestCopies(storage).find((held) => held.localId === localId) ?? null
}

/**
 * Writes a draft to the emergency slot, synchronously: over the version of
 * it that these words were built on, else in the first place, else, while
 * that holds another draft's words the account lacks (or anything only this
 * device has), in a place of its own. Another tab's version of the same
 * draft, or a later revision of it, is never replaced. A private draft only
 * ever has a place of its own: a page of an earlier version does not read it
 * and writes over what it finds in the first one.
 */
export function emergencyWrite(
  record: DraftRecord,
  storage: Storage | null | undefined = safeLocalStorage()
): SlotWrite {
  if (!storage || unownedAccountCopy(record)) return 'refused'
  const places = emergencyPlaces(storage)
  // What another account's copy under this id holds and that account lacks
  // is another draft's, and keeps its place.
  const anothers = ({ held }: { held: DraftRecord }) =>
    takesFromOwner(held, record) &&
    (hasUnsyncedWords(held) || holdsDeviceOnly(held))
  const mine = places.filter(
    (place) => place.held.localId === record.localId && !anothers(place)
  )
  // Only words built on the slot's replace them (each tab counts its own
  // revisions).
  const older = mine.filter(
    ({ held }) => held.rev <= record.rev && holdsVersion(record, held)
  )
  if (mine.length && !older.length) return 'taken'
  const first = places.find(({ key }) => key === EMERGENCY_KEY)?.held
  let key = older[0]?.key ?? EMERGENCY_KEY
  if (
    !older.length &&
    (isPrivateId(record.localId) ||
      (first && (hasUnsyncedWords(first) || holdsDeviceOnly(first))))
  ) {
    const own = places.filter((place) => place.key !== EMERGENCY_KEY)
    if (own.length >= MAX_OWN_PLACES) return 'refused'
    key = `${OWN_EMERGENCY_KEY}${record.localId}`
    if (places.some((place) => place.key === key && anothers(place)))
      return 'taken'
  }
  if (!writePlace(key, record, storage)) return 'refused'
  // A second place these words were built on is not needed.
  for (const extra of older.slice(1)) clearPlace(extra.key, storage)
  return 'written'
}

function writePlace(
  key: string,
  record: DraftRecord,
  storage: Storage
): boolean {
  try {
    storage.setItem(key, JSON.stringify(record))
    return true
  } catch {
    return false
  }
}

function clearPlace(key: string, storage: Storage): void {
  try {
    storage.removeItem(key)
  } catch {
    // Storage blocked: nothing to clear.
  }
}

/** `emergencyWrite`, as whether the slot now holds the draft. */
export function writeEmergency(
  record: DraftRecord,
  storage: Storage | null | undefined = safeLocalStorage()
): boolean {
  return emergencyWrite(record, storage) === 'written'
}

/** Clears each place of draft `localId`, or only those whose version
 * `when` picks. */
export function clearEmergency(
  localId: string,
  storage: Storage | null | undefined = safeLocalStorage(),
  when: (held: DraftRecord) => boolean = () => true
): void {
  if (!storage) return
  for (const { key, held } of emergencyPlaces(storage))
    if (held.localId === localId && when(held)) clearPlace(key, storage)
}

/** Clears the places of the private draft that `draft` was, once `draft` is
 * kept on this device and holds what is in them. */
export function clearPrivatePlaces(
  draft: DraftRecord,
  storage: Storage | null | undefined = safeLocalStorage()
): void {
  clearEmergency(privateIdOf(draft.localId), storage, (held) =>
    tookThePlaceOf(draft, held)
  )
}

export function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The store when IndexedDB cannot be used: the emergency slot alone. */
function emergencyStore(storage: Storage | null): DeviceStore {
  const versions = (localId: string) =>
    emergencyPlaces(storage).filter(({ held }) => held.localId === localId)
  return {
    kind: 'emergency',
    async get(localId) {
      return readEmergency(storage, localId)
    },
    async findByServerId(serverId) {
      return ofArticle(latestCopies(storage), serverId)
    },
    async list() {
      return latestCopies(storage)
    },
    async write(record, expectedRev) {
      // An account's draft is stored only as a copy that account made.
      if (unownedAccountCopy(record))
        return { ok: false, reason: 'failed', error: new Error('unowned') }
      // The version these words were built on is the one their writer saw:
      // another tab's keeps its place beside it. With none, the latest is
      // in the way.
      const seen = versions(record.localId)
        .map(({ held }) => held)
        .filter((held) => holdsVersion(record, held))
        .sort((a, b) => b.rev - a.rev)[0]
      const decision = decide(
        seen ?? readEmergency(storage, record.localId),
        record,
        expectedRev
      )
      if ('conflict' in decision)
        return { ok: false, reason: 'conflict', stored: decision.conflict }
      const alone =
        !versions(record.localId).length &&
        !versions(privateIdOf(record.localId)).length
      const slot = emergencyWrite(decision.put, storage)
      if (slot === 'written') clearPrivatePlaces(decision.put, storage)
      return slot === 'written'
        ? { ok: true, record: decision.put, alone }
        : {
            ok: false,
            reason: 'failed',
            error: new Error(
              slot === 'taken'
                ? 'The emergency copy holds another version'
                : 'Storage refused'
            ),
          }
    },
    async update(localId, change) {
      if (!storage) return null
      const latest = readEmergency(storage, localId)
      let out: DraftRecord | null = null
      for (const { key, held } of versions(localId)) {
        const next = change(held)
        if (!next || !writePlace(key, merged(held, next), storage)) continue
        if (!out || (latest && sameVersion(held, latest))) out = next
      }
      return out
    },
    async remove(localId, when = () => true) {
      const going = versions(localId).filter(({ held }) => when(held))
      if (storage) for (const { key } of going) clearPlace(key, storage)
      return going.length > 0
    },
    async keep(copy, from, how) {
      if (how?.wanted && !how.wanted()) return null
      return keepInSlot(copy, storage, from, how?.onto)
    },
  }
}

/** `DeviceStore.keep` in the emergency slot. */
function keepInSlot(
  copy: DraftRecord,
  storage: Storage | null,
  from?: string,
  onto?: (record: DraftRecord) => boolean
): DraftRecord | null {
  const { kept, put } = keptAs(emergencyCopies(storage), copy, from, onto)
  return !put || writeEmergency(kept, storage) ? kept : null
}

// ---------------------------------------------------------------------------

function defaultIndexedDb(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB
  } catch {
    return null
  }
}

/**
 * Opens the device store: IndexedDB when it works, else the emergency slot
 * alone. Then moves newer emergency copies (left by pages that closed
 * before IndexedDB finished) into IndexedDB.
 */
export async function openDeviceStore(
  env: StoreEnv = {}
): Promise<DeviceStore> {
  const { store, recovered } = await openDeviceStoreFirst(env)
  await recovered
  return store
}

/**
 * `openDeviceStore`, resolved as soon as the store is open: `recovered`
 * settles once the emergency copies are moved in. A page that reads nothing
 * stored (a new draft) starts at once; one that reads waits for it.
 */
export async function openDeviceStoreFirst(
  env: StoreEnv = {}
): Promise<{ store: DeviceStore; recovered: Promise<void> }> {
  const storage = env.storage === undefined ? safeLocalStorage() : env.storage
  const factory =
    env.indexedDB === undefined ? defaultIndexedDb() : env.indexedDB
  const none = Promise.resolve()
  settleSlot(storage)
  const slotAlone = () => {
    settleVersions(storage)
    return { store: emergencyStore(storage), recovered: none }
  }
  if (!factory) return slotAlone()
  let db: IDBDatabase
  try {
    db = await openDatabase(factory, env.openTimeoutMs ?? 4000)
  } catch {
    return slotAlone()
  }
  const store = indexedDbStore(db, storage)
  return {
    store,
    recovered: settleStored(db, storage)
      .catch(() => {})
      .then(() => recoverEmergency(store, storage)),
  }
}

/*
 * A record nobody ever wrote in (`neverWritten`) is removed as the store
 * opens. No record keeps an account draft's id without an owner
 * (`unownedAccountCopy`). As the store opens, before anything reads it, a
 * copy of that shape with no words is removed, and one with words becomes
 * a draft of this device (`asDeviceDraft`): in the emergency slot first,
 * then in IndexedDB in one transaction. Run again, or by two tabs at
 * once, it changes nothing more. A copy it cannot move (storage blocked)
 * stays hidden, as every reader skips it.
 */

function settleSlot(storage: Storage | null): void {
  if (!storage) return
  for (const { key, held } of slotPlaces(storage)) {
    const empty = neverWritten(held)
    if (!empty && !unownedAccountCopy(held)) continue
    try {
      if (!empty && hasWords(held)) {
        const moved = asDeviceDraft(held)
        const to =
          key === EMERGENCY_KEY ? key : `${OWN_EMERGENCY_KEY}${moved.localId}`
        // Moved already by another page: its words there may be newer.
        if (to === key || !storage.getItem(to))
          storage.setItem(to, JSON.stringify(moved))
        if (to === key) continue
      }
      storage.removeItem(key)
    } catch {
      // Storage blocked: nothing moves.
    }
  }
}

/**
 * Two versions of one draft in the emergency slot, where it is the only
 * store: the latest is the draft. The other goes when the latest holds its
 * words or the account has them all; else it is another tab's, and is kept
 * as a copy with an id of its own, as `recoverCopy` keeps it beside a
 * stored record. (When earlier words of one are kept as a copy already,
 * that one goes on top of them.) One that cannot be moved (storage full)
 * stays where it is. An earlier editor's backup waiting for its writer is
 * never made a copy: nobody may see it yet.
 */
function settleVersions(storage: Storage | null): void {
  if (!storage) return
  for (const held of emergencyCopies(storage)) clearPrivatePlaces(held, storage)
  for (const { localId } of latestCopies(storage)) {
    const versions = emergencyPlaces(storage)
      .filter(({ held }) => held.localId === localId)
      .reverse()
      .sort((a, b) => laterFirst(a.held, b.held))
    if (versions.length < 2) continue
    if (versions.some(({ held }) => held.awaitsOwner !== undefined)) continue
    const hasCopy = ({ held }: { held: DraftRecord }) =>
      emergencyCopies(storage).some((r) => keptBase(held, held)?.(r))
    const draft = versions.find((version) => !hasCopy(version)) ?? versions[0]!
    for (const { key, held } of versions) {
      if (key === draft.key) continue
      if (
        (!takesFromOwner(held, draft.held) &&
          (holdsVersion(draft.held, held) || sameWords(draft.held, held))) ||
        (!hasUnsyncedWords(held) && !holdsDeviceOnly(held)) ||
        keepInSlot(keptCopy(held), storage, localId, keptBase(held, held))
      )
        clearPlace(key, storage)
    }
  }
}

async function settleStored(
  db: IDBDatabase,
  storage: Storage | null
): Promise<void> {
  const t = db.transaction(DRAFTS_STORE, 'readwrite')
  const store = t.objectStore(DRAFTS_STORE)
  const finished = done(t)
  let movedHere = false
  for (const record of (await request(store.getAll())).map(parseRecord)) {
    if (!record) continue
    const empty = neverWritten(record)
    if (!empty && !unownedAccountCopy(record)) continue
    store.delete(record.localId)
    if (empty || !hasWords(record)) continue
    movedHere = true
    const moved = asDeviceDraft(record)
    // Moved already by another page: its words are there, maybe changed
    // since.
    if ((await request(store.getKey(moved.localId))) === undefined)
      store.put(moved)
  }
  await finished
  if (movedHere) markDraftsHere(storage, true)
}

/** Moves every draft in the emergency slot into the store. */
export async function recoverEmergency(
  store: DeviceStore,
  storage: Storage | null
): Promise<void> {
  if (store.kind !== 'indexeddb') return
  for (const held of emergencyCopies(storage))
    await recoverCopy(held, store, storage)
}

/**
 * Moves one emergency copy into the store. The slot is dropped only when
 * the store already holds its words: the same words, or an earlier version
 * the stored record names (`holdsVersion`). It is written over the stored
 * record only when it was built on that record. Anything else is another
 * tab's version of the draft, and is kept as a copy beside it. The slot is
 * then cleared only while it still holds the version read here.
 */
async function recoverCopy(
  held: DraftRecord,
  store: DeviceStore,
  storage: Storage | null,
  wanted: () => boolean = () => slotHolds(held, storage)
): Promise<boolean> {
  const kept = () => {
    clearEmergencyIf(held, storage)
    return true
  }
  // A write that meets a newer revision looks again (another page wrote).
  // Recovery acts on the version it read only while the slot still holds
  // it: gone or replaced, the page that put it there has stored or kept
  // these words, or words built on them, since.
  for (let round = 0; round < 3; round++) {
    const stored = await store.get(held.localId)
    if (!wanted()) return true
    if (!stored) {
      // Its writer added it, and the page ended before this place went.
      const added = isPrivateId(held.localId)
        ? await store.get(draftIdOf(held.localId))
        : null
      if (added && tookThePlaceOf(added, held)) return kept()
      const result = await store.write(held, null)
      if (result.ok) return kept()
      if (result.reason === 'failed') return false
      continue
    }
    if (twoDrafts(stored, held)) {
      // Another account has the stored draft: its words, even the same, are
      // not these. What the slot's own account has needs no copy here.
      if (!hasUnsyncedWords(held) && !holdsDeviceOnly(held)) return kept()
      break
    }
    const same = sameWords(stored, held)
    // An account has the slot's copy and none the stored draft: the page
    // closed before the store heard whose it is. The same words in the
    // store are not that account's.
    const owned =
      held.ownerId !== null &&
      stored.ownerId === null &&
      stored.awaitsOwner === undefined
    // The store has the slot's words: the stored record is the slot's
    // version, has its words, or was built on it (it names it: newer words
    // of the same editor). The slot goes.
    if (
      !owned &&
      (holdsVersion(stored, held) || (same && held.rev <= stored.rev))
    )
      return kept()
    // The slot was built on the stored version (it names it, sent or
    // stored): those words are older, and the slot's go in the draft.
    // Not over an account's draft when they are no one's or another's.
    if (slotIsLater(held, stored)) {
      const result = await store.write(held, stored.rev)
      if (result.ok) return kept()
      if (result.reason === 'failed') return false
      continue
    }
    if (owned ? !hasUnsyncedWords(held) && !holdsDeviceOnly(held) : same)
      return kept()
    break
  }
  // Another tab's version: both are kept, the slot's words as a copy,
  // once (the editor that left them, or another page, may have kept them
  // already). A copy the writer deletes later stays deleted.
  const copy = await store.keep(keptCopy(held), undefined, {
    wanted,
    onto: keptBase(held, held),
    instead: (record) => tookThePlaceOf(held, record),
  })
  return copy ? kept() : !wanted()
}

/**
 * Stores the last words of a draft that its page has left (`left`), as the
 * next page would from the emergency slot: over the version they were built
 * on, or as a copy beside another tab's. `inSlot`: the slot holds them. It
 * could not take them otherwise, and they are only here. Returns whether this
 * device has them now.
 */
export async function storeLeft(
  left: DraftRecord,
  store: DeviceStore,
  storage: Storage | null,
  inSlot: boolean
): Promise<boolean> {
  if (store.kind === 'indexeddb')
    return recoverCopy(left, store, storage, inSlot ? undefined : () => true)
  // The slot is the store here. Another tab's version was in the way.
  if (inSlot) return true
  const copy = await store.keep(keptCopy(left), left.localId, {
    onto: keptBase(left, left),
  })
  return copy !== null
}

const sameWords = (a: DraftRecord, b: DraftRecord) =>
  fingerprint(a.title, a.doc) === fingerprint(b.title, b.doc)

/** The same words are another version when another account, or none, has
 * them. */
const sameVersion = (held: DraftRecord, version: DraftRecord) =>
  held.localId === version.localId &&
  held.rev === version.rev &&
  held.ownerId === version.ownerId &&
  held.serverId === version.serverId &&
  held.awaitsOwner === version.awaitsOwner &&
  revEntry(held) === revEntry(version)

/** Whether the slot holds this very version of the draft (its revision
 * and words). */
function slotHolds(
  version: DraftRecord,
  storage: Storage | null | undefined
): boolean {
  return emergencyCopies(storage).some((held) => sameVersion(held, version))
}

/** Clears the slot while it holds this very version of the draft (its
 * revision and words): a version written there since stays. */
export function clearEmergencyIf(
  version: DraftRecord,
  storage: Storage | null | undefined = safeLocalStorage()
): void {
  clearEmergency(version.localId, storage, (held) => sameVersion(held, version))
}

/** A draft's words kept as a draft of their own, beside the stored
 * version: the editor's own fork, as the store makes it. Its id follows
 * from the draft and the words. */
export function keptCopy(held: DraftRecord): DraftRecord {
  const copy: DraftRecord = {
    localId: keptCopyId(held.localId, fingerprint(held.title, held.doc)),
    serverId: null,
    ownerId: held.ownerId,
    title: forkTitle(held.title),
    doc: held.doc,
    rev: 1,
    baseUpdatedAt: null,
    baseFingerprint: null,
    shareLine: held.shareLine,
    savedAt: held.savedAt,
    syncedRev: null,
  }
  if (held.askedToAdd) copy.askedToAdd = true
  if (held.wasPrivate) copy.wasPrivate = true
  if (held.kept) copy.kept = held.kept
  if (held.original) copy.original = held.original
  return copy
}
