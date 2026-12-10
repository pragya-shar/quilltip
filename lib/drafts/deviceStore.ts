/**
 * Drafts kept on this device: IndexedDB `quilltip-drafts`, store `drafts`,
 * keyed by `localId`, with one emergency copy of the open draft in
 * localStorage. Loaded after first paint only; nothing here runs on the
 * server.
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
  fingerprint,
  forkTitle,
  hasUnsyncedWords,
  keptCopyId,
  newLocalId,
  parseRecord,
  type DraftRecord,
} from './record'

export type WriteResult =
  | { ok: true; record: DraftRecord }
  | { ok: false; reason: 'conflict'; stored: DraftRecord }
  | { ok: false; reason: 'failed'; error: unknown }

export type DeviceStore = {
  /** 'indexeddb', or 'emergency' when IndexedDB cannot be used and the
   * localStorage slot holds the open draft alone. */
  readonly kind: 'indexeddb' | 'emergency'
  get(localId: string): Promise<DraftRecord | null>
  /** The record holding an article, newest revision first if several. */
  findByServerId(serverId: string): Promise<DraftRecord | null>
  /** Every readable record; damaged ones are skipped, never deleted. */
  list(): Promise<DraftRecord[]>
  /**
   * Writes `record` if the stored revision is `expectedRev` (null: the
   * writer has seen none). A missing record is written whatever was
   * expected. Never lowers a revision, never drops a known article id,
   * keeps the highest confirmed revision.
   */
  write(record: DraftRecord, expectedRev: number | null): Promise<WriteResult>
  /** Read, change and write one record in one transaction. */
  update(
    localId: string,
    change: (stored: DraftRecord) => DraftRecord | null
  ): Promise<DraftRecord | null>
  /** Puts and removes several records in one transaction (all or none).
   * A removal with `ifRev` happens only while the stored revision is it. */
  commit(ops: {
    put?: DraftRecord[]
    remove?: { localId: string; ifRev?: number }[]
  }): Promise<boolean>
  /** Removes a record (`ifRev`: only at that revision). */
  remove(localId: string, ifRev?: number): Promise<boolean>
  /**
   * Keeps `copy`, a draft's words beside another version of that draft, in
   * one transaction, and returns the record that holds them (null: not
   * stored). It never replaces a record:
   * - a copy that holds the same words already (same owner, same title, no
   *   article) is returned, and nothing is written;
   * - else `copy` is stored under its own id if that id is free, and under a
   *   new id if a record holds it (a copy the writer has changed since).
   */
  keep(copy: DraftRecord): Promise<DraftRecord | null>
}

/** Whether `record` holds the same words as `copy`, as its kept copy. */
function sameKept(record: DraftRecord, copy: DraftRecord): boolean {
  return (
    record.serverId === null &&
    record.ownerId === copy.ownerId &&
    record.title === copy.title &&
    fingerprint(record.title, record.doc) === fingerprint(copy.title, copy.doc)
  )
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
    serverId: next.serverId ?? stored.serverId,
    syncedRev:
      stored.syncedRev === null
        ? next.syncedRev
        : next.syncedRev === null
          ? stored.syncedRev
          : Math.max(stored.syncedRev, next.syncedRev),
  }
  if (out.syncedRev !== null && out.syncedRev > out.rev) out.syncedRev = out.rev
  if (stored.original && !next.original) out.original = stored.original
  if (
    next.sentFingerprints === undefined &&
    stored.sentFingerprints !== undefined
  )
    out.sentFingerprints = stored.sentFingerprints
  return out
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
  if (stored.rev !== expectedRev || record.rev < stored.rev)
    return { conflict: stored }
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

