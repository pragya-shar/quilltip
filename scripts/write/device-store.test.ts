import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import {
  openDeviceStore,
  readEmergency,
  writeEmergency,
} from '../../lib/drafts/deviceStore'
import {
  EMERGENCY_KEY,
  LEGACY_BACKUP_KEY,
  newLocalId,
  type DraftRecord,
} from '../../lib/drafts/record'
import {
  LEGACY_BASE,
  backupHoldsUnsavedWords,
  hasMeaningfulBackupContent,
  migrateLegacyBackup,
  parseLegacyBackup,
} from '../../lib/drafts/legacyBackup'
import {
  clearSyncedRecords,
  pruneRecords,
  removable,
} from '../../lib/drafts/maintenance'
import { MemoryStorage, doc, freshStore } from './helpers'

const record = (over: Partial<DraftRecord> = {}): DraftRecord => ({
  localId: newLocalId(),
  serverId: null,
  ownerId: 'u1',
  title: 'A small thing',
  doc: doc('The kettle knows before I do.'),
  rev: 1,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: 1,
  syncedRev: null,
  ...over,
})

afterEach(() => vi.restoreAllMocks())

describe('the device store', () => {
  it('writes a draft and reads it back, by local id and by article id', async () => {
    const { store } = await freshStore()
    const r = record({ serverId: 'a00001' })
    expect((await store.write(r, null)).ok).toBe(true)
    expect(await store.get(r.localId)).toEqual(r)
    expect((await store.findByServerId('a00001'))?.localId).toBe(r.localId)
    expect(await store.list()).toHaveLength(1)
  })

  it('refuses a write over a revision the writer has not seen', async () => {
    const { store } = await freshStore()
    const r = record()
    await store.write(r, null)
    expect((await store.write({ ...r, rev: 2 }, 1)).ok).toBe(true)
    // Another writer (a second tab) still thinks revision 1 is stored.
    const stale = await store.write({ ...r, rev: 2, title: 'Other' }, 1)
    expect(stale).toMatchObject({ ok: false, reason: 'conflict' })
    expect((await store.get(r.localId))?.title).toBe('A small thing')
  })

  it('never replaces a revision with a lower one', async () => {
    const { store } = await freshStore()
    const r = record({ rev: 5 })
    await store.write(r, null)
    const late = await store.write({ ...r, rev: 4, title: 'Late' }, 5)
    expect(late.ok).toBe(false)
    expect((await store.get(r.localId))?.rev).toBe(5)
  })

  it('writes a record that went missing (removed once the account had it)', async () => {
    const { store } = await freshStore()
    const r = record({ rev: 3 })
    expect((await store.write(r, 2)).ok).toBe(true)
  })

  it('never drops a known article id or a confirmed revision on write', async () => {
    const { store } = await freshStore()
    const r = record()
    await store.write(r, null)
    await store.update(r.localId, (s) => ({
      ...s,
      serverId: 'a00009',
      syncedRev: 1,
    }))
    // A tab that has not heard of the id writes its next change.
    const result = await store.write({ ...r, rev: 2 }, 1)
    expect(result.ok && result.record.serverId).toBe('a00009')
    expect((await store.get(r.localId))?.syncedRev).toBe(1)
  })

  it('skips a damaged record when reading, and keeps it aside when writing over it', async () => {
    const { store, idb } = await freshStore()
    const r = record()
    // Write a damaged value under the same key, straight into IndexedDB.
    await new Promise<void>((resolve, reject) => {
      const open = idb.open('quilltip-drafts', 1)
      open.onsuccess = () => {
        const tx = open.result.transaction('drafts', 'readwrite')
        tx.objectStore('drafts').put({ localId: r.localId, title: 42 })
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      }
    })
    expect(await store.get(r.localId)).toBeNull()
    expect(await store.list()).toEqual([])
    expect((await store.write(r, null)).ok).toBe(true)
    const keys = await new Promise<IDBValidKey[]>((resolve) => {
      const open = idb.open('quilltip-drafts', 1)
      open.onsuccess = () => {
        const req = open.result
          .transaction('drafts')
          .objectStore('drafts')
          .getAllKeys()
        req.onsuccess = () => resolve(req.result)
      }
    })
    expect(
      keys.some((k) => String(k).startsWith(`${r.localId}#damaged-`))
    ).toBe(true)
  })

  it('reports a quota error instead of throwing', async () => {
    const { store } = await freshStore()
    const put = vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(() => {
        throw new DOMException(
          'The quota has been exceeded.',
          'QuotaExceededError'
        )
      })
    const result = await store.write(record(), null)
    expect(result).toMatchObject({ ok: false, reason: 'failed' })
    put.mockRestore()
  })

  it('removes a record only at the revision asked for', async () => {
    const { store } = await freshStore()
    const r = record({ rev: 2 })
    await store.write(r, null)
    expect(await store.remove(r.localId, 1)).toBe(false)
    expect(await store.remove(r.localId, 2)).toBe(true)
    expect(await store.get(r.localId)).toBeNull()
  })

  it('puts and removes in one step, or not at all', async () => {
    const { store } = await freshStore()
    const a = record({ rev: 2 })
    const b = record()
    await store.write(a, null)
    expect(
      await store.commit({
        put: [b],
        remove: [{ localId: a.localId, ifRev: 1 }],
      })
    ).toBe(false)
    expect(await store.get(b.localId)).toBeNull()
    expect(await store.get(a.localId)).not.toBeNull()
    expect(
      await store.commit({
        put: [b],
        remove: [{ localId: a.localId, ifRev: 2 }],
      })
    ).toBe(true)
    expect(await store.get(a.localId)).toBeNull()
    expect(await store.get(b.localId)).not.toBeNull()
  })
})

