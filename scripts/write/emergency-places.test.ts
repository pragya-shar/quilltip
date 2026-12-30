/**
 * Two drafts with unsaved words at once, while the device store does not
 * answer: each has a place in the emergency slot (the first one, or one of
 * its own), and the last words of an editor that closes are there before
 * the page can go away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MAX_OWN_PLACES,
  clearEmergency,
  emergencyCopies,
  emergencyWrite,
  openDeviceStore,
  readEmergency,
} from '../../lib/drafts/deviceStore'
import { documentWords } from '../../lib/drafts/documentText'
import {
  clearSyncedRecords,
  deviceRecords,
  removeDeleted,
  unsyncedRecordsOf,
  visibleRecords,
} from '../../lib/drafts/maintenance'
import {
  EMERGENCY_KEY,
  OWN_EMERGENCY_KEY,
  holdsVersion,
  newLocalId,
  revEntry,
  type DraftRecord,
} from '../../lib/drafts/record'
import { DEVICE_SLOW_MS, DraftSession } from '../../lib/drafts/session'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

const record = (over: Partial<DraftRecord> = {}): DraftRecord => ({
  localId: newLocalId(),
  serverId: null,
  ownerId: null,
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
const places = (storage: Storage) =>
  Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter(
    (key) => key.startsWith(EMERGENCY_KEY)
  )
const ownPlace = (r: DraftRecord) => `${OWN_EMERGENCY_KEY}${r.localId}`
const titles = (records: DraftRecord[]) => records.map((r) => r.title).sort()

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** A browser whose first place holds another draft's unsaved words. */
async function world(first: Partial<DraftRecord> = {}) {
  const storage = new MemoryStorage()
  const { store, idb } = await freshStore(storage)
  const other = record({ title: 'First', ...first })
  expect(emergencyWrite(other, storage)).toBe('written')
  return {
    storage,
    store,
    other,
    /** The next page of this browser opens the store. */
    next: () => openDeviceStore({ indexedDB: idb, storage }),
  }
}

describe('a draft whose words find the first place taken', () => {
  it('is kept in a place of its own; the next page stores both and empties every place', async () => {
    const w = await world()
    const mine = record({ title: 'Second' })
    expect(emergencyWrite(mine, w.storage)).toBe('written')
    expect(places(w.storage)).toEqual([EMERGENCY_KEY, ownPlace(mine)])
    const store = await w.next()
    expect(titles(await store.list())).toEqual(['First', 'Second'])
    expect(places(w.storage)).toEqual([])
  })

  it('stays in that place when the first one is free again', async () => {
    const w = await world()
    const mine = record({ title: 'Second' })
    emergencyWrite(mine, w.storage)
    clearEmergency(w.other.localId, w.storage)
    const longer = { ...mine, rev: 2, lineage: [revEntry(mine)] }
    expect(emergencyWrite(longer, w.storage)).toBe('written')
    expect(places(w.storage)).toEqual([ownPlace(mine)])
    expect(readEmergency(w.storage, mine.localId)?.rev).toBe(2)
  })

  it('takes the first place from a draft the account holds', async () => {
    const w = await world({ ownerId: 'u1', serverId: 'a1', syncedRev: 1 })
    const mine = record({ title: 'Second' })
    expect(emergencyWrite(mine, w.storage)).toBe('written')
    expect(places(w.storage)).toEqual([EMERGENCY_KEY])
    expect(titles(emergencyCopies(w.storage))).toEqual(['Second'])
  })

  it('is refused once every place is in use, and no place is given up for it', async () => {
    const w = await world()
    for (let i = 0; i < MAX_OWN_PLACES; i++)
      expect(emergencyWrite(record({ title: `${i}` }), w.storage)).toBe(
        'written'
      )
    const before = emergencyCopies(w.storage)
    expect(before).toHaveLength(MAX_OWN_PLACES + 1)
    expect(emergencyWrite(record(), w.storage)).toBe('refused')
    expect(emergencyCopies(w.storage)).toEqual(before)
    // A draft that has a place goes on using it.
    const held = before[3]!
    expect(
      emergencyWrite({ ...held, rev: 2, lineage: [revEntry(held)] }, w.storage)
    ).toBe('written')
  })

  it('says Not saved, and asks before the page goes, while no place can take its words', async () => {
    const w = await world()
    for (let i = 0; i < MAX_OWN_PLACES; i++)
      emergencyWrite(record({ title: `${i}` }), w.storage)
    w.store.write = () => new Promise(() => {})
    const session = await DraftSession.open(
      { store: w.store, storage: w.storage, userId: null, account: null },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'One too many', doc: doc('Not in any place.') })
    await vi.advanceTimersByTimeAsync(DEVICE_SLOW_MS)
    expect(session.status).toEqual({ kind: 'not-saved' })
    expect(session.needsLeaveGuard).toBe(true)
    expect(session.pageHidden()).toBe(false)
    // Another draft is stored or deleted: its place takes them.
    clearEmergency(w.other.localId, w.storage)
    expect(session.pageHidden()).toBe(true)
    expect(session.status).toEqual({ kind: 'device' })
  })

  it('is refused by a full storage, which keeps what it holds', async () => {
    const w = await world()
    w.storage.refuse = true
    expect(emergencyWrite(record(), w.storage)).toBe('refused')
    expect(titles(emergencyCopies(w.storage))).toEqual(['First'])
  })
})