function indexedDbStore(db: IDBDatabase): DeviceStore {
  const tx = (mode: IDBTransactionMode) => {
    const t = db.transaction(DRAFTS_STORE, mode)
    return { t, store: t.objectStore(DRAFTS_STORE) }
  }
  const all = async (): Promise<DraftRecord[]> => {
    const { store } = tx('readonly')
    const values = await request(store.getAll())
    return values.map(parseRecord).filter((r): r is DraftRecord => r !== null)
  }
  return {
    kind: 'indexeddb',
    async get(localId) {
      const { store } = tx('readonly')
      return parseRecord(await request(store.get(localId)))
    },
    async findByServerId(serverId) {
      const { store } = tx('readonly')
      const values = await request(store.index('serverId').getAll(serverId))
      const records = values
        .map(parseRecord)
        .filter((r): r is DraftRecord => r !== null)
        .sort((a, b) => b.savedAt - a.savedAt || b.rev - a.rev)
      return records[0] ?? null
    },
    list: all,
    async write(record, expectedRev) {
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
        }
        await finished
        return result
      } catch (error) {
        return { ok: false, reason: 'failed', error }
      }
    },
    async update(localId, change) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        const stored = parseRecord(await request(store.get(localId)))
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
    async commit({ put = [], remove = [] }) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        for (const r of remove) {
          const stored = parseRecord(await request(store.get(r.localId)))
          if (!stored) continue
          if (r.ifRev !== undefined && stored.rev !== r.ifRev) {
            t.abort()
            await finished.catch(() => {})
            return false
          }
          store.delete(r.localId)
        }
        for (const record of put) store.put(record)
        await finished
        return true
      } catch {
        return false
      }
    },
    async remove(localId, ifRev) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        const stored = parseRecord(await request(store.get(localId)))
        let removed = false
        if (stored && (ifRev === undefined || stored.rev === ifRev)) {
          store.delete(localId)
          removed = true
        }
        await finished
        return removed
      } catch {
        return false
      }
    },
    async keep(copy) {
      try {
        const { t, store } = tx('readwrite')
        const finished = done(t)
        const values = await request(store.getAll())
        const records = values
          .map(parseRecord)
          .filter((r): r is DraftRecord => r !== null)
        let kept = records.find((r) => sameKept(r, copy)) ?? null
        if (!kept) {
          const taken = records.some((r) => r.localId === copy.localId)
          kept = taken ? { ...copy, localId: newLocalId() } : copy
          store.put(kept)
        }
        await finished
        return kept
      } catch {
        return null
      }
    },
  }
}

// ---------------------------------------------------------------------------
// The emergency slot

export type SlotWrite =
  | 'written'
  /** The slot holds another draft's unsaved words (or a later revision of
   * this one), which are never replaced. */
  | 'taken'
  /** Storage is blocked or full. */
  | 'refused'

/**
 * Writes a draft to the one emergency slot, synchronously. The slot holds
 * one draft: another draft's words the account lacks are never replaced,
 * nor a later revision of the same draft.
 */
export function emergencyWrite(
  record: DraftRecord,
  storage: Storage | null | undefined = safeLocalStorage()
): SlotWrite {
  if (!storage) return 'refused'
  const held = readEmergency(storage)
  if (held) {
    if (held.localId !== record.localId && hasUnsyncedWords(held))
      return 'taken'
    if (held.localId === record.localId && held.rev > record.rev) return 'taken'
  }
  try {
    storage.setItem(EMERGENCY_KEY, JSON.stringify(record))
    return 'written'
  } catch {
    return 'refused'
  }
}

/** `emergencyWrite`, as whether the slot now holds the draft. */
export function writeEmergency(
  record: DraftRecord,
  storage: Storage | null | undefined = safeLocalStorage()
): boolean {
  return emergencyWrite(record, storage) === 'written'
}