describe('without IndexedDB', () => {
  it('holds the open draft in the emergency copy', async () => {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    expect(store.kind).toBe('emergency')
    const r = record()
    expect((await store.write(r, null)).ok).toBe(true)
    expect(readEmergency(storage)?.localId).toBe(r.localId)
    expect((await store.get(r.localId))?.title).toBe('A small thing')
  })

  it('never replaces another draft with unsaved words in the one slot', async () => {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    const first = record()
    await store.write(first, null)
    const second = await store.write(record(), null)
    expect(second.ok).toBe(false)
    expect(readEmergency(storage)?.localId).toBe(first.localId)
  })

  it('uses the slot when IndexedDB never opens', async () => {
    const storage = new MemoryStorage()
    const hanging = {
      open: () => ({}) as IDBOpenDBRequest,
    } as unknown as IDBFactory
    const store = await openDeviceStore({
      indexedDB: hanging,
      storage,
      openTimeoutMs: 20,
    })
    expect(store.kind).toBe('emergency')
  })

  it('uses the slot when opening IndexedDB throws (blocked storage)', async () => {
    const throwing = {
      open: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      },
    } as unknown as IDBFactory
    const store = await openDeviceStore({
      indexedDB: throwing,
      storage: new MemoryStorage(),
    })
    expect(store.kind).toBe('emergency')
  })
})

describe('the emergency copy', () => {
  it('moves into IndexedDB when it is newer, then clears', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const first = await openDeviceStore({ indexedDB: idb, storage })
    const r = record({ rev: 3 })
    await first.write(r, null)
    // The page closed before IndexedDB finished revision 4.
    expect(writeEmergency({ ...r, rev: 4, title: 'Newer' }, storage)).toBe(true)
    const reopened = await openDeviceStore({ indexedDB: idb, storage })
    expect((await reopened.get(r.localId))?.title).toBe('Newer')
    expect(storage.getItem(EMERGENCY_KEY)).toBeNull()
  })

  it('is dropped when IndexedDB already holds that revision or later', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const first = await openDeviceStore({ indexedDB: idb, storage })
    const r = record({ rev: 5, title: 'Stored' })
    await first.write(r, null)
    writeEmergency({ ...r, rev: 4, title: 'Older' }, storage)
    const reopened = await openDeviceStore({ indexedDB: idb, storage })
    expect((await reopened.get(r.localId))?.title).toBe('Stored')
    expect(storage.getItem(EMERGENCY_KEY)).toBeNull()
  })

  it('reports a refused write', () => {
    const storage = new MemoryStorage()
    storage.refuse = true
    expect(writeEmergency(record(), storage)).toBe(false)
  })
})

