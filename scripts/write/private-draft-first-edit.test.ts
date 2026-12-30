/**
 * A signed-in writer changes a draft that has no account. The words are
 * theirs from the first change on, in a private draft of their own. The draft
 * they started on stays on this browser to the letter, for everyone who uses
 * it, and no account is told of either before a press.
 */
import type { IDBFactory } from 'fake-indexeddb'
import type { JSONContent } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearEmergency,
  emergencyCopies,
  emergencyWrite,
  openDeviceStore,
  recoverEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { deskDrafts, deskPlace } from '../../lib/drafts/desk'
import { documentWords } from '../../lib/drafts/documentText'
import {
  deviceRecords,
  removeDeleted,
  unsyncedRecordsOf,
} from '../../lib/drafts/maintenance'
import {
  draftIdOf,
  isPrivateId,
  newLocalId,
  privateIdOf,
  type DraftRecord,
} from '../../lib/drafts/record'
import { DraftSession } from '../../lib/drafts/session'
import { LOST_SHARE_LINE } from '../../lib/drafts/shareLine'
import {
  FakeAccount,
  MemoryStorage,
  doc,
  freshStore,
  putStored,
} from './helpers'

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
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
  vi.restoreAllMocks()
})

type Browser = {
  store: DeviceStore
  storage: MemoryStorage
  idb: IDBFactory | null
  /** The draft written signed out. */
  localId: string
}
const people = {
  uA: () => new FakeAccount('uA'),
  uB: () => new FakeAccount('uB', 501),
}
type Person = keyof typeof people

const failed = { ok: false, reason: 'failed', error: new Error() } as const

const open = (
  { store, storage, localId }: Browser,
  who: Person | null,
  account = who ? people[who]() : null
) =>
  DraftSession.open(
    { store, storage, userId: who, account },
    { kind: 'local', localId }
  )

const linesOf = (of: JSONContent | undefined) =>
  (of?.content ?? []).map((part) => documentWords(part))
const typed = (page: DraftSession, word: string) =>
  page.change({ doc: doc(...linesOf(page.editorDoc), word) })
const says = (record: { doc: JSONContent }, word: string) =>
  documentWords(record.doc).includes(word)

const GUEST = 'written signed out'

/** A browser with one draft that a page wrote signed out and closed. */
async function guests({ idb = true, words = GUEST } = {}): Promise<
  Browser & { before: DraftRecord }
> {
  const storage = new MemoryStorage()
  const made = idb
    ? await freshStore(storage)
    : { store: await openDeviceStore({ indexedDB: null, storage }), idb: null }
  const at = { ...made, storage, localId: newLocalId() }
  const page = await open(at, null)
  page.change({ title: 'Letters', doc: doc(words) })
  await tick(1_000)
  await page.close()
  return { ...at, before: (await at.store.get(at.localId))! }
}

const nextPage = async <T extends Browser>(browser: T): Promise<T> => ({
  ...browser,
  store: await openDeviceStore({
    indexedDB: browser.idb,
    storage: browser.storage,
  }),
})

/** A store that answers a write only once `answer` is called. */
function holding(store: DeviceStore) {
  let answer!: () => void
  const asked = new Promise<void>((resolve) => (answer = resolve))
  const held: DeviceStore = {
    ...store,
    write: async (...of) => {
      const result = await store.write(...of)
      await asked
      return result
    },
  }
  return { held, answer }
}

const ownDrafts = async ({ store, storage }: Browser) =>
  (await deviceRecords(store, storage)).filter((r) => isPrivateId(r.localId))

/** What must be true after every change of hers: the draft written signed out
 * is as it was, nobody else reads a word of hers, no account was told, and
 * her words are here for her. */