describe('one draft in both places', () => {
  const older = record({ title: 'Older', rev: 3 })
  const newer = {
    ...older,
    title: 'Newer',
    rev: 4,
    lineage: [revEntry(older)],
  }

  it.each([
    ['the first', newer, older],
    ['its own', older, newer],
  ])(
    'the later words are in %s: they win, and the earlier ones go',
    async (_, first, own) => {
      const storage = new MemoryStorage()
      storage.setItem(EMERGENCY_KEY, JSON.stringify(first))
      storage.setItem(ownPlace(older), JSON.stringify(own))
      expect(readEmergency(storage, older.localId)?.title).toBe('Newer')
      const { store } = await freshStore(storage)
      expect(titles(await store.list())).toEqual(['Newer'])
      expect(places(storage)).toEqual([])
    }
  )

  it.each([
    ['the first', newer, older],
    ['its own', older, newer],
  ])(
    'the later words are in %s: the editor opens with them',
    async (_, first, own) => {
      const storage = new MemoryStorage()
      const { store } = await freshStore(storage)
      storage.setItem(EMERGENCY_KEY, JSON.stringify(first))
      storage.setItem(ownPlace(older), JSON.stringify(own))
      const session = await DraftSession.open(
        { store, storage, userId: null, account: null },
        { kind: 'local', localId: older.localId }
      )
      expect(session.record.title).toBe('Newer')
    }
  )

  it('the next write leaves one place', async () => {
    const storage = new MemoryStorage()
    storage.setItem(EMERGENCY_KEY, JSON.stringify(older))
    storage.setItem(ownPlace(older), JSON.stringify(newer))
    const next = {
      ...newer,
      rev: 5,
      lineage: [revEntry(older), revEntry(newer)],
    }
    expect(emergencyWrite(next, storage)).toBe('written')
    expect(emergencyCopies(storage).map((r) => r.rev)).toEqual([5])
  })

  it('two versions that do not hold each other are both kept', async () => {
    const storage = new MemoryStorage()
    storage.setItem(EMERGENCY_KEY, JSON.stringify(older))
    storage.setItem(
      ownPlace(older),
      JSON.stringify({ ...newer, lineage: undefined })
    )
    const { store } = await freshStore(storage)
    expect(titles(await store.list())).toEqual(['Newer (this device)', 'Older'])
    expect(places(storage)).toEqual([])
  })
})

