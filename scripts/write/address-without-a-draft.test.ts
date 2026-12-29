/**
 * An address whose article this writer cannot edit: deleted, another
 * account's, or published. The editor has no words for it, so it leaves
 * nothing on this device. A record of it would be counted at a sign-out, and
 * the next visit would open an empty editor in place of the answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDeviceStore } from '../../lib/drafts/deviceStore'
import { unsyncedRecordsOf } from '../../lib/drafts/maintenance'
import {
  DRAFTS_DB,
  DRAFTS_STORE,
  EMERGENCY_KEY,
  EMPTY_DOC,
  OWN_EMERGENCY_KEY,
  localIdForServer,
  type DraftRecord,
} from '../../lib/drafts/record'
import { DraftSession } from '../../lib/drafts/session'
import {
  FakeAccount,
  MemoryStorage,
  doc,
  freshStore,
  putStored,
} from './helpers'

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((run) => setImmediate(run))
}
const tick = async (ms: number) => {
  await settle()
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

const article = 'a00009'

/** A browser; `slotOnly`: one where IndexedDB cannot be used. */
async function browser(slotOnly = false) {
  const storage = new MemoryStorage()
  const { idb, store } = await freshStore(storage)
  return {
    storage,
    idb,
    store: slotOnly
      ? await openDeviceStore({ indexedDB: null, storage })
      : store,
    account: new FakeAccount('u1'),
  }
}
type World = Awaited<ReturnType<typeof browser>>
/** Everything stored, read past the store: it shows no empty record. */
const stored = async ({ idb, storage }: World): Promise<DraftRecord[]> => {
  const inDatabase = await new Promise<DraftRecord[]>((resolve, reject) => {
    const open = idb.open(DRAFTS_DB)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const all = open.result
        .transaction(DRAFTS_STORE)
        .objectStore(DRAFTS_STORE)
        .getAll()
      all.onsuccess = () => resolve(all.result as DraftRecord[])
      all.onerror = () => reject(all.error)
    }
  })
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)!)
  return [
    ...inDatabase,
    ...keys
      .filter((key) => key.startsWith(EMERGENCY_KEY))
      .map((key) => JSON.parse(storage.getItem(key)!) as DraftRecord),
  ]
}
const visit = (world: World) =>
  DraftSession.open(
    {
      store: world.store,
      storage: world.storage,
      userId: 'u1',
      account: world.account,
    },
    { kind: 'account', serverId: article }
  )
/** The page goes away: hidden first, then closed. */
const leave = async (session: DraftSession) => {
  session.pageHidden()
  await tick(10)
  await session.close()
  await tick(10)
}
const nothingLeft = async (world: World) => {
  expect(await stored(world)).toEqual([])
  expect(await unsyncedRecordsOf(world.store, 'u1', world.storage)).toEqual([])
}

const published = {
  id: article,
  authorId: 'u1',
  title: 'Out today',
  content: doc('published words'),
  updatedAt: 5,
  published: true,
  kept: {},
}
const ANSWERS = {
  'not this writer’s, or deleted': { row: null, says: 'gone' },
  published: { row: published, says: 'locked' },
}

describe.each(Object.entries(ANSWERS))('%s', (_, { row, says }) => {
  it('nothing stays on this device, and the next visit says the same', async () => {
    const world = await browser()
    for (let round = 0; round < 2; round++) {
      const session = await visit(world)
      expect(session.status.kind).toBe('loading')
      await session.applyAccountRow(row)
      await tick(10)
      expect(session.status.kind).toBe(says)
      await leave(session)
      await nothingLeft(world)
    }
  })

  it('left before the account answers: nothing stays', async () => {
    const world = await browser()
    await leave(await visit(world))
    await nothingLeft(world)
  })

  it('past a record that an earlier version left: the same, and it goes', async () => {
    const world = await browser()
    await putStored(world.idb, emptyRecord('u1'))
    expect(await unsyncedRecordsOf(world.store, 'u1', world.storage)).toEqual(
      []
    )
    const session = await visit(world)
    expect(session.status.kind).toBe('loading')
    await session.applyAccountRow(row)
    await tick(10)
    expect(session.status.kind).toBe(says)
    session.change({ title: 'Typed', doc: doc('typed') })
    await tick(5_000)
    await leave(session)
    await openDeviceStore({ indexedDB: world.idb, storage: world.storage })
    await nothingLeft(world)
  })
})