describe('the earlier editor backup', () => {
  const backup = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      title: 'Kettle',
      content: doc('The kettle knows before I do.'),
      writerNotes: 'check the ending',
      tags: ['home'],
      savedAt: 500,
      ...over,
    })

  it('moves into the device store as a draft of this browser only, and removes the old key', async () => {
    const { store, storage } = await freshStore()
    storage!.setItem(LEGACY_BACKUP_KEY, backup({ articleId: 'a00042' }))
    const moved = await migrateLegacyBackup(store, storage)
    expect(moved).toMatchObject({
      serverId: 'a00042',
      // Which account wrote it is not known: no account, until added.
      ownerId: null,
      title: 'Kettle',
      baseFingerprint: LEGACY_BASE,
      kept: { writerNotes: 'check the ending', tags: ['home'] },
      syncedRev: null,
    })
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).toBeNull()
    expect((await store.findByServerId('a00042'))?.title).toBe('Kettle')
  })

  it('keeps the old key when the device store refuses the write', async () => {
    const { store, storage } = await freshStore()
    storage!.setItem(LEGACY_BACKUP_KEY, backup())
    vi.spyOn(store, 'write').mockResolvedValue({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    expect(await migrateLegacyBackup(store, storage)).toBeNull()
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).not.toBeNull()
  })

  it('removes an empty or unreadable backup', async () => {
    const { store, storage } = await freshStore()
    storage!.setItem(
      LEGACY_BACKUP_KEY,
      backup({
        title: 'Untitled',
        content: doc(''),
        writerNotes: undefined,
        tags: undefined,
      })
    )
    expect(await migrateLegacyBackup(store, storage)).toBeNull()
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).toBeNull()
    storage!.setItem(LEGACY_BACKUP_KEY, '{not json')
    expect(await migrateLegacyBackup(store, storage)).toBeNull()
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).toBeNull()
    expect(await store.list()).toEqual([])
  })

  it('becomes a draft of its own when this device already holds that article', async () => {
    const { store, storage } = await freshStore()
    await store.write(record({ localId: 's-a00042', serverId: 'a00042' }), null)
    storage!.setItem(LEGACY_BACKUP_KEY, backup({ articleId: 'a00042' }))
    const moved = await migrateLegacyBackup(store, storage)
    expect(moved?.localId.startsWith('l-')).toBe(true)
    expect(moved?.serverId).toBeNull()
    expect(await store.list()).toHaveLength(2)
  })

  // The earlier editor's recovery rule, ported with its cases.
  it('keeps the rule for when a backup holds unsaved words', () => {
    const b = parseLegacyBackup(JSON.parse(backup()))!
    expect(hasMeaningfulBackupContent(b)).toBe(true)
    expect(backupHoldsUnsavedWords(b, null)).toBe(true)
    const same = {
      title: 'Kettle',
      content: b.content,
      writerNotes: 'check the ending',
      tags: ['home'],
      updatedAt: 400,
    }
    // Same fields, backup written after the account saved: offered.
    expect(backupHoldsUnsavedWords(b, same)).toBe(true)
    // Same fields, account saved after: nothing unsaved.
    expect(backupHoldsUnsavedWords(b, { ...same, updatedAt: 900 })).toBe(false)
    // Any field differs: unsaved words.
    expect(
      backupHoldsUnsavedWords(b, { ...same, updatedAt: 900, tags: [] })
    ).toBe(true)
    expect(
      backupHoldsUnsavedWords(b, {
        ...same,
        updatedAt: 900,
        content: doc('Other'),
      })
    ).toBe(true)
    // Title spacing and tag order do not count.
    expect(
      backupHoldsUnsavedWords(
        { ...b, title: ' Kettle ' },
        { ...same, updatedAt: 900 }
      )
    ).toBe(false)
  })

  it('treats a placeholder title with an empty body as nothing to keep', () => {
    const empty = parseLegacyBackup({
      title: 'Untitled',
      content: doc(''),
      savedAt: 1,
    })!
    expect(hasMeaningfulBackupContent(empty)).toBe(false)
    expect(hasMeaningfulBackupContent({ ...empty, writerNotes: 'x' })).toBe(
      true
    )
    expect(
      hasMeaningfulBackupContent({ ...empty, content: doc('', 'a') })
    ).toBe(true)
  })
})