async function herWordsApart(
  at: Browser & { before: DraftRecord },
  ada: FakeAccount,
  word: string
) {
  expect(await at.store.get(at.localId)).toEqual(at.before)
  expect(ada.calls).toEqual([])
  const records = await deviceRecords(at.store, at.storage)
  const hers = records.filter((r) => says(r, word) || r.title.includes(word))
  expect(hers.map((r) => [isPrivateId(r.localId), r.ownerId])).toEqual([
    [true, 'uA'],
  ])
  for (const who of ['uB', null] as const) {
    const rows = deskDrafts([], records, who)
    expect(rows.map((r) => r.localId)).toEqual([at.localId])
    const page = await open({ ...at, localId: hers[0]!.localId }, who)
    expect(page.foreign).toBe(true)
    await page.close()
    const theirs = await open(at, who)
    expect(says({ doc: theirs.editorDoc }, word)).toBe(false)
    await theirs.close()
  }
  const rows = deskDrafts([], records, 'uA')
  expect(rows.map(deskPlace).sort()).toEqual([
    'Not in your account yet',
    'Written signed out',
  ])
  const waiting = await unsyncedRecordsOf(at.store, 'uA', at.storage)
  expect(waiting.map((r) => r.localId)).toEqual([hers[0]!.localId])
  expect(
    emergencyCopies(at.storage).filter(
      (r) => says(r, word) && !isPrivateId(r.localId)
    )
  ).toEqual([])
}

describe('her first change', () => {
  const picture: JSONContent = {
    type: 'doc',
    content: [
      ...doc(GUEST).content!,
      { type: 'image', attrs: { src: 'https://example.test/a.png', alt: '' } },
    ],
  }
  it.each<[string, (page: DraftSession) => void]>([
    ['in the title', (page) => page.change({ title: 'Letters home' })],
    ['in the text', (page) => typed(page, 'private')],
    ['a picture', (page) => page.change({ doc: picture })],
    ['a word taken out', (page) => page.change({ doc: doc('written out') })],
    ['all of it taken out', (page) => page.change({ title: '', doc: doc() })],
    [
      'the sentence for the card',
      (page) =>
        page.setShareLine({ text: GUEST, startOffset: 0, occurrences: 1 }),
    ],
  ])(
    '%s: a private draft, and the other stays as it was',
    async (_, change) => {
      const at = await guests()
      const ada = people.uA()
      const page = await open(at, 'uA', ada)
      const surface = page.surface
      change(page)
      expect(isPrivateId(page.localId)).toBe(true)
      expect(page.surface).toBe(surface)
      expect(page.status).toEqual({ kind: 'device', own: true })
      const { title, doc: words, shareLine } = structuredClone(page.record)
      await tick(60_000)
      await page.close()

      expect(await at.store.get(at.localId)).toEqual(at.before)
      expect(ada.calls).toEqual([])
      const own = await ownDrafts(at)
      expect(own).toHaveLength(1)
      expect(own[0]).toMatchObject({ ownerId: 'uA', title, shareLine })
      expect(own[0]!.doc).toEqual(words)
      expect(own[0]!.localId).not.toBe(privateIdOf(at.localId))
      expect(emergencyCopies(at.storage)).toEqual([])
    }
  )

  it('nobody else on this browser reads a word of it, and she reads it again', async () => {
    const at = await guests()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    await tick(1_000)
    typed(page, 'later')
    await tick(60_000)
    await page.close()
    await herWordsApart(at, ada, 'private')
    await herWordsApart(await nextPage(at), ada, 'later')
  })

  it('without IndexedDB', async () => {
    const at = await guests({ idb: false })
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    await tick(60_000)
    await page.close()
    await herWordsApart(at, ada, 'private')
    await herWordsApart(await nextPage(at), ada, 'private')
  })

  it('a draft that the editor could not show whole: the whole one stays, for everyone', async () => {
    const at = await guests()
    const whole: JSONContent = {
      type: 'doc',
      content: [
        ...doc(GUEST).content!,
        { type: 'unknownBlock', content: [{ type: 'text', text: 'lost' }] },
      ],
    }
    const before = { ...at.before, doc: whole }
    await putStored(at.idb!, before)
    const page = await open(at, 'uA')
    expect(page.held).toBe(true)
    await page.keepEditing()
    typed(page, 'private')
    await tick(60_000)
    await page.close()
    expect(await at.store.get(at.localId)).toEqual(before)
    const [own] = await ownDrafts(at)
    expect(says(own!, 'private')).toBe(true)
    expect(own!.original).toEqual(whole)
  })

  it('what is kept beside the words is kept in hers too', async () => {
    const at = await guests()
    const beside = {
      original: doc(GUEST, 'as it first was'),
      kept: { writerNotes: 'ask about the boat' },
      shareLine: { text: 'signed out', startOffset: 8, occurrences: 1 },
    }
    await putStored(at.idb!, { ...at.before, ...beside })
    const before = (await at.store.get(at.localId))!
    expect(before).toMatchObject(beside)
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    await tick(1_000)
    await page.close()
    const [own] = await ownDrafts(at)
    expect(own).toMatchObject(beside)
    await herWordsApart({ ...at, before }, ada, 'private')
  })

  it('nothing was written there yet: the draft she starts is private, and the empty one is not stored', async () => {
    const storage = new MemoryStorage()
    const made = await freshStore(storage)
    const at = { ...made, storage, localId: newLocalId() }
    const page = await open(at, null)
    const ada = people.uA()
    page.setAccount('uA', ada)
    typed(page, 'private')
    await tick(60_000)
    await page.close()
    expect(ada.calls).toEqual([])
    const records = await deviceRecords(at.store, storage)
    expect(records.map((r) => [isPrivateId(r.localId), r.ownerId])).toEqual([
      [true, 'uA'],
    ])
  })

  it('signed out, the draft is written as before', async () => {
    const at = await guests()
    const page = await open(at, null)
    typed(page, 'more')
    await tick(1_000)
    expect(page.localId).toBe(at.localId)
    expect(says((await at.store.get(at.localId))!, 'more')).toBe(true)
    expect(await ownDrafts(at)).toEqual([])
    await page.close()
  })
})

