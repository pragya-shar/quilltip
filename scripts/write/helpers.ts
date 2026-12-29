/**
 * Test helpers for the device store and the saving model: an isolated
 * IndexedDB per test, a localStorage that can refuse writes, and an
 * account that can fail, hang, answer late or change under the editor.
 */
import { IDBFactory } from 'fake-indexeddb'
import type { JSONContent } from '@tiptap/core'
import {
  emergencyCopies,
  openDeviceStore,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import {
  DraftChangedError,
  DraftGoneError,
  DraftLockedError,
  DraftRefusedError,
  WrongAccountError,
  type AccountPort,
  type AccountRow,
  type SaveRequest,
  type SaveResult,
} from '../../lib/drafts/session'
import {
  DRAFTS_DB,
  DRAFTS_DB_VERSION,
  DRAFTS_STORE,
  type DraftRecord,
  type KeptFields,
} from '../../lib/drafts/record'
import { ConvexError } from 'convex/values'
import { documentShapeProblem } from '../../convex/lib/write/document'

export class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  /** When set, setItem throws as a full or blocked storage does. */
  refuse = false
  get length() {
    return this.map.size
  }
  clear() {
    this.map.clear()
  }
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  setItem(key: string, value: string) {
    if (this.refuse)
      throw new DOMException(
        'The quota has been exceeded.',
        'QuotaExceededError'
      )
    this.map.set(key, String(value))
  }
}

export async function freshStore(
  storage: Storage | null = new MemoryStorage()
): Promise<{ store: DeviceStore; storage: Storage | null; idb: IDBFactory }> {
  const idb = new IDBFactory()
  const store = await openDeviceStore({ indexedDB: idb, storage })
  return { store, storage, idb }
}

/** The first draft in the emergency slot. */
export const inSlot = (storage: Storage | null): DraftRecord | null =>
  emergencyCopies(storage)[0] ?? null

/** Puts records straight into IndexedDB, as an earlier version left them. */
export function putStored(
  idb: IDBFactory,
  ...records: DraftRecord[]
): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = idb.open(DRAFTS_DB, DRAFTS_DB_VERSION)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const tx = open.result.transaction(DRAFTS_STORE, 'readwrite')
      for (const record of records) tx.objectStore(DRAFTS_STORE).put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    }
  })
}

export const doc = (...paragraphs: string[]): JSONContent => ({
  type: 'doc',
  content: paragraphs.map((text) =>
    text
      ? { type: 'paragraph', content: [{ type: 'text', text }] }
      : { type: 'paragraph' }
  ),
})

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export type StoredDraft = {
  id: string
  authorId: string
  title: string
  content: JSONContent
  updatedAt: number
  published: boolean
  kept: KeptFields
}

const CLIENT_ID = /^l-[0-9a-f-]{36}$/
const encoder = new TextEncoder()

/**
 * The account, as `write.saveDraft` behaves: an update names its base and
 * is refused (`draft-changed`) when the row has moved on; a create with a
 * client id this author already used returns that draft (`created: false`)
 * and writes nothing, and another author's client id is never matched; a
 * malformed client id is refused; the document's size is its JSON in
 * UTF-8 bytes; title and document only, so excerpt, tags, cover and notes
 * are never touched; every save moves `updatedAt` forward. Stricter in one
 * way: an update without a base (which the real one would apply over
 * anything) is refused, so a session that sends one fails its tests.
 *
 * Modes, as the real client behaves:
 * - `ok`;
 * - `offline` (also `hang`): the call is queued and answered only when
 *   released, as the client holds a mutation until it is back online;
 * - `refuse`: the account refuses with a plain error (a server error; the
 *   client never rejects for being offline);
 * - `drop`: applied, and the answer never arrives (a reload cut it off).
 */
export class FakeAccount implements AccountPort {
  rows = new Map<string, StoredDraft>()
  calls: SaveRequest[] = []
  mode: 'ok' | 'offline' | 'hang' | 'refuse' | 'drop' = 'ok'
  private held: { request: SaveRequest; answer: Deferred<SaveResult> }[] = []
  /** `${author}:${clientId}` to the draft a create made. */
  private clients = new Map<string, string>()
  private clock = 1_000
  /** Rows created (not create calls: a repeated create makes none). */
  creates = 0
  /** Called with each request before it is answered (order checks). */
  onSave: ((request: SaveRequest) => void) | null = null

  /** `next`: the number of its first row. Real accounts never share a row's
   * id; two fakes in one test need different ones. */
  constructor(
    public authorId = 'u1',
    private next = 1
  ) {}