describe('two tabs of one draft, beside another draft’s words in the first place', () => {
  async function tabs() {
    const w = await world()
    const session = await DraftSession.open(
      { store: w.store, storage: w.storage, userId: null, account: null },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Two tabs', doc: doc('base') })
    await vi.advanceTimersByTimeAsync(0)
    await settle()
    const stored = (await w.store.get(session.localId))!
    const theirs = {
      ...stored,
      rev: stored.rev + 1,
      doc: doc('Typed in the other tab.'),
      lineage: [revEntry(stored)],
    }
    return { ...w, session, stored, theirs }
  }

  it('the second tab’s words do not replace the first one’s there, and it says why', async () => {
    const w = await tabs()
    expect(emergencyWrite(w.theirs, w.storage)).toBe('written')
    w.store.write = () => new Promise(() => {})
    w.session.change({ doc: doc('Typed here.') })
    await vi.advanceTimersByTimeAsync(DEVICE_SLOW_MS)
    expect(w.session.status).toEqual({
      kind: 'not-saved',
      oneSlot: true,
      sameDraft: true,
    })
    expect(readEmergency(w.storage, w.session.localId)?.doc).toEqual(
      w.theirs.doc
    )
  })

  it('a tab that closes on words the other tab does not have keeps them as a copy', async () => {
    const w = await tabs()
    w.session.change({ doc: doc('Typed here.') })
    expect(w.session.pageHidden()).toBe(true)
    expect(places(w.storage)).toHaveLength(2)
    expect(await w.store.write(w.theirs, w.stored.rev)).toMatchObject({
      ok: true,
    })
    const closed = w.session.close()
    await settle()
    await vi.runAllTimersAsync()
    await closed
    expect(
      (await w.store.list()).map((r) => documentWords(r.doc)).sort()
    ).toEqual(['Typed here.', 'Typed in the other tab.'])
  })
})

/** One draft with two versions, each in a place of the slot: `held`, all of
 * it in the account, and `unsaved`, words that are in no store. */
const VERSIONS = [
  ['built on the version the account holds', 3],
  ['another tab’s, of the same revision', 2],
  ['another tab’s, of an earlier revision', 1],
] as const
const PLACES = ['the first place', 'its own place'] as const
const twoVersions = VERSIONS.flatMap(([words, rev]) =>
  PLACES.map((place) => [words, place, rev] as const)
)
function heldAndUnsaved(
  rev: number,
  heldIn: (typeof PLACES)[number],
  storage = new MemoryStorage()
) {
  const held = record({
    title: 'Held',
    ownerId: 'u1',
    serverId: 'a00001',
    rev: 2,
    syncedRev: 2,
  })
  const unsaved = {
    ...held,
    title: 'Unsaved',
    doc: doc('Words that are in no store.'),
    rev,
    syncedRev: rev === 3 ? 2 : null,
    lineage: rev === 3 ? [revEntry(held)] : [],
  }
  const [first, own] =
    heldIn === 'the first place' ? [held, unsaved] : [unsaved, held]
  storage.setItem(EMERGENCY_KEY, JSON.stringify(first))
  storage.setItem(ownPlace(own), JSON.stringify(own))
  return { storage, held, unsaved }
}

describe('a version the account holds goes, and unsaved words of the same draft stay', () => {
  it.each(twoVersions)(
    'at sign-out: words %s, the held version in %s',
    async (_, heldIn, rev) => {
      const { storage } = heldAndUnsaved(rev, heldIn)
      const { store, idb } = await freshStore(new MemoryStorage())
      await clearSyncedRecords(store, storage)
      expect(titles(emergencyCopies(storage))).toEqual(['Unsaved'])
      // Their writer has them, and the next person does not see them.
      const next = await openDeviceStore({ indexedDB: idb, storage })
      const seenBy = async (userId: string | null) =>
        titles(visibleRecords(await deviceRecords(next, storage), userId))
      expect(await seenBy('u1')).toEqual(['Unsaved'])
      expect(await seenBy('u2')).toEqual([])
      expect(await seenBy(null)).toEqual([])
    }
  )

  it.each(twoVersions)(
    'at sign-out without IndexedDB: words %s, the held version in %s',
    async (_, heldIn, rev) => {
      // Both written after this page opened its store.
      const storage = new MemoryStorage()
      const store = await openDeviceStore({ indexedDB: null, storage })
      heldAndUnsaved(rev, heldIn, storage)
      await clearSyncedRecords(store, storage)
      expect(titles(await store.list())).toEqual(['Unsaved'])
    }
  )

  it.each(twoVersions)(
    'when a store without IndexedDB removes the held version: words %s, the held version in %s',
    async (_, heldIn, rev) => {
      // Both written after this page opened its store.
      const storage = new MemoryStorage()
      const store = await openDeviceStore({ indexedDB: null, storage })
      const { held } = heldAndUnsaved(rev, heldIn, storage)
      expect(
        await store.remove(held.localId, (stored) => holdsVersion(held, stored))
      ).toBe(true)
      expect(titles(emergencyCopies(storage))).toEqual(['Unsaved'])
    }
  )

  it('a store without IndexedDB removes nothing when neither version is meant', async () => {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    const { held } = heldAndUnsaved(1, 'the first place', storage)
    expect(await store.remove(held.localId, () => false)).toBe(false)
    expect(titles(emergencyCopies(storage))).toEqual(['Held', 'Unsaved'])
  })
})

describe('sign-out and the next person', () => {
  it('takes away a draft the account holds, from any place', async () => {
    const w = await world({ ownerId: 'u1' })
    const synced = record({ ownerId: 'u1', serverId: 'a2', syncedRev: 1 })
    w.storage.setItem(ownPlace(synced), JSON.stringify(synced))
    await clearSyncedRecords(w.store, w.storage)
    expect(titles(emergencyCopies(w.storage))).toEqual(['First'])
  })

  it('names unsaved words in any place before the writer goes, keeps them, and shows them to that writer only', async () => {
    const w = await world({ ownerId: 'u1' })
    const mine = record({ title: 'Second', ownerId: 'u1' })
    emergencyWrite(mine, w.storage)
    expect(titles(await unsyncedRecordsOf(w.store, 'u1', w.storage))).toEqual([
      'First',
      'Second',
    ])
    await clearSyncedRecords(w.store, w.storage)
    const seenBy = async (userId: string | null) =>
      titles(visibleRecords(await deviceRecords(w.store, w.storage), userId))
    expect(await seenBy('u1')).toEqual(['First', 'Second'])
    expect(await seenBy('u2')).toEqual([])
    expect(await seenBy(null)).toEqual([])
    // Nor after the next page has moved them in.
    const store = await w.next()
    expect(titles(visibleRecords(await store.list(), 'u2'))).toEqual([])
  })

  it('a copy of an account’s draft that no account made becomes a draft of this device, from any place', async () => {
    const w = await world()
    const stray = record({
      title: 'Stray',
      serverId: 'a00001',
      localId: 's-a00001',
    })
    w.storage.setItem(ownPlace(stray), JSON.stringify(stray))
    const store = await w.next()
    const all = await store.list()
    expect(titles(all)).toEqual(['First', 'Stray'])
    expect(all.every((r) => r.serverId === null)).toBe(true)
    expect(places(w.storage)).toEqual([])
  })

  it('is moved once: words written since in its new place stay', async () => {
    const storage = new MemoryStorage()
    const stray = record({
      title: 'Stray',
      serverId: 'a00001',
      localId: 's-a00001',
    })
    // A page stopped after it wrote the new place, before it cleared the
    // old one.
    storage.setItem(ownPlace(stray), JSON.stringify(stray))
    await openDeviceStore({ indexedDB: null, storage })
    const [moved] = emergencyCopies(storage)
    const since = { ...moved!, title: 'Written since', rev: moved!.rev + 1 }
    storage.setItem(ownPlace(moved!), JSON.stringify(since))
    storage.setItem(ownPlace(stray), JSON.stringify(stray))
    const store = await openDeviceStore({ indexedDB: null, storage })
    expect(titles(await store.list())).toEqual(['Written since'])
    expect(places(storage)).toEqual([ownPlace(moved!)])
  })

  it('such a draft and the account’s own copy of that article are both kept', async () => {
    const storage = new MemoryStorage()
    const stray = record({
      title: 'Stray',
      serverId: 'a00001',
      localId: 's-a00001',
    })
    emergencyWrite(record({ title: 'First' }), storage)
    storage.setItem(ownPlace(stray), JSON.stringify(stray))
    const store = await openDeviceStore({ indexedDB: null, storage })
    const owned = { ...stray, title: 'Owned', ownerId: 'u1' }
    expect(await store.write(owned, null)).toMatchObject({ ok: true })
    expect(titles(await store.list())).toEqual(['First', 'Owned', 'Stray'])
  })

  it('writes no such copy in any place', async () => {
    const w = await world()
    const stray = record({ serverId: 'a00001', localId: 's-a00001' })
    expect(emergencyWrite(stray, w.storage)).toBe('refused')
    expect(places(w.storage)).toEqual([EMERGENCY_KEY])
  })
})

describe('a draft in a place of its own that is deleted or published', () => {
  it.each([
    [
      'its id here',
      (r: DraftRecord) => ({ localId: r.localId, serverId: null }),
    ],
    ['its article', () => ({ localId: null, serverId: 'a00001' })],
  ])(
    'a delete on the desk, by %s, takes every version from every place',
    async (_, by) => {
      const { storage, held } = heldAndUnsaved(1, 'the first place')
      const other = record({ title: 'Other', ownerId: 'u1' })
      storage.setItem(ownPlace(other), JSON.stringify(other))
      const { store, idb } = await freshStore(new MemoryStorage())
      await removeDeleted(store, storage, {
        ...by(held),
        ownerId: held.ownerId,
      })
      expect(titles(emergencyCopies(storage))).toEqual(['Other'])
      const next = await openDeviceStore({ indexedDB: idb, storage })
      expect(titles(await next.list())).toEqual(['Other'])
    }
  )

  it('does not come back after a delete', async () => {
    const w = await world()
    const mine = record({ title: 'Second' })
    emergencyWrite(mine, w.storage)
    clearEmergency(mine.localId, w.storage)
    expect(titles(await (await w.next()).list())).toEqual(['First'])
  })

  it('does not come back after it is published', async () => {
    const w = await world()
    const account = new FakeAccount('u1')
    const session = await DraftSession.open(
      { store: w.store, storage: w.storage, userId: 'u1', account },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Second', doc: doc('Out today.') })
    session.pageHidden()
    expect(readEmergency(w.storage, session.localId)).not.toBeNull()
    // The words reach the account; the store never answered.
    session.record.syncedRev = session.record.rev
    await session.forget()
    expect(titles(await (await w.next()).list())).toEqual(['First'])
  })
})

describe('an editor that closes after its draft is published', () => {
  it('puts nothing in the slot', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    store.write = () => new Promise(() => {})
    const session = await DraftSession.open(
      { store, storage, userId: 'u1', account: new FakeAccount('u1') },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Second', doc: doc('Out today.') })
    session.record.syncedRev = session.record.rev
    await session.forget()
    void session.close()
    expect(places(storage)).toEqual([])
  })
})

describe('an editor that closes while the store does not answer', () => {
  it.each([
    ['nothing', false],
    ['another draft’s words', true],
  ])(
    'puts its last words in the slot before anything else, where the first place holds %s',
    async (_, taken) => {
      const storage = new MemoryStorage()
      const { store, idb } = await freshStore(storage)
      if (taken) emergencyWrite(record({ title: 'First' }), storage)
      store.write = () => new Promise(() => {})
      const session = await DraftSession.open(
        { store, storage, userId: null, account: null },
        { kind: 'local', localId: newLocalId() }
      )
      session.change({ title: 'Second', doc: doc('The last words.') })
      void session.close()
      // No task has run since: a load here takes the page away.
      const held = readEmergency(storage, session.localId)
      expect(documentWords(held!.doc)).toBe('The last words.')
      const next = await openDeviceStore({ indexedDB: idb, storage })
      expect(documentWords((await next.get(session.localId))!.doc)).toBe(
        'The last words.'
      )
      expect(await next.list()).toHaveLength(taken ? 2 : 1)
    }
  )

  it('leaves nothing in the slot once the store has the words', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const session = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Second', doc: doc('The last words.') })
    const closed = session.close()
    await settle()
    await vi.runAllTimersAsync()
    await closed
    expect(places(storage)).toEqual([])
    expect(documentWords((await store.get(session.localId))!.doc)).toBe(
      'The last words.'
    )
  })

  it('writes nothing for an editor with no words of its own', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const session = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'local', localId: newLocalId() }
    )
    void session.close()
    expect(places(storage)).toEqual([])
  })
})