describe('only reading it', () => {
  it('changes nothing on this device: not the caret, not a save, not leaving, not a sentence that went', async () => {
    const at = await guests()
    const kept = () => {
      const { storage } = at
      return Array.from({ length: storage.length }, (_, i) => [
        storage.key(i),
        storage.getItem(storage.key(i)!),
      ])
    }
    const places = kept()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    page.setCaret({ rev: page.record.rev, pos: 4, block: 0, size: 20 })
    await tick(5_000)
    page.setShareLine(LOST_SHARE_LINE)
    await page.saveNow()
    page.pageHidden()
    await tick(5_000)
    await page.close()
    expect(page.localId).toBe(at.localId)
    expect(await at.store.list()).toEqual([at.before])
    expect(kept()).toEqual(places)
    expect(ada.calls).toEqual([])
  })
})

describe('an article of her account, opened before she signed in', () => {
  it('is never turned into a private draft', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const page = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'account', serverId: 'a00001' }
    )
    page.accountUnknown()
    page.setAccount('uA', people.uA())
    page.setShareLine({ text: 'signed out' })
    expect(isPrivateId(page.localId)).toBe(false)
    expect(page.serverId).toBe('a00001')
    await page.close()
  })
})

describe('where the caret is', () => {
  const caret = (pos: number) => ({ rev: 1, pos, block: 0, size: 20 })
  async function withCaret() {
    const at = await guests()
    await putStored(at.idb!, { ...at.before, caret: caret(3) })
    return at
  }
  const stored = async (at: Browser) =>
    (await at.store.get(at.localId))!.caret!.pos

  it('hers is not kept in the draft she only reads, also once she has signed out on the page', async () => {
    const at = await withCaret()
    const page = await open(at, 'uA')
    page.setCaret({ ...caret(9), rev: page.record.rev })
    page.setAccount(null, null)
    await tick(5_000)
    await page.close()
    expect(await stored(at)).toBe(3)
  })

  it('leaving that draft writes no older place over a newer one', async () => {
    const at = await withCaret()
    const page = await open(at, 'uA')
    const other = await open(at, null)
    other.setCaret({ ...caret(7), rev: other.record.rev })
    await tick(5_000)
    await other.close()
    page.pageHidden()
    await tick(5_000)
    await page.close()
    expect(await stored(at)).toBe(7)
  })
})

describe('the page ends right after her first letter', () => {
  it('the store has not answered: the words are in a place of her own, and on the next page', async () => {
    const at = await guests()
    const ada = people.uA()
    const { held } = holding({
      ...at.store,
      write: async () => failed,
    })
    const page = await open({ ...at, store: held }, 'uA', ada)
    typed(page, 'private')
    expect(page.needsLeaveGuard).toBe(true)
    expect(page.pageHidden()).toBe(true)
    await herWordsApart(await nextPage(at), ada, 'private')
    expect(emergencyCopies(at.storage)).toEqual([])
  })

  it('every place of its own is in use and the store refuses: the page says that the words are not saved', async () => {
    const at = await guests()
    const others = Array.from({ length: 8 }, () => ({
      ...at.before,
      localId: privateIdOf(newLocalId()),
      ownerId: 'uB',
    }))
    for (const other of others)
      expect(emergencyWrite(other, at.storage)).toBe('written')
    const refusing = { ...at.store, write: async () => failed }
    const page = await open({ ...at, store: refusing }, 'uA')
    typed(page, 'private')
    await tick(60_000)
    expect(page.status.kind).toBe('not-saved')
    expect(page.pageHidden()).toBe(false)
    expect(await at.store.get(at.localId)).toEqual(at.before)
    expect(emergencyCopies(at.storage)).toHaveLength(8)
    expect(emergencyCopies(at.storage).some((r) => says(r, 'private'))).toBe(
      false
    )
  })
})