  async save(request: SaveRequest): Promise<SaveResult> {
    this.calls.push(structuredClone(request))
    this.onSave?.(request)
    if (this.mode === 'refuse') throw new Error('The account refused the call')
    if (this.mode === 'hang' || this.mode === 'offline') {
      const answer = deferred<SaveResult>()
      this.held.push({ request: structuredClone(request), answer })
      return answer.promise
    }
    if (this.mode === 'drop') {
      try {
        this.apply(request)
      } catch {
        // Refused or not: the answer never arrives either way.
      }
      return new Promise<SaveResult>(() => {})
    }
    return this.apply(request)
  }

  /** Answers every held save, in order, as the server would. */
  release() {
    const held = this.held
    this.held = []
    for (const { request, answer } of held) {
      try {
        answer.resolve(this.apply(request))
      } catch (error) {
        answer.reject(error)
      }
    }
  }

  /** Refuses every held save, as a server fault would. */
  refuseHeld() {
    const held = this.held
    this.held = []
    for (const { answer } of held)
      answer.reject(new Error('The account refused the call'))
  }

  get createCalls() {
    return this.calls.filter((c) => c.id === null).length
  }

  private apply(request: SaveRequest): SaveResult {
    if (
      request.forAccount !== undefined &&
      request.forAccount !== this.authorId
    )
      throw new WrongAccountError()
    if (request.title.length > 200) throw new DraftRefusedError('title')
    if (request.clientId !== null && !CLIENT_ID.test(request.clientId))
      throw new Error('invalid-client-id')
    if (
      encoder.encode(JSON.stringify(request.content ?? null)).length >
      800 * 1024
    )
      throw new DraftRefusedError('size')
    // The account's own check of what it stores (nesting, lists, shape).
    const shape = documentShapeProblem(request.content)
    if (shape) throw new ConvexError(shape)
    if (request.id) {
      const row = this.rows.get(request.id)
      if (!row || row.authorId !== this.authorId) throw new DraftGoneError()
      if (row.published) throw new DraftLockedError()
      if (request.baseUpdatedAt === null)
        throw new Error('An update without a base')
      if (request.baseUpdatedAt !== row.updatedAt)
        throw new DraftChangedError(row.updatedAt)
      this.clock = Math.max(this.clock + 10, row.updatedAt + 1)
      this.rows.set(request.id, {
        ...row,
        title: request.title,
        content: structuredClone(request.content),
        updatedAt: this.clock,
      })
      return { id: request.id, updatedAt: this.clock, created: false }
    }
    const clientKey = request.clientId
      ? `${this.authorId}:${request.clientId}`
      : null
    if (clientKey) {
      const known = this.clients.get(clientKey)
      const existing = known ? this.rows.get(known) : undefined
      if (existing && existing.authorId === this.authorId) {
        // The draft this id made was published since.
        if (existing.published) throw new DraftLockedError()
        return {
          id: existing.id,
          updatedAt: existing.updatedAt,
          created: false,
        }
      }
    }
    this.clock += 10
    const id = `a${String(this.next++).padStart(5, '0')}`
    this.creates++
    this.rows.set(id, {
      id,
      authorId: this.authorId,
      title: request.title,
      content: structuredClone(request.content),
      updatedAt: this.clock,
      published: false,
      kept: {},
    })
    if (clientKey) this.clients.set(clientKey, id)
    return { id, updatedAt: this.clock, created: true }
  }

  /** When false, reading the account's copy fails (an account error). */
  reads = true

  readRow = async (id: string): Promise<AccountRow | null> => {
    if (!this.reads) return Promise.reject(new Error('Not read'))
    return this.row(id)
  }

  /** Another device saves this draft. */
  editElsewhere(id: string, title: string, content: JSONContent) {
    const row = this.rows.get(id)!
    this.clock += 10
    this.rows.set(id, { ...row, title, content, updatedAt: this.clock })
  }

  /** The account's time for the draft moves and its words do not (a mint,
   * a confirmed tip). */
  touch(id: string) {
    const row = this.rows.get(id)!
    this.clock += 10
    this.rows.set(id, { ...row, updatedAt: this.clock })
  }

  /** Fields this editor never changes, set on the account's row (as the
   * earlier editor did). */
  setKept(id: string, kept: KeptFields) {
    const row = this.rows.get(id)!
    this.rows.set(id, { ...row, kept })
  }

  /** The draft is deleted (on another device): its id record goes too, so
   * a later create with that client id makes a new draft. */
  deleteRow(id: string) {
    this.rows.delete(id)
    for (const [key, value] of this.clients)
      if (value === id) this.clients.delete(key)
  }

  publish(id: string) {
    const row = this.rows.get(id)!
    this.clock += 10
    this.rows.set(id, { ...row, published: true, updatedAt: this.clock })
  }

  row(id: string): AccountRow | null {
    const row = this.rows.get(id)
    return row ? structuredClone(row) : null
  }
}