/**
 * One draft open in two tabs, in a browser that gives no database: the slot
 * is the only store and holds a version of each tab. What the account says of
 * the first tab's draft is asked about each version, in either order.
 */
describe('an account’s answer while another tab’s version of the draft is held too', () => {
  const still = { setTimeout: () => 0, clearTimeout: () => {} }
  const pass = async (ms: number) => {
    await settle()
    await vi.advanceTimersByTimeAsync(ms)
    await settle()
  }
  const texts = (records: DraftRecord[]) =>
    records.map((r) => `${r.ownerId}: ${documentWords(r.doc)}`).sort()

  /** The writer adds the draft while the account does not answer; the other
   * tab writes in the same draft, and its page ends. */
  async function twoTabs(silent: 'hang' | 'refuse', other: string | null) {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    const localId = newLocalId()
    const account = new FakeAccount('u1')
    account.mode = silent
    const open = (timers?: typeof still) =>
      DraftSession.open(
        { store, storage, userId: null, account: null, timers },
        { kind: 'local', localId }
      )
    const mine = await open()
    mine.change({ title: 'T', doc: doc('start') })
    await pass(5_000)
    const theirs = await open(still as never)
    mine.setAccount('u1', account)
    void mine.addToAccount({ forAccount: 'u1' })
    await settle()
    if (other) {
      const second = new FakeAccount(other, 1_000)
      second.mode = 'hang'
      theirs.setAccount(other, second)
      void theirs.addToAccount({ forAccount: other })
    }
    theirs.change({ doc: doc('start', 'theirs') })
    expect(theirs.pageHidden()).toBe(true)
    expect(texts(emergencyCopies(storage))).toEqual(
      ['u1: start', `${other}: start theirs`].sort()
    )
    expect(emergencyCopies(storage).map((r) => r.localId)).toEqual([
      localId,
      localId,
    ])
    return { storage, localId, account, mine }
  }
  const saved = (account: FakeAccount) =>
    [...account.rows.values()].map((r) => documentWords(r.content as never))

  it('the draft stays its writer’s, and their next words go to their account', async () => {
    const { storage, localId, account, mine } = await twoTabs('hang', null)
    account.mode = 'ok'
    account.release()
    await pass(5_000)
    expect(mine.record.ownerId).toBe('u1')
    mine.change({ doc: doc('start', 'mine') })
    await pass(60_000)
    expect(mine.localId).toBe(localId)
    expect(mine.status.kind).toBe('saved')
    expect(saved(account)).toEqual(['start mine'])
    // The other tab's words belong to nobody still, and hold none of theirs.
    expect(texts(emergencyCopies(storage))).toEqual([
      'null: start theirs',
      'u1: start mine',
    ])
  })

  it('a version another account has does not make a second draft of this one', async () => {
    const { storage, localId, account, mine } = await twoTabs('refuse', 'u2')
    account.mode = 'ok'
    void mine.addToAccount({ forAccount: 'u1' })
    await pass(5_000)
    expect(mine.localId).toBe(localId)
    expect(mine.notice).toBeNull()
    expect(saved(account)).toEqual(['start'])
    expect(texts(emergencyCopies(storage))).toEqual([
      'u1: start',
      'u2: start theirs',
    ])
  })

  /** The writer adds the draft; while the account does not answer, these
   * versions are held in place of theirs. Then it answers. */
  async function answeredBeside(...held: Partial<DraftRecord>[]) {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    const localId = newLocalId()
    const account = new FakeAccount('u1')
    account.mode = 'hang'
    const mine = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'local', localId }
    )
    mine.change({ title: 'T', doc: doc('start') })
    await pass(5_000)
    mine.setAccount('u1', account)
    void mine.addToAccount({ forAccount: 'u1' })
    await settle()
    for (const key of places(storage)) storage.removeItem(key)
    held.forEach((version, i) =>
      storage.setItem(
        i ? `${OWN_EMERGENCY_KEY}${localId}` : EMERGENCY_KEY,
        JSON.stringify(record({ localId, title: 'T', rev: 9, ...version }))
      )
    )
    expect(emergencyCopies(storage)).toHaveLength(held.length)
    account.mode = 'ok'
    account.release()
    await pass(5_000)
    return {
      saved: saved(account),
      owner: mine.record.ownerId,
      shown: documentWords(mine.record.doc),
      status: mine.status.kind,
      stored: texts(emergencyCopies(storage)),
    }
  }
  const second = { ownerId: 'u2', doc: doc('second') }
  const guest = { ownerId: null, doc: doc('guest') }

  it('words of nobody in place of the writer’s: the draft has no owner, and shows them', async () => {
    expect(await answeredBeside(guest)).toEqual({
      saved: ['start'],
      owner: null,
      shown: 'guest',
      status: 'device',
      stored: ['null: guest'],
    })
  })

  const later = { rev: 10 }
  it.each([
    ['an earlier version', 'guest', [second, { ...guest, ...later }]],
    ['an earlier version', 'guest', [{ ...guest, ...later }, second]],
    // The latest is not theirs to see: the page stays on their own words.
    ['a later version', 'start', [guest, { ...second, ...later }]],
    ['a later version', 'start', [{ ...second, ...later }, guest]],
  ])(
    'no owner either beside %s of a second account; it shows “%s”',
    async (_, shown, held) => {
      expect(await answeredBeside(...held)).toEqual({
        saved: ['start'],
        owner: null,
        shown,
        status: 'device',
        stored: ['null: guest', 'u2: second'],
      })
    }
  )

  it('a second account’s version alone takes nothing from the writer', async () => {
    expect(await answeredBeside(second)).toEqual({
      saved: ['start'],
      owner: 'u1',
      shown: 'start',
      status: 'saved',
      stored: ['u2: second'],
    })
  })

  it('words of nobody that wait for a second account are not the writer’s either', async () => {
    expect(
      await answeredBeside({ ...guest, awaitsOwner: 'k'.repeat(32) })
    ).toMatchObject({
      saved: ['start'],
      owner: null,
      status: 'device',
      stored: ['null: guest'],
    })
  })
})