describe('she signs in on the page where she wrote signed out', () => {
  /** The page typed `also signed out` a moment before the sign-in. */
  async function signsIn(
    store: (of: DeviceStore) => DeviceStore = (of) => of,
    { idb = true } = {}
  ) {
    const at = await guests({ idb })
    const page = await open({ ...at, store: store(at.store) }, null)
    typed(page, 'also signed out')
    const ada = people.uA()
    page.setAccount('uA', ada)
    return { at, page, ada }
  }
  async function apart(at: Browser, ada: FakeAccount) {
    const records = await deviceRecords(at.store, at.storage)
    const found = records.map((r) => [
      isPrivateId(r.localId),
      r.ownerId,
      linesOf(r.doc),
    ])
    expect(found).toHaveLength(2)
    expect(found).toContainEqual([false, null, [GUEST, 'also signed out']])
    expect(found).toContainEqual([
      true,
      'uA',
      [GUEST, 'also signed out', 'private'],
    ])
    expect(ada.calls).toEqual([])
    const other = records.find((r) => r.ownerId === null)!
    expect(other.localId).toBe(at.localId)
    expect(emergencyCopies(at.storage)).toHaveLength(at.idb ? 0 : 2)
  }

  it('her words go apart, and what was typed before the sign-in stays there', async () => {
    const { at, page, ada } = await signsIn()
    typed(page, 'private')
    await tick(60_000)
    await page.close()
    await apart(at, ada)
  })

  it('without IndexedDB', async () => {
    const { at, page, ada } = await signsIn((of) => of, { idb: false })
    typed(page, 'private')
    await tick(60_000)
    await page.close()
    await apart(at, ada)
  })

  it('the write of those words is still under way', async () => {
    const at = await guests()
    const { held, answer } = holding(at.store)
    const page = await open({ ...at, store: held }, null)
    typed(page, 'also signed out')
    await tick(0)
    const ada = people.uA()
    page.setAccount('uA', ada)
    typed(page, 'private')
    await tick(0)
    answer()
    await tick(60_000)
    expect(page.record.ownerId).toBe('uA')
    expect(page.record.serverId).toBeNull()
    await page.close()
    await apart(at, ada)
  })

  it('the store never answers: both are in the emergency places, and the next page has both', async () => {
    const { at, page, ada } = await signsIn((of) => holding(of).held)
    // The first write is stored and its answer never comes.
    typed(page, 'private')
    await tick(5_000)
    expect(page.status.kind).not.toBe('not-saved')
    await apart(await nextPage(at), ada)
  })

  it('the emergency place refuses: the store still gets both', async () => {
    const { at, page, ada } = await signsIn()
    at.storage.refuse = true
    typed(page, 'private')
    await tick(60_000)
    at.storage.refuse = false
    await page.close()
    await apart(at, ada)
  })

  it.each([
    ['', true],
    [' (without IndexedDB)', false],
  ])(
    'another tab changed that draft: its version, the words before the sign-in and hers are three drafts%s',
    async (_, idb) => {
      const at = await guests({ idb })
      const page = await open(at, null)
      const other = await open(at, null)
      typed(other, 'theirs')
      await tick(1_000)
      typed(page, 'also signed out')
      const ada = people.uA()
      page.setAccount('uA', ada)
      typed(page, 'private')
      await tick(60_000)
      await page.close()
      await other.close()
      const found = (await deviceRecords(at.store, at.storage)).map((r) => [
        isPrivateId(r.localId),
        r.ownerId,
        linesOf(r.doc),
      ])
      expect(found).toHaveLength(3)
      expect(found).toContainEqual([false, null, [GUEST, 'theirs']])
      expect(found).toContainEqual([false, null, [GUEST, 'also signed out']])
      expect(found).toContainEqual([
        true,
        'uA',
        [GUEST, 'also signed out', 'private'],
      ])
      expect(ada.calls).toEqual([])
    }
  )

  describe('while the words before the sign-in are nowhere but in the page', () => {
    /** Another tab's version of that draft has its emergency place, and the
     * page's store answers only once `answer` is called. */
    async function inThePageOnly() {
      const at = await guests()
      const other: DraftRecord = {
        ...at.before,
        doc: doc(GUEST, 'theirs'),
        rev: 2,
      }
      expect(emergencyWrite(other, at.storage)).toBe('written')
      let answer!: () => void
      const asked = new Promise<void>((resolve) => (answer = resolve))
      let waits = false
      const held: DeviceStore = {
        ...at.store,
        write: async (...of) => {
          if (waits) await asked
          return at.store.write(...of)
        },
        get: async (...of) => {
          if (waits) await asked
          return at.store.get(...of)
        },
      }
      const page = await open({ ...at, store: held }, null)
      waits = true
      typed(page, 'also signed out')
      const ada = people.uA()
      page.setAccount('uA', ada)
      typed(page, 'private')
      // Hers are in a place of their own by now.
      await tick(5_000)
      expect(
        emergencyCopies(at.storage).filter((r) => says(r, 'private'))
      ).toHaveLength(1)
      return { at, page, ada, answer }
    }
    const signedOutWords = async (at: Browser) =>
      (await deviceRecords(at.store, at.storage)).filter(
        (r) => r.ownerId === null && says(r, 'also signed out')
      )

    it('it is not left without asking, until this device has them', async () => {
      const { at, page, ada, answer } = await inThePageOnly()
      expect(await signedOutWords(at)).toEqual([])
      expect(page.needsLeaveGuard).toBe(true)
      expect(page.pageHidden()).toBe(false)
      answer()
      await tick(5_000)
      expect(await signedOutWords(at)).toHaveLength(1)
      expect(page.needsLeaveGuard).toBe(false)
      expect(page.pageHidden()).toBe(true)
      await page.close()
      expect(ada.calls).toEqual([])
    })

    it.each([
      ['', false],
      [', also when hers was published meanwhile', true],
    ])(
      'they take their emergency place as the page hides, once it is free%s',
      async (_, published) => {
        const { at, page } = await inThePageOnly()
        if (published) void page.forget()
        // Another tab's version is still in the way.
        expect(page.pageHidden()).toBe(false)
        clearEmergency(at.localId, at.storage)
        expect(page.needsLeaveGuard).toBe(true)
        expect(page.pageHidden()).toBe(true)
        expect(page.needsLeaveGuard).toBe(false)
        const next = await nextPage(at)
        expect(await signedOutWords(next)).toHaveLength(1)
      }
    )
  })

  it.each([
    ['', true, true],
    [' (a draft this device never stored)', true, false],
    [' (without IndexedDB)', false, true],
  ])(
    'nothing on this device takes the words before the sign-in: the page keeps asking, and tries again as it closes%s',
    async (_, idb, stored) => {
      const browser = await guests({ idb })
      const at = stored ? browser : { ...browser, localId: newLocalId() }
      const first = stored ? [GUEST] : []
      const refusing = idb
        ? { ...at.store, write: async () => failed }
        : at.store
      const page = await open({ ...at, store: refusing }, null)
      if (!stored) at.storage.refuse = true
      typed(page, 'also signed out')
      at.storage.refuse = true
      page.setAccount('uA', people.uA())
      typed(page, 'private')
      await tick(5_000)
      expect(page.needsLeaveGuard).toBe(true)
      expect(page.pageHidden()).toBe(false)
      at.storage.refuse = false
      expect(page.needsLeaveGuard).toBe(true)
      await page.close()
      expect(page.needsLeaveGuard).toBe(false)
      const found = (await deviceRecords(at.store, at.storage)).map((r) => [
        r.ownerId,
        linesOf(r.doc),
      ])
      expect(found).toContainEqual([null, [...first, 'also signed out']])
      expect(found).toContainEqual([
        'uA',
        [...first, 'also signed out', 'private'],
      ])
    }
  )

  it('another tab’s version is stored, and the copy of the words before the sign-in is refused: they are tried again as the page closes, and the next page keeps both', async () => {
    const at = await guests()
    const page = await open(
      { ...at, store: { ...at.store, keep: async () => null } },
      null
    )
    const other = await open(at, null)
    typed(other, 'theirs')
    await tick(1_000)
    at.storage.refuse = true
    typed(page, 'also signed out')
    page.setAccount('uA', people.uA())
    typed(page, 'private')
    await tick(5_000)
    expect(page.needsLeaveGuard).toBe(true)
    at.storage.refuse = false
    await page.close()
    await other.close()
    // The next page finds them in their place.
    await recoverEmergency(at.store, at.storage)
    const found = (await deviceRecords(at.store, at.storage))
      .filter((r) => r.ownerId === null)
      .map((r) => linesOf(r.doc))
    expect(found).toContainEqual([GUEST, 'theirs'])
    expect(found).toContainEqual([GUEST, 'also signed out'])
  })

  it('her first letter comes while the page keeps those words beside another tab’s', async () => {
    const at = await guests()
    let keep!: () => void
    const asked = new Promise<void>((resolve) => (keep = resolve))
    const slow: DeviceStore = {
      ...at.store,
      keep: async (...of) => {
        await asked
        return at.store.keep(...of)
      },
    }
    const page = await open({ ...at, store: slow }, null)
    const other = await open(at, null)
    typed(other, 'theirs')
    await tick(1_000)
    typed(page, 'also signed out')
    await tick(1_000)
    const ada = people.uA()
    page.setAccount('uA', ada)
    typed(page, 'private')
    keep()
    await tick(60_000)
    expect(isPrivateId(page.localId)).toBe(true)
    expect(linesOf(page.editorDoc)).toContain('private')
    await page.close()
    await other.close()
    const records = await deviceRecords(at.store, at.storage)
    expect(records.map((r) => linesOf(r.doc)).sort()).toEqual(
      [
        [GUEST, 'theirs'],
        [GUEST, 'also signed out'],
        [GUEST, 'also signed out', 'private'],
      ].sort()
    )
    expect(
      records.filter((r) => says(r, 'private')).map((r) => r.ownerId)
    ).toEqual(['uA'])
    expect(ada.calls).toEqual([])
  })
})

