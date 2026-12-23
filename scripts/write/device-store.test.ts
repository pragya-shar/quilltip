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
  revEntry,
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
  claimBackups,
  clearSyncedRecords,
  pruneRecords,
  removable,
  visibleRecords,
} from '../../lib/drafts/maintenance'
import { deskDrafts } from '../../lib/drafts/desk'
import { draftsOnDeviceSentence } from '../../lib/drafts/afterSignIn'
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

describe('keeping a copy', () => {
  it('stores a copy under its own id while the id is free', async () => {
    const { store } = await freshStore()
    const copy = record()
    expect(await store.keep(copy)).toEqual(copy)
    expect(await store.get(copy.localId)).toEqual(copy)
  })

  it('returns the copy that holds the same words already, and writes nothing', async () => {
    const { store } = await freshStore()
    const first = record()
    await store.write(first, null)
    const twin = record()
    expect((await store.keep(twin))?.localId).toBe(first.localId)
    expect(await store.list()).toHaveLength(1)
  })

  it('never writes over a record at the copy’s id: other words go under a new id', async () => {
    const { store } = await freshStore()
    const copy = record()
    await store.write({ ...copy, doc: doc('Changed since.'), rev: 2 }, null)
    const kept = await store.keep(copy)
    expect(kept?.localId).not.toBe(copy.localId)
    const words = (await store.list()).map((r) => JSON.stringify(r.doc))
    expect(words.sort()).toEqual(
      [doc('Changed since.'), copy.doc].map((d) => JSON.stringify(d)).sort()
    )
  })

  it('another account’s copy of the same words is not taken for this one', async () => {
    const { store } = await freshStore()
    await store.write(record({ ownerId: 'u2' }), null)
    const kept = await store.keep(record())
    expect(kept?.ownerId).toBe('u1')
    expect(await store.list()).toHaveLength(2)
  })

  it('without IndexedDB, a copy is kept beside another draft, once', async () => {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    const other = record({ doc: doc('Another draft.') })
    await store.write(other, null)
    const copy = record()
    expect(await store.keep(copy)).toEqual(copy)
    expect(await store.keep({ ...copy, localId: newLocalId() })).toEqual(copy)
    expect(await store.list()).toEqual([other, copy])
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

  it('holds two drafts with unsaved words, each listed, opened, changed and removed on its own', async () => {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    const first = record({ title: 'First' })
    const second = record({ title: 'Second', serverId: 'a00002' })
    expect((await store.write(first, null)).ok).toBe(true)
    expect((await store.write(second, null)).ok).toBe(true)
    expect(await store.list()).toEqual([first, second])
    expect(await store.get(second.localId)).toEqual(second)
    expect(await store.findByServerId('a00002')).toEqual(second)
    const next = { ...second, rev: 2, title: 'Second, longer' }
    next.lineage = [revEntry(second)]
    expect((await store.write(next, 1)).ok).toBe(true)
    await store.update(second.localId, (r) => ({ ...r, syncedRev: 2 }))
    expect(await store.get(second.localId)).toMatchObject({
      title: 'Second, longer',
      syncedRev: 2,
    })
    expect(await store.remove(second.localId)).toBe(true)
    expect(await store.list()).toEqual([first])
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
  it('moves into IndexedDB when it is newer and built on the stored version, then clears', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const first = await openDeviceStore({ indexedDB: idb, storage })
    const r = record({ rev: 3 })
    await first.write(r, null)
    // The page closed before IndexedDB finished revision 4, which it built
    // on the stored revision 3.
    expect(
      writeEmergency(
        { ...r, rev: 4, title: 'Newer', lineage: [revEntry(r)] },
        storage
      )
    ).toBe(true)
    const reopened = await openDeviceStore({ indexedDB: idb, storage })
    expect((await reopened.get(r.localId))?.title).toBe('Newer')
    expect(await reopened.list()).toHaveLength(1)
    expect(storage.getItem(EMERGENCY_KEY)).toBeNull()
  })

  it('a newer revision not built on the stored version is kept beside it, never over it', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const first = await openDeviceStore({ indexedDB: idb, storage })
    const r = record({ rev: 3, title: 'Stored' })
    await first.write(r, null)
    // Another tab's revision 4 of the same draft, built on revision 2.
    writeEmergency({ ...r, rev: 4, title: 'Other tab' }, storage)
    const reopened = await openDeviceStore({ indexedDB: idb, storage })
    const titles = (await reopened.list()).map((x) => x.title).sort()
    expect(titles).toEqual(['Other tab (this device)', 'Stored'])
    expect(storage.getItem(EMERGENCY_KEY)).toBeNull()
  })

  it('is dropped when IndexedDB holds those words, or a later version it names', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const first = await openDeviceStore({ indexedDB: idb, storage })
    const older = record({ rev: 4, title: 'Older' })
    await first.write(older, null)
    const r = { ...older, rev: 5, title: 'Stored' }
    await first.write(r, 4)
    writeEmergency(older, storage)
    const reopened = await openDeviceStore({ indexedDB: idb, storage })
    expect((await reopened.list()).map((x) => x.title)).toEqual(['Stored'])
    expect(storage.getItem(EMERGENCY_KEY)).toBeNull()
  })

  it('an older revision with other words the store does not name is kept beside it', async () => {
    const storage = new MemoryStorage()
    const idb = new IDBFactory()
    const first = await openDeviceStore({ indexedDB: idb, storage })
    const r = record({ rev: 5, title: 'Stored' })
    await first.write(r, null)
    writeEmergency({ ...r, rev: 4, title: 'Older' }, storage)
    const reopened = await openDeviceStore({ indexedDB: idb, storage })
    const titles = (await reopened.list()).map((x) => x.title).sort()
    expect(titles).toEqual(['Older (this device)', 'Stored'])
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

  it('with an article id: moves in waiting for its writer, and nobody sees it, signed in or out', async () => {
    const { store, storage } = await freshStore()
    storage!.setItem(LEGACY_BACKUP_KEY, backup({ articleId: 'a00042' }))
    const moved = await migrateLegacyBackup(store, storage)
    expect(moved).toMatchObject({
      serverId: 'a00042',
      ownerId: null,
      awaitsOwner: 'a00042',
      title: 'Kettle',
      baseFingerprint: LEGACY_BASE,
      kept: { writerNotes: 'check the ending', tags: ['home'] },
      syncedRev: null,
    })
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).toBeNull()
    const records = await store.list()
    for (const userId of ['uB', 'uA', null]) {
      expect(deskDrafts([], records, userId)).toEqual([])
      expect(deskDrafts(undefined, records, userId)).toEqual([])
      expect(visibleRecords(records, userId)).toEqual([])
    }
    // Sign-out keeps it, still hidden; nobody is told of it after sign-in.
    await clearSyncedRecords(store, storage)
    expect(await store.list()).toHaveLength(1)
    expect(draftsOnDeviceSentence(await store.list())).toBeNull()
  })

  it('shows to the writer whose account lists its article, and never to another', async () => {
    const { store, storage } = await freshStore()
    storage!.setItem(LEGACY_BACKUP_KEY, backup({ articleId: 'a00042' }))
    await migrateLegacyBackup(store, storage)
    // Writer B's account lists other drafts: nothing is claimed.
    expect(await claimBackups(store, 'uB', new Set(['a00007']))).toBe(0)
    expect(deskDrafts([], await store.list(), 'uB')).toEqual([])
    // Writer A's account lists the article: it is A's now.
    expect(await claimBackups(store, 'uA', new Set(['a00042']))).toBe(1)
    const [record] = await store.list()
    expect(record).toMatchObject({ ownerId: 'uA', serverId: 'a00042' })
    expect(record?.awaitsOwner).toBeUndefined()
    const listed = {
      _id: 'a00042',
      title: 'Kettle',
      firstLine: 'The kettle',
      words: 2,
      updatedAt: 100,
    }
    expect(
      deskDrafts([listed], await store.list(), 'uA').map((d) => d.firstLine)
    ).toEqual(['The kettle knows before I do.'])
    expect(deskDrafts([], await store.list(), 'uB')).toEqual([])
    expect(deskDrafts([], await store.list(), null)).toEqual([])
  })

  it('words written signed out are offered to whoever signs in next, labelled, never as one of their own', () => {
    const signedOut = record({ ownerId: null, rev: 2, syncedRev: null })
    const mine = record({ ownerId: 'u1', rev: 2, syncedRev: 2, savedAt: 1 })
    const rows = deskDrafts([], [signedOut, mine], 'u1')
    expect(rows.find((d) => d.localId === signedOut.localId)).toMatchObject({
      ownerless: true,
      offered: true,
    })
    expect(rows.find((d) => d.localId === mine.localId)?.offered).toBe(false)
    // Signed out, every draft here is this browser's: nothing is offered.
    expect(deskDrafts([], [signedOut], null)[0]?.offered).toBe(false)
  })

  it('with no article id: not moved and not removed; the old key keeps it, and nobody sees it', async () => {
    const { store, storage } = await freshStore()
    const raw = backup()
    storage!.setItem(LEGACY_BACKUP_KEY, raw)
    expect(await migrateLegacyBackup(store, storage)).toBeNull()
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).toBe(raw)
    expect(await store.list()).toEqual([])
    // Asked again (every page load): the same.
    expect(await migrateLegacyBackup(store, storage)).toBeNull()
    expect(storage!.getItem(LEGACY_BACKUP_KEY)).toBe(raw)
  })

  it('keeps the old key when the device store refuses the write', async () => {
    const { store, storage } = await freshStore()
    storage!.setItem(LEGACY_BACKUP_KEY, backup({ articleId: 'a00042' }))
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
    expect(moved?.awaitsOwner).toBe('a00042')
    expect(await store.list()).toHaveLength(2)
    expect(visibleRecords(await store.list(), 'u1')).toHaveLength(1)
    // Claimed by the article's writer: their own draft beside the other.
    expect(await claimBackups(store, 'u1', new Set(['a00042']))).toBe(1)
    expect((await store.get(moved!.localId))?.ownerId).toBe('u1')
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
