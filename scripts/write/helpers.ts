/**
 * Test helpers for the device store and the saving model: an isolated
 * IndexedDB per test, a localStorage that can refuse writes, and an
 * account that can fail, hang, answer late or change under the editor.
 */
import { IDBFactory } from 'fake-indexeddb'
import type { JSONContent } from '@tiptap/core'
import { openDeviceStore, type DeviceStore } from '../../lib/drafts/deviceStore'
import {
  DraftChangedError,
  DraftGoneError,
  DraftLockedError,
  DraftRefusedError,
  type AccountPort,
  type AccountRow,
  type SaveRequest,
  type SaveResult,
} from '../../lib/drafts/session'
import type { KeptFields } from '../../lib/drafts/record'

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

/**
 * The account, as `write.saveDraft` behaves: an update names its base and
 * is refused (`draft-changed`) when the row has moved on; a create with a
 * known client id returns the draft it made and writes nothing; title and
 * document only, so excerpt, tags, cover and notes are never touched; every
 * save moves `updatedAt` forward. Stricter in one way: an update without a
 * base (which the real one would apply over anything) is refused, so a
 * session that sends one fails its tests.
 *
 * Modes: `ok`; `fail` (rejects with a plain error); `hang` (answers only
 * when released); `drop` (applies, then never answers).
 */
export class FakeAccount implements AccountPort {
  rows = new Map<string, StoredDraft>()
  calls: SaveRequest[] = []
  mode: 'ok' | 'fail' | 'hang' | 'drop' = 'ok'
  private held: { request: SaveRequest; answer: Deferred<SaveResult> }[] = []
  private clients = new Map<string, string>()
  private next = 1
  private clock = 1_000
  /** Rows created (not create calls: a repeated create makes none). */
  creates = 0
  /** Called with each request before it is answered (order checks). */
  onSave: ((request: SaveRequest) => void) | null = null

  constructor(readonly authorId = 'u1') {}

  async save(request: SaveRequest): Promise<SaveResult> {
    this.calls.push(structuredClone(request))
    this.onSave?.(request)
    if (this.mode === 'fail') throw new Error('Network down')
    if (this.mode === 'hang') {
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

  get createCalls() {
    return this.calls.filter((c) => c.id === null).length
  }

  private apply(request: SaveRequest): SaveResult {
    if (request.title.length > 200) throw new DraftRefusedError('title')
    if (JSON.stringify(request.content).length > 800 * 1024)
      throw new DraftRefusedError('size')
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
      return { id: request.id, updatedAt: this.clock }
    }
    if (request.clientId) {
      const known = this.clients.get(request.clientId)
      const existing = known ? this.rows.get(known) : undefined
      if (existing) return { id: existing.id, updatedAt: existing.updatedAt }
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
    if (request.clientId) this.clients.set(request.clientId, id)
    return { id, updatedAt: this.clock }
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

  /** Fields this editor never changes, set on the account's row (as the
   * earlier editor did). */
  setKept(id: string, kept: KeptFields) {
    const row = this.rows.get(id)!
    this.rows.set(id, { ...row, kept })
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