export function readEmergency(
  storage: Storage | null | undefined = safeLocalStorage()
): DraftRecord | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(EMERGENCY_KEY)
    return raw ? parseRecord(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

/** Removes the slot (only when it holds `localId`, if given). */
export function clearEmergency(
  localId?: string,
  storage: Storage | null | undefined = safeLocalStorage()
): void {
  if (!storage) return
  try {
    if (localId !== undefined) {
      const held = readEmergency(storage)
      if (held && held.localId !== localId) return
    }
    storage.removeItem(EMERGENCY_KEY)
  } catch {
    // Storage blocked: nothing to clear.
  }
}

export function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** The store when IndexedDB cannot be used: the slot holds one draft. */
function emergencyStore(storage: Storage | null): DeviceStore {
  const read = async () => readEmergency(storage)
  return {
    kind: 'emergency',
    async get(localId) {
      const held = await read()
      return held?.localId === localId ? held : null
    },
    async findByServerId(serverId) {
      const held = await read()
      return held?.serverId === serverId ? held : null
    },
    async list() {
      const held = await read()
      return held ? [held] : []
    },
    async write(record, expectedRev) {
      const held = await read()
      const stored = held?.localId === record.localId ? held : null
      const decision = decide(stored, record, expectedRev)
      if ('conflict' in decision)
        return { ok: false, reason: 'conflict', stored: decision.conflict }
      // One slot: another draft's unsaved words are never replaced.
      const slot = emergencyWrite(decision.put, storage)
      return slot === 'written'
        ? { ok: true, record: decision.put }
        : {
            ok: false,
            reason: 'failed',
            error: new Error(
              slot === 'taken'
                ? 'The emergency copy holds another draft'
                : 'Storage refused'
            ),
          }
    },
    async update(localId, change) {
      const held = await read()
      if (!held || held.localId !== localId) return null
      const next = change(held)
      if (next) writeEmergency(merged(held, next), storage)
      return next
    },
    async commit({ put = [], remove = [] }) {
      const held = await read()
      for (const r of remove)
        if (held?.localId === r.localId) {
          if (r.ifRev !== undefined && held.rev !== r.ifRev) return false
        }
      if (put.length > 1) return false
      if (remove.some((r) => r.localId === held?.localId))
        clearEmergency(undefined, storage)
      if (put[0]) return writeEmergency(put[0], storage)
      return true
    },
    async remove(localId, ifRev) {
      const held = await read()
      if (!held || held.localId !== localId) return false
      if (ifRev !== undefined && held.rev !== ifRev) return false
      clearEmergency(undefined, storage)
      return true
    },
    async keep(copy) {
      // One slot, and it is never written over: the copy goes in only when
      // the slot is empty.
      const held = await read()
      if (held) return sameKept(held, copy) ? held : null
      return writeEmergency(copy, storage) ? copy : null
    },
  }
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
 * alone. Then moves a newer emergency copy (left by a page that closed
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
 * settles once the emergency copy is moved in. A page that reads nothing
 * stored (a new draft) starts at once; one that reads waits for it.
 */
export async function openDeviceStoreFirst(
  env: StoreEnv = {}
): Promise<{ store: DeviceStore; recovered: Promise<void> }> {
  const storage = env.storage === undefined ? safeLocalStorage() : env.storage
  const factory =
    env.indexedDB === undefined ? defaultIndexedDb() : env.indexedDB
  const none = Promise.resolve()
  if (!factory) return { store: emergencyStore(storage), recovered: none }
  let store: DeviceStore
  try {
    store = indexedDbStore(
      await openDatabase(factory, env.openTimeoutMs ?? 4000)
    )
  } catch {
    return { store: emergencyStore(storage), recovered: none }
  }
  return { store, recovered: recoverEmergency(store, storage) }
}

/** Moves the emergency copy into the store when it is newer; clears it
 * once the store holds that revision or a later one. */
export async function recoverEmergency(
  store: DeviceStore,
  storage: Storage | null
): Promise<void> {
  if (store.kind !== 'indexeddb') return
  const held = readEmergency(storage)
  if (!held) return
  const stored = await store.get(held.localId)
  const same =
    stored !== null &&
    fingerprint(stored.title, stored.doc) === fingerprint(held.title, held.doc)
  if (stored && (stored.rev > held.rev || (stored.rev === held.rev && same))) {
    clearEmergency(held.localId, storage)
    return
  }
  if (stored && stored.rev === held.rev) {
    // The same revision with other words: two tabs each stored their own
    // next revision of the draft. Both are kept, as the editor keeps both
    // when its write meets another tab's: the slot's words as a copy, once.
    // The editor that left them, or another page, may have kept them
    // already.
    // Kept, or kept already: the slot's words are in the store, and a
    // copy the writer deletes later stays deleted.
    if (await store.keep(keptCopy(held))) clearEmergency(held.localId, storage)
    return
  }
  const result = await store.write(held, stored?.rev ?? null)
  if (result.ok) clearEmergency(held.localId, storage)
}

/** Clears the slot when it holds draft `localId` with these words
 * (`words`, their fingerprint): they are kept as a copy now. */
export function clearEmergencyOf(
  localId: string,
  words: string,
  storage: Storage | null | undefined = safeLocalStorage()
): void {
  const held = readEmergency(storage)
  if (
    held &&
    held.localId === localId &&
    fingerprint(held.title, held.doc) === words
  )
    clearEmergency(localId, storage)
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
  if (held.kept) copy.kept = held.kept
  if (held.original) copy.original = held.original
  return copy
}