function emptyRecord(ownerId: string | null): DraftRecord {
  return {
    localId: localIdForServer(article),
    serverId: article,
    ownerId,
    title: '',
    doc: EMPTY_DOC,
    rev: 0,
    baseUpdatedAt: null,
    baseFingerprint: null,
    shareLine: null,
    savedAt: 1,
    syncedRev: null,
  }
}

const OWNERS = [
  ['this writer’s', 'u1'],
  ['another account’s', 'u2'],
  ['no account’s', null],
] as const

describe.each(OWNERS)('%s record of an earlier version', (_, ownerId) => {
  it('goes from each place as the store opens, and nothing else does', async () => {
    const world = await browser()
    const mine = {
      ...emptyRecord('u1'),
      localId: 'l-00000000-0000-4000-8000-000000000001',
      serverId: null,
      title: 'Mine',
      rev: 1,
    }
    await putStored(world.idb, emptyRecord(ownerId), mine)
    for (const key of [EMERGENCY_KEY, `${OWN_EMERGENCY_KEY}s-${article}`])
      world.storage.setItem(key, JSON.stringify(emptyRecord(ownerId)))
    expect(await stored(world)).toHaveLength(4)
    await openDeviceStore({ indexedDB: world.idb, storage: world.storage })
    expect(await stored(world)).toEqual([mine])
  })

  it.each([
    ['a title', { title: 'Mine' }],
    ['words', { doc: doc('my words') }],
    ['an original that did not open', { original: doc('my words') }],
  ])('with %s in it, it is no empty record, and stays', async (_, held) => {
    const world = await browser()
    const record = { ...emptyRecord(ownerId), ...held }
    await putStored(world.idb, record)
    world.storage.setItem(EMERGENCY_KEY, JSON.stringify(record))
    await openDeviceStore({ indexedDB: world.idb, storage: world.storage })
    const left = await stored(world)
    expect(left.length).toBeGreaterThan(0)
    for (const { title, doc, original } of left)
      expect({ title, doc, original }).toEqual({
        title: record.title,
        doc: record.doc,
        original: record.original,
      })
  })

  const row = {
    ...published,
    published: false,
    title: 'Mine',
    content: doc('my words'),
  }
  /** An open page of an earlier version stores one now. */
  const put = (world: World, slotOnly: boolean) =>
    slotOnly
      ? world.storage.setItem(
          EMERGENCY_KEY,
          JSON.stringify(emptyRecord(ownerId))
        )
      : putStored(world.idb, emptyRecord(ownerId))
  const CASES = [
    ['before this page opens', false, 0],
    ['before the account answers', false, 1],
    ['after the draft came', false, 2],
    ['before this page opens, without IndexedDB', true, 0],
    ['before the account answers, without IndexedDB', true, 1],
    ['after the draft came, without IndexedDB', true, 2],
  ] as const
  it.each(CASES)(
    'stored %s: the draft opens, is saved, and stays one',
    async (_, slotOnly, at) => {
      const world = await browser(slotOnly)
      const { account } = world
      account.rows.set(article, row)
      if (at === 0) await put(world, slotOnly)
      const session = await visit(world)
      if (at === 1) await put(world, slotOnly)
      await session.applyAccountRow(row)
      if (at === 2) await put(world, slotOnly)
      await tick(2_500)
      expect(session.status.kind).toBe('saved')
      expect(session.record.title).toBe('Mine')
      session.change({ doc: doc('my words, and more') })
      await tick(5_000)
      expect(session.status.kind).toBe('saved')
      expect(session.notice).toBeNull()
      expect(account.creates).toBe(0)
      expect([...account.rows.values()]).toMatchObject([
        { id: article, title: 'Mine', content: doc('my words, and more') },
      ])
      expect(await world.store.list()).toMatchObject([
        { ownerId: 'u1', title: 'Mine', doc: doc('my words, and more') },
      ])
      await leave(session)
      expect(await stored(world)).toHaveLength(1)
    }
  )

  it('stored after words of the same article under another name: those words open', async () => {
    const world = await browser()
    world.account.rows.set(article, row)
    const words = {
      ...emptyRecord('u1'),
      localId: 'l-00000000-0000-4000-8000-000000000001',
      title: 'Mine',
      doc: doc('my words, not sent yet'),
      rev: 2,
      syncedRev: 1,
    }
    await putStored(world.idb, words, { ...emptyRecord(ownerId), savedAt: 9 })
    const session = await visit(world)
    expect(session.record).toMatchObject({
      localId: words.localId,
      doc: words.doc,
    })
  })
})