describe('she takes every change back', () => {
  async function changed(at: Browser, ada = people.uA()) {
    const page = await open(at, 'uA', ada)
    typed(page, 'x')
    await tick(1_000)
    expect(isPrivateId(page.localId)).toBe(true)
    return { page, ada, own: page.localId }
  }

  it.each([
    ['at once', 0],
    ['after it was stored', 1_000],
  ])(
    '%s: the page is on the draft it was, and nothing of hers is left',
    async (_, wait) => {
      const at = await guests()
      const ada = people.uA()
      const page = await open(at, 'uA', ada)
      typed(page, 'x')
      if (wait) await tick(wait)
      page.change({ doc: doc(GUEST) })
      await tick(1_000)
      expect(page.localId).toBe(at.localId)
      expect(page.status).toEqual({ kind: 'device' })
      expect(await at.store.list()).toEqual([at.before])
      expect(emergencyCopies(at.storage)).toEqual([])
      await page.close()
      expect(await at.store.list()).toEqual([at.before])
      expect(ada.calls).toEqual([])
    }
  )

  it('a sentence chosen and let go', async () => {
    const at = await guests()
    const page = await open(at, 'uA')
    page.setShareLine({ text: GUEST, startOffset: 0, occurrences: 1 })
    await tick(1_000)
    expect(isPrivateId(page.localId)).toBe(true)
    page.setShareLine(null)
    await tick(1_000)
    expect(page.localId).toBe(at.localId)
    expect(await at.store.list()).toEqual([at.before])
    await page.close()
  })

  it('and changes it again, back past where she began: that is hers too', async () => {
    const at = await guests()
    const { page, ada } = await changed(at)
    page.change({ doc: doc(GUEST) })
    await tick(1_000)
    page.change({ title: 'private', doc: doc('written') })
    await tick(60_000)
    await page.close()
    await herWordsApart(at, ada, 'private')
  })

  it.each([
    ['at once', 0],
    ['after the page went back', 1_000],
  ])('and brings every word back with Redo, %s', async (_, wait) => {
    const at = await guests()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    const shown: JSONContent[] = []
    for (const word of ['private', 'and more']) {
      shown.push(page.editorDoc)
      typed(page, word)
    }
    const whole = page.editorDoc
    await tick(1_000)
    // Undo, step by step, and Redo, step by step.
    for (const step of [...shown].reverse()) page.change({ doc: step })
    if (wait) {
      await tick(wait)
      expect(page.localId).toBe(at.localId)
      expect(await ownDrafts(at)).toEqual([])
    }
    page.change({ doc: shown[1]! })
    page.change({ doc: whole })
    await tick(60_000)
    expect(isPrivateId(page.localId)).toBe(true)
    expect(page.status).toEqual({ kind: 'device', own: true })
    await page.close()
    await herWordsApart(at, ada, 'private')
    const [kept, ...others] = await ownDrafts(at)
    expect(others).toEqual([])
    expect(linesOf(kept!.doc)).toEqual([GUEST, 'private', 'and more'])
  })

  it('types on before the store has said what it holds', async () => {
    const at = await guests()
    const { page, ada } = await changed(at)
    page.change({ doc: doc(GUEST) })
    typed(page, 'private')
    await tick(60_000)
    await page.close()
    await herWordsApart(at, ada, 'private')
  })

  it('the other draft was deleted meanwhile: hers is the only copy, and stays', async () => {
    const at = await guests()
    const { page, own } = await changed(at)
    await removeDeleted(at.store, at.storage, {
      localId: at.localId,
      serverId: null,
      ownerId: null,
      ownerless: true,
    })
    page.change({ doc: doc(GUEST) })
    await tick(60_000)
    await page.close()
    const records = await at.store.list()
    expect(records.map((r) => [r.localId, linesOf(r.doc)])).toEqual([
      [own, [GUEST]],
    ])
  })

  it('another tab changed the other draft meanwhile: hers stays beside it', async () => {
    const at = await guests()
    const { page, own } = await changed(at)
    const other = await open(at, null)
    typed(other, 'theirs')
    await tick(1_000)
    page.change({ doc: doc(GUEST) })
    await tick(60_000)
    expect(page.localId).toBe(own)
    await page.close()
    await other.close()
    const records = await at.store.list()
    expect(records).toHaveLength(2)
    expect(linesOf(records.find((r) => r.localId === own)!.doc)).toEqual([
      GUEST,
    ])
    expect(says(records.find((r) => r.localId === at.localId)!, 'theirs')).toBe(
      true
    )
  })

  it.each<[string, (type: () => void, back: () => Promise<void>) => unknown]>([
    [
      'has words of hers stored',
      async (type, back) => {
        type()
        await tick(1_000)
        await back()
      },
    ],
    [
      'has words of hers that are not stored yet',
      async (type, back) => {
        type()
        await back()
      },
    ],
    [
      'takes words of hers after that',
      async (type, back) => {
        await back()
        type()
      },
    ],
  ])(
    'another tab of hers, open on the private draft, %s: those words stay',
    async (_, order) => {
      const at = await guests()
      const { page, own, ada } = await changed(at)
      const other = await open({ ...at, localId: own }, 'uA', ada)
      await order(
        () => typed(other, 'private'),
        async () => {
          page.change({ doc: doc(GUEST) })
          await tick(1_000)
        }
      )
      await tick(60_000)
      expect(page.localId).toBe(at.localId)
      expect(linesOf(page.editorDoc)).toEqual([GUEST])
      expect(linesOf(other.editorDoc)).toEqual([GUEST, 'x', 'private'])
      expect(other.status).toEqual({ kind: 'device', own: true })
      await page.close()
      await other.close()
      await herWordsApart(at, ada, 'private')
      expect(await ownDrafts(at)).toHaveLength(1)
    }
  )

  it('presses Add before the store has said what it holds: her draft is added, and the other stays', async () => {
    const at = await guests()
    const { page, ada, own } = await changed(at)
    page.change({ doc: doc(GUEST) })
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(60_000)
    await page.close()
    expect(ada.creates).toBe(1)
    expect(ada.calls[0]!.clientId).toBe(draftIdOf(own))
    expect(await at.store.get(at.localId)).toEqual(at.before)
  })
})

