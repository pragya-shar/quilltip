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
  type AccountPort,
  type AccountRow,
  type SaveRequest,
  type SaveResult,
} from '../../lib/drafts/session'
import { fingerprint, type KeptFields } from '../../lib/drafts/record'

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
 * The account, as `articles.saveDraft` behaves today (no base check): a
 * save with an id replaces the row; without one it creates a row. Modes:
 * `ok`, `fail` (rejects), `hang` (answers only when released), and
 * `refuse-changed` (refuses a stale base the way the planned check will).
 */
export class FakeAccount implements AccountPort {
  rows = new Map<string, StoredDraft>()
  calls: SaveRequest[] = []
  mode: 'ok' | 'fail' | 'hang' | 'refuse-changed' = 'ok'
  private held: { request: SaveRequest; answer: Deferred<SaveResult> }[] = []
  private next = 1
  private clock = 1_000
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

  get creates() {
    return this.calls.filter((c) => c.id === null).length
  }

  private apply(request: SaveRequest): SaveResult {
    this.clock += 10
    if (request.id) {
      const row = this.rows.get(request.id)
      if (!row || row.authorId !== this.authorId) throw new DraftGoneError()
      if (
        this.mode === 'refuse-changed' &&
        request.baseUpdatedAt !== null &&
        request.baseUpdatedAt !== row.updatedAt
      )
        throw new DraftChangedError()
      // Today's saveDraft writes every field it is given, clearing the
      // ones left out.
      this.rows.set(request.id, {
        ...row,
        title: request.title,
        content: structuredClone(request.content),
        updatedAt: this.clock,
        kept: { ...(request.kept ?? {}) },
      })
      return { id: request.id, updatedAt: this.clock }
    }
    const id = `a${String(this.next++).padStart(5, '0')}`
    this.rows.set(id, {
      id,
      authorId: this.authorId,
      title: request.title,
      content: structuredClone(request.content),
      updatedAt: this.clock,
      published: false,
      kept: { ...(request.kept ?? {}) },
    })
    return { id, updatedAt: this.clock }
  }

  async findCreated(fp: string): Promise<string | null> {
    for (const row of this.rows.values())
      if (fingerprint(row.title, row.content) === fp) return row.id
    return null
  }

  /** When false, the account's copy is not read before an update (as a
   * subscription-only editor would behave). */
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

  row(id: string): AccountRow | null {
    const row = this.rows.get(id)
    return row ? structuredClone(row) : null
  }
}