describe('removal', () => {
  const open = new Set<string>()

  it('removes a record only when the account has its revision, it is closed, and it is the writer’s', async () => {
    const synced = record({ rev: 4, syncedRev: 4 })
    expect(removable(synced, 'u1', open)).toBe(true)
    expect(removable({ ...synced, syncedRev: 3 }, 'u1', open)).toBe(false)
    expect(removable(synced, 'u1', new Set([synced.localId]))).toBe(false)
    expect(removable(synced, 'u2', open)).toBe(false)
    expect(removable(synced, null, open)).toBe(false)
    // Unknown which drafts are open: nothing is removed.
    expect(removable(synced, 'u1', null)).toBe(false)
    // Holds something only this device has.
    expect(removable({ ...synced, original: doc('x') }, 'u1', open)).toBe(false)
    expect(removable({ ...synced, shareLine: { text: 'x' } }, 'u1', open)).toBe(
      false
    )
    expect(
      removable({ ...synced, kept: { writerNotes: 'x' } }, 'u1', open)
    ).toBe(false)
  })

  it('prunes only removable records', async () => {
    const { store } = await freshStore()
    const keep = record({ rev: 2, syncedRev: 1 })
    const go = record({ rev: 2, syncedRev: 2 })
    await store.write(keep, null)
    await store.write(go, null)
    expect(await pruneRecords(store, 'u1', open)).toBe(1)
    expect(await store.get(keep.localId)).not.toBeNull()
    expect(await store.get(go.localId)).toBeNull()
  })

  it('on sign-out keeps every record with words the account lacks', async () => {
    const { store, storage } = await freshStore()
    const unsynced = record({ rev: 3, syncedRev: 2 })
    const synced = record({ rev: 3, syncedRev: 3 })
    const otherUser = record({ ownerId: 'u2', rev: 1, syncedRev: 1 })
    const signedOut = record({ ownerId: null, rev: 1, syncedRev: null })
    for (const r of [unsynced, synced, otherUser, signedOut])
      await store.write(r, null)
    writeEmergency(synced, storage)
    expect(await clearSyncedRecords(store, storage)).toBe(2)
    const left = (await store.list()).map((r) => r.localId).sort()
    expect(left).toEqual([unsynced.localId, signedOut.localId].sort())
    expect(storage!.getItem(EMERGENCY_KEY)).toBeNull()
  })

  it('on sign-out keeps a synced record that holds something only this device has', async () => {
    const { store, storage } = await freshStore()
    const plain = record({ rev: 2, syncedRev: 2 })
    const original = record({ rev: 2, syncedRev: 2, original: doc('whole') })
    const shareLine = record({
      rev: 2,
      syncedRev: 2,
      shareLine: { text: 'The kettle knows before I do.' },
    })
    const backupFields = record({
      rev: 2,
      syncedRev: 2,
      kept: { writerNotes: 'from the earlier editor' },
    })
    for (const r of [plain, original, shareLine, backupFields])
      await store.write(r, null)
    expect(await clearSyncedRecords(store, storage)).toBe(1)
    const left = (await store.list()).map((r) => r.localId).sort()
    expect(left).toEqual(
      [original.localId, shareLine.localId, backupFields.localId].sort()
    )
  })
})