describe('whose words they are', () => {
  it('the account that this page was last sure of, also when another signs in before they are stored', async () => {
    const at = await guests()
    const ada = people.uA()
    const { held, answer } = holding(at.store)
    const page = await open({ ...at, store: held }, 'uA', ada)
    typed(page, 'private')
    const ben = people.uB()
    page.setAccount('uB', ben)
    expect(page.foreign).toBe(true)
    answer()
    await tick(60_000)
    await page.close()
    expect(ben.calls).toEqual([])
    await herWordsApart(at, ada, 'private')
  })

  it('she signs out in this tab, another account signs in, and she comes back', async () => {
    const at = await guests()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    page.setAccount(null, null)
    expect(page.ownerSignedOut).toBe(true)
    await tick(5_000)
    page.setAccount('uB', people.uB())
    expect(page.keptForAnother).toBe(true)
    await tick(5_000)
    page.setAccount('uA', ada)
    expect(page.foreign).toBe(false)
    typed(page, 'later')
    await tick(60_000)
    await page.close()
    await herWordsApart(at, ada, 'private')
    await herWordsApart(at, ada, 'later')
  })

  it('two accounts change the same draft: a private draft for each, and it stays as it was', async () => {
    const at = await guests()
    for (const who of ['uA', 'uB'] as const) {
      const page = await open(at, who)
      typed(page, `of ${who}`)
      await tick(1_000)
      await page.close()
    }
    expect(await at.store.get(at.localId)).toEqual(at.before)
    const own = await ownDrafts(at)
    expect(own.map((r) => [r.ownerId, linesOf(r.doc)[1]]).sort()).toEqual([
      ['uA', 'of uA'],
      ['uB', 'of uB'],
    ])
  })
})

