/**
 * One draft with a version in two places: a page of an earlier version (it
 * knows the slot's first place only) or a tab that wrote at the same moment
 * leaves other words beside the newest ones. Which one is meant is the same
 * everywhere: the draft is its latest version; what the account said, a
 * write and a removal are about the version they name; and no version is
 * lost.
 */
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  basedIn,
  createdIn,
  savedIn,
  sentIn,
} from '../../lib/drafts/accountSaid'
import { deskDrafts } from '../../lib/drafts/desk'
import {
  MAX_OWN_PLACES,
  emergencyCopies,
  emergencyWrite,
  openDeviceStore,
  readEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { documentWords } from '../../lib/drafts/documentText'
import {
  clearSyncedRecords,
  deviceRecords,
  pruneRecords,
  unsyncedRecordsOf,
} from '../../lib/drafts/maintenance'
import {
  EMERGENCY_KEY,
  OWN_EMERGENCY_KEY,
  fingerprint,
  hasUnsyncedWords,
  newLocalId,
  revEntry,
  type DraftRecord,
} from '../../lib/drafts/record'
import { DraftSession, type OpenTarget } from '../../lib/drafts/session'
import { FakeAccount, MemoryStorage, doc, putStored } from './helpers'

const EARLIER = 'The kettle knows.'
const NEWER = 'The kettle knows before I do.'
const OTHER = 'Typed in the other tab.'

const wordsIn = (record: DraftRecord | null) =>
  record && documentWords(record.doc)
const allWords = (records: DraftRecord[]) =>
  records.map((r) => documentWords(r.doc)).sort()
const slotWords = (storage: Storage) => allWords(emergencyCopies(storage))
const print = (record: DraftRecord) => fingerprint(record.title, record.doc)
/** `earlier` with other words, built on it. */
const builtOn = (
  earlier: DraftRecord,
  words: string,
  over: Partial<DraftRecord> = {}
): DraftRecord => ({
  ...earlier,
  doc: doc(words),
  rev: earlier.rev + 1,
  savedAt: earlier.savedAt + 1,
  lineage: [...(earlier.lineage ?? []), revEntry(earlier)],
  ...over,
})

const ORDERS = ['the first place', 'a place of its own'] as const
/** Puts `newer` in the place `order` names and `older` in the other. */
function put(
  storage: Storage,
  newer: DraftRecord,
  older: DraftRecord,
  order: (typeof ORDERS)[number] = 'a place of its own'
) {
  const [first, own] =
    order === 'the first place' ? [newer, older] : [older, newer]
  storage.setItem(EMERGENCY_KEY, JSON.stringify(first))
  storage.setItem(`${OWN_EMERGENCY_KEY}${own.localId}`, JSON.stringify(own))
}

async function settled() {
  for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** The writer's account with one draft, and a browser that shows it. */
async function world(idb: IDBFactory | null = null) {
  const account = new FakeAccount('u1')
  const { id, updatedAt } = await account.save({
    id: null,
    clientId: null,
    title: 'Kettle',
    content: doc(EARLIER),
    baseUpdatedAt: null,
  } as Parameters<FakeAccount['save']>[0])
  const storage = new MemoryStorage()
  const earlier: DraftRecord = {
    localId: newLocalId(),
    serverId: id,
    ownerId: 'u1',
    title: 'Kettle',
    doc: doc(EARLIER),
    rev: 1,
    baseUpdatedAt: updatedAt,
    baseFingerprint: fingerprint('Kettle', doc(EARLIER)),
    shareLine: null,
    savedAt: 1,
    syncedRev: 1,
  }
  const newer = builtOn(earlier, NEWER)
  const page = () => openDeviceStore({ indexedDB: idb, storage })
  const open = (store: DeviceStore, target: OpenTarget) =>
    DraftSession.open(
      { store, storage, userId: 'u1', account, deviceDelayMs: 500 },
      target
    )
  return { account, id, storage, earlier, newer, page, open }
}

describe('the draft is its latest version', () => {
  it.each(ORDERS)(
    'opened by its article, with the latest words in %s: they are shown, not said to be saved, and stay at sign-out',
    async (order) => {
      const w = await world()
      const store = await w.page()
      // The other tab writes after this page opened its store.
      put(w.storage, w.newer, w.earlier, order)
      w.account.mode = 'offline'
      const session = await w.open(store, { kind: 'account', serverId: w.id })
      expect(wordsIn(session.record)).toBe(NEWER)
      await session.applyAccountRow(w.account.row(w.id))
      await settled()
      expect(hasUnsyncedWords(session.record)).toBe(true)
      void session.close()
      await settled()
      expect(
        (await unsyncedRecordsOf(store, 'u1', w.storage)).map(wordsIn)
      ).toEqual([NEWER])
      await clearSyncedRecords(store, w.storage)
      expect(slotWords(w.storage)).toEqual([NEWER])
      expect(wordsIn(await store.findByServerId(w.id))).toBe(NEWER)
    }
  )

  it.each(ORDERS)(
    'by its id, by its article and in the list, once, with the latest words in %s',
    async (order) => {
      const w = await world()
      const store = await w.page()
      put(w.storage, w.newer, w.earlier, order)
      expect(wordsIn(await store.get(w.newer.localId))).toBe(NEWER)
      expect(wordsIn(await store.findByServerId(w.id))).toBe(NEWER)
      expect(wordsIn(readEmergency(w.storage, w.newer.localId))).toBe(NEWER)
      expect((await store.list()).map(wordsIn)).toEqual([NEWER])
      const desk = deskDrafts(undefined, await store.list(), 'u1')
      expect(desk.map((d) => d.firstLine)).toEqual([NEWER])
    }
  )

  it('words built on an older account copy come after those that heard from the account last', async () => {
    const w = await world()
    const store = await w.page()
    const heard = { ...w.newer, baseUpdatedAt: w.newer.baseUpdatedAt! + 10 }
    const old = { ...w.earlier, doc: doc(OTHER), rev: 9, syncedRev: null }
    put(w.storage, heard, old, 'the first place')
    expect(wordsIn(await store.get(heard.localId))).toBe(NEWER)
  })

  it('of two alike, the one in a place of its own', async () => {
    const w = await world()
    const store = await w.page()
    put(w.storage, w.newer, builtOn(w.earlier, OTHER))
    expect(wordsIn(await store.get(w.newer.localId))).toBe(NEWER)
  })
})

describe('what the account said is written on the version it is true of', () => {
  /** This editor's words are on their way when another tab stores others. */
  async function answeredLate(kind: 'indexeddb' | 'emergency', rev: number) {
    const idb = kind === 'indexeddb' ? new IDBFactory() : null
    const w = await world(idb)
    const store = await w.page()
    expect(store.kind).toBe(kind)
    expect((await store.write(w.earlier, null)).ok).toBe(true)
    const session = await w.open(store, {
      kind: 'local',
      localId: w.earlier.localId,
    })
    await session.applyAccountRow(w.account.row(w.id))
    w.account.mode = 'offline'
    session.change({ doc: doc(NEWER) })
    await vi.advanceTimersByTimeAsync(10_000)
    await settled()
    const theirs = { ...w.earlier, doc: doc(OTHER), rev, lineage: undefined }
    if (idb) await putStored(idb, theirs)
    else w.storage.setItem(EMERGENCY_KEY, JSON.stringify(theirs))
    return { w, store, session, theirs, idb }
  }

  it.each([
    ['indexeddb', 'the same revision', 2],
    ['indexeddb', 'a later one', 5],
    ['emergency', 'the same revision', 2],
    ['emergency', 'a later one', 5],
  ] as const)(
    'in %s, another tab’s words at %s are not said to be saved, and get no newer base',
    async (kind, _, rev) => {
      const { w, store, session, theirs } = await answeredLate(kind, rev)
      w.account.mode = 'ok'
      await w.account.release()
      await settled()
      expect(w.account.row(w.id)?.content).toEqual(doc(NEWER))
      await session.applyAccountRow(w.account.row(w.id))
      await settled()
      const held = [
        ...(await store.list()),
        ...emergencyCopies(w.storage),
      ].filter((r) => wordsIn(r) === OTHER)
      expect(held.length).toBeGreaterThan(0)
      for (const r of held) {
        expect(hasUnsyncedWords(r)).toBe(true)
        expect(r.baseUpdatedAt).toBe(theirs.baseUpdatedAt)
      }
      // So they stay at sign-out, and are named before it.
      void session.close()
      await settled()
      expect(
        (await unsyncedRecordsOf(store, 'u1', w.storage)).map(wordsIn)
      ).toContain(OTHER)
      await clearSyncedRecords(store, w.storage)
      expect(allWords(await deviceRecords(store, w.storage))).toEqual([OTHER])
    }
  )

  const mine = (): DraftRecord => ({
    localId: newLocalId(),
    serverId: null,
    ownerId: 'u1',
    title: 'Kettle',
    doc: doc(EARLIER),
    rev: 1,
    baseUpdatedAt: null,
    baseFingerprint: null,
    shareLine: null,
    savedAt: 1,
    syncedRev: null,
  })
  const versionOf = (r: DraftRecord) => ({ rev: r.rev, words: print(r) })
  const row = { id: 'a00001', updatedAt: 1_010 }

  it('a save: the version sent, and one built on it', () => {
    const sent = mine()
    expect(savedIn(sent, sent, versionOf(sent), row)).toMatchObject({
      serverId: 'a00001',
      syncedRev: 1,
      baseUpdatedAt: 1_010,
      baseFingerprint: print(sent),
    })
    const later = builtOn(sent, NEWER)
    const out = savedIn(later, later, versionOf(sent), row)!
    expect(out).toMatchObject({ syncedRev: 1, baseUpdatedAt: 1_010 })
    expect(hasUnsyncedWords(out)).toBe(true)
  })

  it('a save: earlier words of this editor lack nothing, and get no base', () => {
    const stored = mine()
    const sent = builtOn(stored, NEWER)
    expect(savedIn(stored, sent, versionOf(sent), row)).toMatchObject({
      syncedRev: 1,
      baseUpdatedAt: null,
      baseFingerprint: null,
    })
  })

  it('a save: another tab’s words get the article only, and another writer’s nothing', () => {
    const sent = mine()
    const theirs = { ...sent, doc: doc(OTHER) }
    expect(savedIn(theirs, sent, versionOf(sent), row)).toEqual({
      ...theirs,
      serverId: 'a00001',
    })
    const guest = { ...theirs, ownerId: null }
    expect(savedIn(guest, sent, versionOf(sent), row)).toBeNull()
  })

  it('nothing one account says is written on another account’s record, whatever its words', () => {
    const sent = mine()
    const theirs = { ...sent, ownerId: 'u2', serverId: 'b00001' }
    const version = versionOf(sent)
    expect(savedIn(theirs, sent, version, row)).toBeNull()
    expect(savedIn(theirs, sent, version, row, 'u1')).toBeNull()
    expect(createdIn(theirs, sent, version, 'a00001', ['x'])).toBeNull()
    expect(createdIn(theirs, sent, version, 'a00001', ['x'], 'u1')).toBeNull()
    expect(sentIn(theirs, sent, version, ['x'])).toBeNull()
    expect(basedIn(theirs, sent, version.words, 1_010, true)).toBeNull()
  })

  it('nor on a draft no account has, unless that answer gives it to the account', () => {
    const sent = mine()
    const nobodys = { ...sent, ownerId: null }
    const version = versionOf(sent)
    expect(savedIn(nobodys, sent, version, row)).toBeNull()
    expect(createdIn(nobodys, sent, version, 'a00001', ['x'])).toBeNull()
    expect(basedIn(nobodys, sent, version.words, 1_010, true)).toBeNull()
    expect(savedIn(nobodys, sent, version, row, 'u1')).toMatchObject({
      ownerId: 'u1',
      serverId: 'a00001',
      syncedRev: 1,
    })
  })

  it('a save heard late never takes the base back in time', () => {
    const sent = { ...mine(), baseUpdatedAt: 2_000, baseFingerprint: 'later' }
    expect(savedIn(sent, sent, versionOf(sent), row)).toMatchObject({
      baseUpdatedAt: 2_000,
      baseFingerprint: 'later',
    })
  })

  it('the texts sent, a create made before and the account’s copy: only on this editor’s own', () => {
    const sent = mine()
    const theirs = { ...sent, doc: doc(OTHER) }
    const version = versionOf(sent)
    expect(sentIn(sent, sent, version, ['x'])?.sentFingerprints).toEqual(['x'])
    expect(sentIn(theirs, sent, version, ['x'])).toBeNull()
    expect(createdIn(sent, sent, version, 'a00001', ['x'])).toMatchObject({
      serverId: 'a00001',
      sentFingerprints: ['x'],
    })
    expect(createdIn(theirs, sent, version, 'a00001', ['x'])).toEqual({
      ...theirs,
      serverId: 'a00001',
    })
    expect(basedIn(sent, sent, 'words', 1_010, false)).toMatchObject({
      baseUpdatedAt: 1_010,
      baseFingerprint: 'words',
    })
    expect(basedIn(theirs, sent, 'words', 1_010, false)).toBeNull()
  })
})

describe('a write and a removal are about the version they name', () => {
  it('a tab goes on in its place beside another tab’s version', async () => {
    const w = await world()
    const store = await w.page()
    put(w.storage, w.newer, { ...builtOn(w.earlier, OTHER), rev: 7 })
    const longer = builtOn(w.newer, `${NEWER} Always.`)
    expect(await store.write(longer, w.newer.rev)).toMatchObject({ ok: true })
    expect(slotWords(w.storage)).toEqual([`${NEWER} Always.`, OTHER].sort())
  })

  it.each(['indexeddb', 'emergency'] as const)(
    'in %s, a tab that has not seen another tab’s words of the same revision does not write over them',
    async (kind) => {
      const w = await world(kind === 'indexeddb' ? new IDBFactory() : null)
      const store = await w.page()
      const theirs = builtOn(w.earlier, OTHER)
      expect((await store.write(theirs, null)).ok).toBe(true)
      const longer = builtOn(w.newer, `${NEWER} Always.`)
      expect(await store.write(longer, w.newer.rev)).toMatchObject({
        ok: false,
        reason: 'conflict',
      })
      expect(allWords(await store.list())).toEqual([OTHER])
    }
  )

  it('a tab that keeps its words as a copy leaves another tab’s of the same revision', async () => {
    const w = await world()
    const store = await w.page()
    const session = await w.open(store, { kind: 'account', serverId: w.id })
    await session.applyAccountRow(w.account.row(w.id))
    w.account.mode = 'offline'
    session.change({ doc: doc(NEWER) })
    await vi.advanceTimersByTimeAsync(600)
    await settled()
    const stored = (await store.get(session.localId))!
    expect(wordsIn(stored)).toBe(NEWER)
    // Each in a place, with one revision.
    put(w.storage, stored, { ...stored, doc: doc(OTHER), lineage: undefined })
    w.account.editElsewhere(w.id, 'Kettle', doc('Changed on a phone.'))
    await session.applyAccountRow(w.account.row(w.id))
    await settled()
    expect(session.localId).not.toBe(stored.localId)
    expect(slotWords(w.storage)).toEqual([NEWER, OTHER].sort())
  })

  it('a full slot write leaves another tab’s version in its place', async () => {
    const w = await world()
    const theirs = { ...builtOn(w.earlier, OTHER), rev: 2 }
    put(w.storage, w.newer, theirs)
    const longer = builtOn(w.newer, `${NEWER} Always.`)
    expect(emergencyWrite(longer, w.storage)).toBe('written')
    expect(slotWords(w.storage)).toEqual([`${NEWER} Always.`, OTHER].sort())
    // One that was built on neither has no place.
    const third = { ...builtOn(w.earlier, 'A third tab.'), rev: 9 }
    expect(emergencyWrite(third, w.storage)).toBe('taken')
  })

  it('the first place is not taken from a draft that has something only this device has', async () => {
    const w = await world()
    w.storage.setItem(
      EMERGENCY_KEY,
      JSON.stringify({ ...w.earlier, kept: { excerpt: 'A short one.' } })
    )
    const other = { ...w.newer, localId: newLocalId(), serverId: null }
    expect(emergencyWrite(other, w.storage)).toBe('written')
    expect(slotWords(w.storage)).toEqual([EARLIER, NEWER].sort())
  })
})

describe('sign-out and housekeeping', () => {
  it.each(ORDERS)(
    'an older version in the slot goes with the draft it is part of (the draft in %s)',
    async (order) => {
      const w = await world()
      const store = await w.page()
      const saved = { ...w.newer, syncedRev: w.newer.rev }
      // Its page never heard that the account has these words.
      const older = { ...w.earlier, syncedRev: null }
      put(w.storage, saved, older, order)
      expect(await unsyncedRecordsOf(store, 'u1', w.storage)).toEqual([])
      await clearSyncedRecords(store, w.storage)
      expect(slotWords(w.storage)).toEqual([])
    }
  )

  it('with IndexedDB too: it does not come back as a copy', async () => {
    const w = await world(new IDBFactory())
    const store = await w.page()
    await store.write({ ...w.newer, syncedRev: w.newer.rev }, null)
    w.storage.setItem(
      EMERGENCY_KEY,
      JSON.stringify({ ...w.earlier, syncedRev: null })
    )
    await clearSyncedRecords(store, w.storage)
    expect(await (await w.page()).list()).toEqual([])
  })

  it.each(ORDERS)(
    'another tab’s unsaved words are named and stay, with the saved ones in %s',
    async (order) => {
      const w = await world()
      const store = await w.page()
      const saved = { ...w.newer, syncedRev: w.newer.rev }
      const theirs = { ...w.earlier, doc: doc(OTHER), syncedRev: null }
      put(w.storage, saved, theirs, order)
      expect(
        (await unsyncedRecordsOf(store, 'u1', w.storage)).map((r) => r.localId)
      ).toEqual([saved.localId])
      expect(await pruneRecords(store, 'u1', new Set())).toBe(1)
      expect(slotWords(w.storage)).toEqual([OTHER])
      await clearSyncedRecords(store, w.storage)
      expect(slotWords(w.storage)).toEqual([OTHER])
    }
  )
})

describe('the next page without IndexedDB', () => {
  it.each(ORDERS)(
    'keeps another tab’s version as a copy: the desk shows both, each once (the latest in %s)',
    async (order) => {
      const w = await world()
      const latest = { ...w.newer, rev: 4 }
      put(w.storage, latest, builtOn(w.earlier, OTHER), order)
      const store = await w.page()
      const list = await store.list()
      expect(allWords(list)).toEqual([NEWER, OTHER].sort())
      expect(wordsIn(await store.get(latest.localId))).toBe(NEWER)
      const copy = list.find((r) => wordsIn(r) === OTHER)!
      expect(copy).toMatchObject({
        serverId: null,
        ownerId: 'u1',
        syncedRev: null,
      })
      expect(copy.localId).not.toBe(latest.localId)
      expect(deskDrafts(undefined, list, 'u1')).toHaveLength(2)
      // Once: a third page changes nothing.
      expect(allWords(await (await w.page()).list())).toEqual(
        [NEWER, OTHER].sort()
      )
    }
  )

  it.each([
    [
      'one the latest was built on',
      (w: Awaited<ReturnType<typeof world>>) => w.earlier,
    ],
    [
      'the same words',
      (w: Awaited<ReturnType<typeof world>>) => ({
        ...w.newer,
        rev: 1,
        lineage: undefined,
      }),
    ],
    [
      'words the account has',
      (w: Awaited<ReturnType<typeof world>>) => ({
        ...w.earlier,
        doc: doc(OTHER),
      }),
    ],
  ])('keeps no copy of %s', async (_, older) => {
    const w = await world()
    put(w.storage, w.newer, older(w))
    const store = await w.page()
    expect(allWords(await store.list())).toEqual([NEWER])
    expect(slotWords(w.storage)).toEqual([NEWER])
  })

  it('puts it on top of a copy of its earlier words, where one is kept', async () => {
    const w = await world()
    const first = { ...w.earlier, doc: doc(OTHER), syncedRev: null }
    put(w.storage, { ...w.newer, rev: 4 }, first)
    await w.page()
    // The other tab types on, and its words come under the draft's id again.
    const more = builtOn(first, `${OTHER} And more.`)
    expect(w.storage.getItem(EMERGENCY_KEY)).toBeNull()
    w.storage.setItem(EMERGENCY_KEY, JSON.stringify(more))
    const store = await w.page()
    expect(allWords(await store.list())).toEqual(
      [NEWER, `${OTHER} And more.`].sort()
    )
  })

  it('leaves both where they are when the storage is full, or a writer is not known', async () => {
    const w = await world()
    const theirs = builtOn(w.earlier, OTHER)
    const latest = { ...w.newer, rev: 4 }
    put(w.storage, latest, theirs)
    w.storage.refuse = true
    expect(allWords(await (await w.page()).list())).toEqual([NEWER])
    expect(slotWords(w.storage)).toEqual([NEWER, OTHER].sort())
    w.storage.refuse = false
    const waits = { ownerId: null, awaitsOwner: w.id }
    put(w.storage, { ...latest, ...waits }, { ...theirs, ...waits })
    await w.page()
    expect(slotWords(w.storage)).toEqual([NEWER, OTHER].sort())
  })

  it('leaves both when every place is in use', async () => {
    const w = await world()
    const latest = { ...w.newer, rev: 4 }
    put(w.storage, latest, builtOn(w.earlier, OTHER))
    for (let i = 1; i < MAX_OWN_PLACES; i++) {
      const other = { ...w.newer, localId: newLocalId(), serverId: null }
      expect(emergencyWrite({ ...other, title: `${i}` }, w.storage)).toBe(
        'written'
      )
    }
    await w.page()
    expect(slotWords(w.storage)).toContain(OTHER)
    expect(slotWords(w.storage)).toContain(NEWER)
  })
})

describe('a copy kept', () => {
  it('takes a new id when its own is in use, and goes on top of a copy its words were built on', async () => {
    const w = await world()
    const store = await w.page()
    const title = 'Kettle (this device)'
    const kept = { ...w.earlier, serverId: null, syncedRev: null, title }
    expect((await store.keep(kept))?.localId).toBe(kept.localId)
    const other = await store.keep({ ...kept, doc: doc(OTHER) })
    expect(other?.localId).not.toBe(kept.localId)
    const onto = await store.keep(
      { ...kept, localId: newLocalId(), doc: doc(NEWER) },
      undefined,
      { onto: (r) => wordsIn(r) === EARLIER }
    )
    expect(onto).toMatchObject({ localId: kept.localId, rev: 2 })
    expect(slotWords(w.storage)).toEqual([NEWER, OTHER].sort())
  })

  it('with IndexedDB, the slot’s later words go on top of the copy of their earlier ones', async () => {
    const w = await world(new IDBFactory())
    const store = await w.page()
    await store.write({ ...w.newer, rev: 4 }, null)
    const first = { ...w.earlier, doc: doc(OTHER), syncedRev: null }
    w.storage.setItem(EMERGENCY_KEY, JSON.stringify(first))
    await w.page()
    expect(allWords(await store.list())).toEqual([NEWER, OTHER].sort())
    const more = builtOn(first, `${OTHER} And more.`)
    w.storage.setItem(EMERGENCY_KEY, JSON.stringify(more))
    await w.page()
    expect(allWords(await store.list())).toEqual(
      [NEWER, `${OTHER} And more.`].sort()
    )
  })
})