describe('adding it to her account', () => {
  it('with a change of hers: her version goes, and the other stays as it was', async () => {
    const at = await guests()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    await tick(1_000)
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(60_000)
    await page.close()
    expect([...ada.rows.values()].map((r) => linesOf(r.content))).toEqual([
      [GUEST, 'private'],
    ])
    expect(ada.calls.map((c) => c.clientId)).not.toContain(at.localId)
    expect(await at.store.get(at.localId)).toEqual(at.before)
    expect(await ownDrafts(at)).toEqual([])
  })

  it('and published with her change: the other stays as it was, and opens for anyone here', async () => {
    const at = await guests()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    await tick(1_000)
    const hers = page.localId
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    ada.publish(page.serverId!)
    // What Publish does here once the account has the article.
    await page.forget()
    await tick(60_000)
    expect(await at.store.get(at.localId)).toEqual(at.before)
    expect(await at.store.get(hers)).toBeNull()
    expect(await at.store.get(draftIdOf(hers))).toBeNull()

    for (const who of [null, 'uB', 'uA'] as const) {
      const account = who ? people[who]() : null
      const rows = deskDrafts(
        [],
        await deviceRecords(at.store, at.storage),
        who
      )
      expect(rows.map((r) => r.localId)).toEqual([at.localId])
      const again = await open(at, who, account)
      expect(again.notice).toBeNull()
      expect(again.record.title).toBe('Letters')
      expect(linesOf(again.editorDoc)).toEqual([GUEST])
      await again.close()
    }
    expect(await at.store.get(at.localId)).toEqual(at.before)
    expect([...ada.rows.values()].map((r) => linesOf(r.content))).toEqual([
      [GUEST, 'private'],
    ])
    expect(ada.calls.map((c) => c.clientId)).not.toContain(at.localId)
  })

  it('with none: that draft itself is hers, as before', async () => {
    const at = await guests()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(1_000)
    typed(page, 'later')
    await tick(60_000)
    await page.close()
    expect(ada.calls[0]!.clientId).toBe(at.localId)
    expect([...ada.rows.values()].map((r) => linesOf(r.content))).toEqual([
      [GUEST, 'later'],
    ])
    expect(await at.store.get(at.localId)).toMatchObject({
      ownerId: 'uA',
      serverId: 'a00001',
    })
    expect(await ownDrafts(at)).toEqual([])
  })

  it('the store refused it until then: nothing says that it was deleted', async () => {
    const at = await guests()
    const ada = people.uA()
    const real = at.store.write.bind(at.store)
    at.store.write = async () => failed
    const page = await open(at, 'uA', ada)
    typed(page, 'private')
    await tick(1_000)
    expect(await at.store.get(page.localId)).toBeNull()
    at.store.write = real
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(10_000)
    expect(page.notice).toBeNull()
    expect(ada.creates).toBe(1)
    await page.close()
  })

  it('a draft that is no longer on this device: no empty article', async () => {
    const at = await guests()
    await at.store.remove(at.localId)
    const ada = people.uA()
    const page = await open(at, null)
    page.setAccount('uA', ada)
    await page.addToAccount()
    await tick(60_000)
    await page.close()
    expect(ada.calls).toEqual([])
    expect(await at.store.list()).toEqual([])
  })
})
