/**
 * A private draft: what a signed-in writer wrote on a draft of this browser
 * that has no account. It is theirs alone on this browser, it is in no
 * account, and nothing sends it but their own press. This version of the app
 * makes none yet: it reads one, shows it to its writer, goes on writing in
 * it, counts it at a sign-out, adds it at a press and deletes it.
 */
import type { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  emergencyCopies,
  emergencyWrite,
  openDeviceStore,
  tookThePlaceOf,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { deskDrafts, deskPlace } from '../../lib/drafts/desk'
import { documentWords } from '../../lib/drafts/documentText'
import { DRAFTS_HERE_KEY } from '../../lib/drafts/draftsHere'
import {
  clearSyncedRecords,
  deviceRecords,
  pruneRecords,
  removeDeleted,
  unsyncedRecordsOf,
} from '../../lib/drafts/maintenance'
import { rememberPublished } from '../../lib/drafts/publishedDrafts'
import {
  EMERGENCY_KEY,
  OWN_EMERGENCY_KEY,
  draftIdOf,
  isPrivateId,
  needsAdding,
  newLocalId,
  parseRecord,
  privateIdOf,
  type DraftRecord,
} from '../../lib/drafts/record'
import { DraftSession, sendWaitingDrafts } from '../../lib/drafts/session'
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
  localId: string
}
const people = {
  uA: () => new FakeAccount('uA'),
  uB: () => new FakeAccount('uB', 501),
}
type Person = keyof typeof people

const failed = { ok: false, reason: 'failed', error: new Error() } as const

const privateDraft = (
  localId: string,
  words = 'written here'
): DraftRecord => ({
  localId,
  serverId: null,
  ownerId: 'uA',
  title: 'Letters',
  doc: doc(words),
  rev: 3,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: 1_000,
  syncedRev: null,
})

/** A browser that holds one private draft of Ada's. */
async function holding({ idb = true } = {}): Promise<Browser> {
  const storage = new MemoryStorage()
  const made = idb
    ? await freshStore(storage)
    : { store: await openDeviceStore({ indexedDB: null, storage }), idb: null }
  const localId = privateIdOf(newLocalId())
  const put = await made.store.write(privateDraft(localId), null)
  expect(put.ok).toBe(true)
  return { ...made, storage, localId }
}

const open = (
  { store, storage, localId }: Browser,
  who: Person | null,
  account = who ? people[who]() : null
) =>
  DraftSession.open(
    { store, storage, userId: who, account },
    { kind: 'local', localId }
  )

const nextPage = async (browser: Browser): Promise<Browser> => ({
  ...browser,
  store: await openDeviceStore({
    indexedDB: browser.idb,
    storage: browser.storage,
  }),
})

/** A document's words, a line for each paragraph. */
const linesOf = (of: DraftRecord['doc']) =>
  (of?.content ?? []).map((part) => documentWords(part))
const typed = (page: DraftSession, word: string) =>
  page.change({ doc: doc(...linesOf(page.editorDoc), word) })
const says = (record: { doc: DraftRecord['doc'] }, word: string) =>
  documentWords(record.doc).includes(word)
const shows = (page: DraftSession, word: string) =>
  !page.foreign && says({ doc: page.editorDoc }, word)
const inAccount = (ada: FakeAccount) =>
  [...ada.rows.values()].map((r) => linesOf(r.content).join('\n'))
const send = (browser: Browser, account: FakeAccount) =>
  sendWaitingDrafts({
    store: browser.store,
    userId: account.authorId,
    account,
    readRow: account.readRow,
    open: new Set(),
    storage: browser.storage,
  })

/** The one draft here is Ada's alone, counted at her sign-out, and waits for
 * her press. */
async function onlyAdas(browser: Browser, word: string) {
  const records = await deviceRecords(browser.store, browser.storage)
  const its = records.filter((r) => says(r, word))
  expect(its).toHaveLength(1)
  const at = { ...browser, localId: its[0]!.localId }
  for (const who of ['uB', null] as const) {
    expect(deskDrafts([], records, who)).toEqual([])
    const page = await open(at, who)
    expect(shows(page, word)).toBe(false)
    expect(page.foreign).toBe(true)
    expect(page.keptForAnother).toBe(who !== null)
    expect(page.ownerSignedOut).toBe(who === null)
    await page.close()
  }
  const [row, ...others] = deskDrafts([], records, 'uA')
  expect(others).toEqual([])
  expect(row).toMatchObject({ own: true, ownerless: true, offered: false })
  expect(deskPlace(row!)).toBe('Not in your account yet')
  const page = await open(at, 'uA')
  expect(shows(page, word)).toBe(true)
  expect(page.status).toEqual({ kind: 'device', own: true })
  await page.close()
  const waiting = await unsyncedRecordsOf(browser.store, 'uA', browser.storage)
  expect(waiting.map((r) => says(r, word))).toEqual([true])
}

/** The draft is in Ada's account once, and nothing private is left here. */
async function added(browser: Browser, ada: FakeAccount, words: string) {
  expect(inAccount(ada)).toEqual([words])
  expect(ada.creates).toBe(1)
  expect(
    ada.calls.filter((c) => c.id === null).map((c) => c.clientId)
  ).toContain(draftIdOf(browser.localId))
  const records = await deviceRecords(browser.store, browser.storage)
  expect(records.map((r) => r.localId)).toEqual([draftIdOf(browser.localId)])
  expect(records[0]).toMatchObject({ ownerId: 'uA', serverId: 'a00001' })
  expect(records[0]!.askedToAdd).toBeUndefined()
  expect(emergencyCopies(browser.storage)).toEqual([])
}

describe('what is read as a private draft', () => {
  const id = privateIdOf(newLocalId())
  const record = privateDraft(id)

  it('one writer’s words that no account has', () => {
    expect(parseRecord(record)).toMatchObject({ localId: id, ownerId: 'uA' })
  })

  it.each([
    ['nobody’s', { ownerId: null }],
    ['an article’s', { serverId: 'a00001' }],
    ['a backup’s', { awaitsOwner: 'a00001' }],
  ])('not %s', (_, change) => {
    expect(parseRecord({ ...record, ...change })).toBeNull()
  })

  it('it never says that its writer asked: it waits for the press itself', () => {
    const read = parseRecord({ ...record, askedToAdd: true, wasPrivate: true })
    expect(read).not.toBeNull()
    expect(read).not.toHaveProperty('askedToAdd')
    expect(read).not.toHaveProperty('wasPrivate')
  })

  it('that it was private is read only until an account has it', () => {
    const asked = {
      ...record,
      localId: draftIdOf(id),
      askedToAdd: true,
      wasPrivate: true,
    }
    expect(parseRecord(asked)).toMatchObject({ wasPrivate: true })
    for (const change of [{ ownerId: null }, { serverId: 'a00001' }])
      expect(parseRecord({ ...asked, ...change })).not.toHaveProperty(
        'wasPrivate'
      )
  })

  it('its id and the id it is added under name each other', () => {
    expect(isPrivateId(id)).toBe(true)
    expect(isPrivateId(draftIdOf(id))).toBe(false)
    expect(privateIdOf(draftIdOf(id))).toBe(id)
    expect(isPrivateId(`${id}0`)).toBe(false)
  })
})

describe.each([
  ['with the device store', true],
  ['without IndexedDB', false],
])('its writer goes on writing, %s', (_, idb) => {
  it('it stays theirs alone, on this page and on the next', async () => {
    const at = await holding({ idb })
    await onlyAdas(at, 'written here')
    const page = await open(at, 'uA')
    typed(page, 'later')
    await tick(1_000)
    expect(page.status).toEqual({ kind: 'device', own: true })
    expect(page.localId).toBe(at.localId)
    await onlyAdas(at, 'later')
    await page.close()
    await onlyAdas(await nextPage(at), 'later')
  })

  it('the page is killed before the device store has the last word', async () => {
    const at = await holding({ idb })
    const page = await open(at, 'uA')
    typed(page, 'later')
    page.pageHidden()
    await onlyAdas(at, 'later')
    await onlyAdas(await nextPage(at), 'later')
  })

  it('nothing sends it: not typing, not waiting, not the next page, not the desk', async () => {
    const at = await holding({ idb })
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    typed(page, 'later')
    await tick(60_000)
    void page.saveNow()
    page.retryNow()
    await tick(60_000)
    await page.close()
    const next = await nextPage(at)
    await send(next, ada)
    await pruneRecords(next.store, 'uA', new Set())
    const again = await open(next, 'uA', ada)
    again.setShareLine({ text: 'later' })
    await tick(60_000)
    await again.close()
    expect(ada.calls).toEqual([])
    await onlyAdas(next, 'later')
  })

  it('she signs out, and another account signs in, on the open page', async () => {
    const at = await holding({ idb })
    const page = await open(at, 'uA')
    typed(page, 'later')
    page.setAccount(null, null)
    expect(page.ownerSignedOut).toBe(true)
    const ben = people.uB()
    page.setAccount('uB', ben)
    expect(page.keptForAnother).toBe(true)
    expect(await page.addToAccount({ forAccount: 'uB' })).toBe(false)
    await page.addToAccount()
    void page.saveNow()
    await tick(60_000)
    expect(ben.calls).toEqual([])
    await onlyAdas(at, 'later')
    page.setAccount('uA', people.uA())
    expect(shows(page, 'later')).toBe(true)
  })
})

describe('signing out', () => {
  it('counts it and keeps it, also when nothing says that a draft is here', async () => {
    const at = await holding()
    at.storage.removeItem(DRAFTS_HERE_KEY)
    const waiting = await unsyncedRecordsOf(at.store, 'uA', at.storage)
    expect(waiting.map((r) => r.localId)).toEqual([at.localId])
    expect(await unsyncedRecordsOf(at.store, 'uB', at.storage)).toEqual([])
    await clearSyncedRecords(at.store, at.storage)
    await onlyAdas(await nextPage(at), 'written here')
  })
})

describe('the press that adds it', () => {
  /** The editor's button and its Publish; the desk's row. */
  const presses = {
    'on its page': async (at: Browser, ada: FakeAccount) => {
      const page = await open(at, 'uA', ada)
      return { page, done: page.addToAccount({ forAccount: 'uA' }) }
    },
    'with no account named': async (at: Browser, ada: FakeAccount) => {
      const page = await open(at, 'uA', ada)
      return {
        page,
        done: page.addToAccount().then(() => page.serverId !== null),
      }
    },
  }

  it.each(Object.entries(presses))(
    '%s: it is in the account once, and from then on it is saved there',
    async (_, press) => {
      const at = await holding()
      const ada = people.uA()
      const { page, done } = await press(at, ada)
      expect(await done).toBe(true)
      await tick(1_000)
      await added(at, ada, 'written here')
      expect(ada.calls.every((c) => c.forAccount === 'uA')).toBe(true)
      await page.applyAccountRow(await ada.readRow('a00001'))
      typed(page, 'later')
      await tick(60_000)
      expect(page.status).toEqual({ kind: 'saved' })
      expect(inAccount(ada)).toEqual(['written here\nlater'])
      expect(ada.creates).toBe(1)
      await page.close()
    }
  )

  it('without IndexedDB', async () => {
    const at = await holding({ idb: false })
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(1_000)
    expect(inAccount(ada)).toEqual(['written here'])
    expect(page.notice).toBeNull()
    const records = await deviceRecords(at.store, at.storage)
    expect(records.map((r) => r.localId)).toEqual([draftIdOf(at.localId)])
  })

  it('the editor keeps its text: only the draft’s id changes', async () => {
    const at = await holding()
    const page = await open(at, 'uA')
    const { surface } = page
    const replaced = vi.fn()
    page.setReplaceHandler(replaced)
    const done = page.addToAccount({ forAccount: 'uA' })
    expect(page.localId).toBe(draftIdOf(at.localId))
    expect(await done).toBe(true)
    await tick(1_000)
    expect(page.surface).toBe(surface)
    expect(replaced).not.toHaveBeenCalled()
  })

  it.each([
    ['is lost on its way', 'drop', 1],
    ['never comes', 'hang', 0],
    ['is a refusal', 'refuse', 0],
  ] as const)(
    'the answer %s: it is hers alone as before, and waits for another press',
    async (_, mode, rows) => {
      const at = await holding()
      const ada = people.uA()
      ada.mode = mode
      const page = await open(at, 'uA', ada)
      const done = page.addToAccount({ forAccount: 'uA' })
      typed(page, 'later')
      await tick(40_000)
      expect(await done).toBe(false)
      expect(ada.rows.size).toBe(rows)
      await onlyAdas(at, 'later')
      await page.close()

      const next = await nextPage(at)
      const sent = ada.calls.length
      ada.mode = 'ok'
      await send(next, ada)
      const again = await open(next, 'uA', ada)
      typed(again, 'more')
      await tick(60_000)
      expect(ada.calls).toHaveLength(sent)
      await onlyAdas(next, 'more')

      expect(await again.addToAccount({ forAccount: 'uA' })).toBe(true)
      await tick(60_000)
      await added(next, ada, 'written here\nlater\nmore')
      await again.close()
    }
  )

  it('the store refuses from the press on: one article, and one draft on the next page', async () => {
    const at = await holding()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    const real = at.store
    page.pageHidden()
    at.store.write = async () => failed
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(5_000)
    expect(inAccount(ada)).toEqual(['written here'])
    expect(await real.get(draftIdOf(at.localId))).toBeNull()

    const next = await nextPage(at)
    const records = await deviceRecords(next.store, next.storage)
    expect(records.map((r) => r.localId)).toEqual([draftIdOf(at.localId)])
    expect((await next.store.list()).map((r) => r.localId)).toEqual([
      draftIdOf(at.localId),
    ])
    const again = await open(next, 'uA', ada)
    if (needsAdding(again.record))
      expect(await again.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(5_000)
    expect(again.notice).toBeNull()
    expect(inAccount(ada)).toEqual(['written here'])
    await again.close()
  })

  it('no store takes anything from the press to the answer: one article, one draft, and the private one goes', async () => {
    const at = await holding()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    const real = at.store.write
    at.store.write = async () => failed
    typed(page, 'last words')
    page.pageHidden()
    expect(emergencyCopies(at.storage).map((r) => r.localId)).toEqual([
      at.localId,
    ])
    at.storage.refuse = true
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(5_000)
    expect(await at.store.get(at.localId)).not.toBeNull()

    at.store.write = real
    at.storage.refuse = false
    typed(page, 'later')
    await tick(5_000)
    expect(inAccount(ada)).toEqual(['written here\nlast words\nlater'])
    expect((await at.store.list()).map((r) => r.localId)).toEqual([
      draftIdOf(at.localId),
    ])
    expect(emergencyCopies(at.storage)).toEqual([])
    await page.close()
  })

  it('the server names another account: nothing goes there', async () => {
    const at = await holding()
    const ben = people.uB()
    const page = await open(at, 'uA', ben)
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(false)
    expect(ben.rows.size).toBe(0)
    expect(page.refusedForAnother).toBe(true)
    await page.close()
    await onlyAdas(await nextPage(at), 'written here')
  })

  it('a text that the account does not take for its size: the page says so until it changes', async () => {
    const at = await holding()
    const page = await open(at, 'uA')
    page.change({ title: 'x'.repeat(201) })
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(false)
    expect(page.status).toMatchObject({
      kind: 'device-only',
      reason: 'too-large',
    })
    page.change({ title: 'Letters' })
    expect(page.status).toEqual({ kind: 'device', own: true })
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
  })

  it('a device write under way at the press changes nothing about the draft it became', async () => {
    const at = await holding()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    let go!: () => void
    const gate = new Promise<void>((resolve) => (go = resolve))
    const real = at.store.write.bind(at.store)
    vi.spyOn(at.store, 'write').mockImplementationOnce(async (...args) => {
      const said = await real(...args)
      await gate
      return said
    })
    typed(page, 'later')
    await tick(1_000)
    const done = page.addToAccount({ forAccount: 'uA' })
    await settle()
    go()
    await tick(5_000)
    expect(await done).toBe(true)
    await tick(60_000)
    await added(at, ada, 'written here\nlater')
    expect(page.notice).toBeNull()
  })
})

describe('the page ends at the press', () => {
  it('before the device store answers: one draft on the next page', async () => {
    const at = await holding()
    const ada = people.uA()
    ada.mode = 'hang'
    const page = await open(at, 'uA', ada)
    vi.spyOn(at.store, 'write').mockReturnValue(new Promise(() => {}))
    vi.spyOn(at.store, 'update').mockReturnValue(new Promise(() => {}))
    void page.addToAccount({ forAccount: 'uA' })
    await settle()
    vi.restoreAllMocks()
    // The other tabs of this browser read it so, too.
    await onlyAdas(at, 'written here')
    const next = await nextPage(at)
    const stored = await next.store.list()
    expect(stored.map((r) => r.localId)).toEqual([draftIdOf(at.localId)])
    await onlyAdas(next, 'written here')
  })

  it('after the store’s step and before its emergency place went: one draft on the next page', async () => {
    const at = await holding()
    const page = await open(at, 'uA')
    typed(page, 'later')
    page.pageHidden()
    const place = `${OWN_EMERGENCY_KEY}${at.localId}`
    const left = at.storage.getItem(place)
    expect(left).not.toBeNull()
    const ada = people.uA()
    ada.mode = 'hang'
    page.setAccount('uA', ada)
    void page.addToAccount({ forAccount: 'uA' })
    await tick(5_000)
    at.storage.setItem(place, left!)
    // A sign-out here, before any page opens the store again, counts it once.
    expect(await unsyncedRecordsOf(at.store, 'uA', at.storage)).toHaveLength(1)

    const next = await nextPage(at)
    expect((await next.store.list()).map((r) => r.localId)).toEqual([
      draftIdOf(at.localId),
    ])
    expect(emergencyCopies(at.storage)).toEqual([])
    await onlyAdas(next, 'later')
  })
})

describe('two tabs of hers', () => {
  it('both press: one article', async () => {
    const at = await holding()
    const ada = people.uA()
    const one = await open(at, 'uA', ada)
    const two = await open(at, 'uA', ada)
    const done = Promise.all([
      one.addToAccount({ forAccount: 'uA' }),
      two.addToAccount({ forAccount: 'uA' }),
    ])
    await tick(5_000)
    expect(await done).toEqual([true, true])
    await tick(60_000)
    await added(at, ada, 'written here')
  })

  it('one adds it, the other types on: those words are not sent, and stay a private draft of their own', async () => {
    const at = await holding()
    const ada = people.uA()
    const one = await open(at, 'uA', ada)
    const two = await open(at, 'uA', ada)
    expect(await one.addToAccount({ forAccount: 'uA' })).toBe(true)
    typed(two, 'not added')
    await tick(60_000)
    expect(inAccount(ada)).toEqual(['written here'])
    expect(two.status).toEqual({ kind: 'device', own: true })
    expect(two.localId).toBe(at.localId)
    const kept = await at.store.get(at.localId)
    expect(says(kept!, 'not added')).toBe(true)
    await one.close()

    // Her press there: the account has every word, in one article.
    expect(await two.addToAccount({ forAccount: 'uA' })).toBe(true)
    await two.applyAccountRow(await ada.readRow('a00001'))
    await tick(60_000)
    await added(at, ada, 'written here\nnot added')
    expect(two.notice).toBeNull()
    await two.close()
  })

  it('one types on, the other presses with what it shows: that is added, and the newer words stay a private draft', async () => {
    const at = await holding()
    const ada = people.uA()
    const one = await open(at, 'uA', ada)
    const two = await open(at, 'uA', ada)
    typed(two, 'not added')
    await tick(1_000)
    await two.close()
    expect(await one.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(60_000)
    await one.close()
    expect(inAccount(ada)).toEqual(['written here'])
    const kept = await at.store.get(at.localId)
    expect(says(kept!, 'not added')).toBe(true)
    expect(kept!.ownerId).toBe('uA')
  })

  it('words kept again after she changed their copy: a private draft again', async () => {
    const at = await holding()
    const copy = privateDraft(privateIdOf(newLocalId()), 'second')
    expect(await at.store.keep(copy)).toMatchObject({ localId: copy.localId })
    const page = await open({ ...at, localId: copy.localId }, 'uA')
    typed(page, 'changed since')
    await tick(1_000)
    await page.close()
    const again = await at.store.keep(copy)
    expect(again!.localId).not.toBe(copy.localId)
    expect(isPrivateId(again!.localId)).toBe(true)
    const kept = await at.store.get(copy.localId)
    expect(says(kept!, 'changed since')).toBe(true)
  })

  it('both type: two private drafts, and neither is sent', async () => {
    const at = await holding()
    const ada = people.uA()
    const one = await open(at, 'uA', ada)
    const two = await open(at, 'uA', ada)
    typed(one, 'first')
    await tick(1_000)
    typed(two, 'second')
    await tick(60_000)
    expect(ada.calls).toEqual([])
    const records = await deviceRecords(at.store, at.storage)
    expect(records).toHaveLength(2)
    expect(records.every((r) => isPrivateId(r.localId))).toBe(true)
    expect(records.every((r) => r.ownerId === 'uA')).toBe(true)
    expect(two.notice).toMatchObject({ kind: 'kept-both' })
    expect(two.surface).toBe(two.localId)
    expect(deskDrafts([], records, 'uB')).toEqual([])
    expect(deskDrafts([], records, null)).toEqual([])
    await one.close()
    await two.close()
  })

  it('she presses while the copy of her words is being stored: the copy is added, under a draft’s id', async () => {
    const at = await holding()
    const ada = people.uA()
    const one = await open(at, 'uA', ada)
    const two = await open(at, 'uA', ada)
    typed(one, 'first')
    await tick(1_000)
    let go!: () => void
    const gate = new Promise<void>((resolve) => (go = resolve))
    const real = at.store.keep.bind(at.store)
    vi.spyOn(at.store, 'keep').mockImplementationOnce(async (...args) => {
      await gate
      return real(...args)
    })
    typed(two, 'second')
    await tick(1_000)
    const done = two.addToAccount({ forAccount: 'uA' })
    await tick(1_000)
    expect(ada.calls).toEqual([])
    go()
    await tick(5_000)
    expect(await done).toBe(true)
    await tick(60_000)
    expect(inAccount(ada)).toEqual(['written here\nsecond'])
    expect(ada.calls.every((c) => c.clientId?.startsWith('l-'))).toBe(true)
    const records = await deviceRecords(at.store, at.storage)
    expect(
      records
        .map((r) => [isPrivateId(r.localId), linesOf(r.doc).join('\n')])
        .sort()
    ).toEqual([
      [false, 'written here\nsecond'],
      [true, 'written here\nfirst'],
    ])
    await one.close()
    await two.close()
  })

  it('two versions left in the emergency places by pages that ended: both are private drafts on the next page', async () => {
    const at = await holding()
    const stored = (await at.store.get(at.localId))!
    const version = (words: string): DraftRecord => ({
      ...stored,
      doc: doc(words),
      rev: stored.rev + 1,
      lineage: [],
    })
    at.storage.setItem(
      `${OWN_EMERGENCY_KEY}${at.localId}`,
      JSON.stringify(version('another tab’s'))
    )
    const next = await nextPage(at)
    const records = await next.store.list()
    expect(records.map((r) => linesOf(r.doc).join('\n')).sort()).toEqual([
      'another tab’s',
      'written here',
    ])
    expect(records.every((r) => isPrivateId(r.localId))).toBe(true)
    const ada = people.uA()
    await send(next, ada)
    expect(ada.calls).toEqual([])
  })
})

describe('she presses in a tab that shows it as it was before', () => {
  const NEWER = ['written here', 'newer']

  /** One tab added it (`added`), or not; the other still shows it, with or
   * without words of its own. */
  async function twoTabs(
    typedThere: boolean,
    add = true,
    how: 'stored' | 'refused' | 'no IndexedDB' = 'stored'
  ) {
    const at = await holding({ idb: how !== 'no IndexedDB' })
    const ada = people.uA()
    const one = await open(at, 'uA', ada)
    const two = await open(at, 'uA', ada)
    if (add) {
      expect(await one.addToAccount({ forAccount: 'uA' })).toBe(true)
      await tick(1_000)
    }
    if (typedThere) {
      const real = at.store.write
      if (how === 'refused') at.store.write = async () => failed
      typed(two, 'typed there')
      await tick(1_000)
      at.store.write = real
      const places = emergencyCopies(at.storage).map((r) => r.localId)
      expect(places.includes(at.localId)).toBe(how !== 'stored')
    }
    const words = typedThere
      ? ['written here', 'typed there']
      : ['written here']
    return { at, ada, one, two, words, article: draftIdOf(at.localId) }
  }
  type Tabs = Awaited<ReturnType<typeof twoTabs>>

  /** The press, and the account's copy as the page hears it. */
  async function press({ two, ada }: Tabs) {
    let answer: boolean | null = null
    void two.addToAccount({ forAccount: 'uA' }).then((x) => (answer = x))
    await tick(10_000)
    if (two.serverId) await two.applyAccountRow(ada.row(two.serverId))
    await tick(10_000)
    return answer
  }
  const inRows = (ada: FakeAccount) =>
    [...ada.rows.values()].map((r) => linesOf(r.content))
  /** What this device has of the draft, each version once: nothing private
   * is left, and nothing in an emergency place. */
  const onDevice = async ({ at }: Tabs) => {
    const records = await deviceRecords(at.store, at.storage)
    expect(records.filter((r) => isPrivateId(r.localId))).toEqual([])
    expect(emergencyCopies(at.storage)).toEqual([])
    return records.map((r) => linesOf(r.doc))
  }

  describe('the draft it was added as has changed since', () => {
    it('in the other tab: the newest words are shown, and added once', async () => {
      const tabs = await twoTabs(false)
      typed(tabs.one, 'newer')
      await tick(5_000)
      expect(await press(tabs)).toBe(true)
      expect(linesOf(tabs.two.editorDoc)).toEqual(NEWER)
      expect(tabs.two.notice).toBeNull()
      expect(inRows(tabs.ada)).toEqual([NEWER])
      expect(await onDevice(tabs)).toEqual([NEWER])
    })

    it.each(['stored', 'refused', 'no IndexedDB'] as const)(
      'in the other tab, and this one has other words (%s): both are added, and the page says so',
      async (how) => {
        const tabs = await twoTabs(true, true, how)
        typed(tabs.one, 'newer')
        await tick(5_000)
        expect(await press(tabs)).toBe(true)
        expect(linesOf(tabs.two.editorDoc)).toEqual(tabs.words)
        expect(tabs.two.notice).toMatchObject({ kind: 'kept-both' })
        expect(inRows(tabs.ada)).toEqual([NEWER, tabs.words])
        const records = await deviceRecords(tabs.at.store, tabs.at.storage)
        expect(records.filter((r) => isPrivateId(r.localId))).toEqual([])
        // Without IndexedDB a place whose words the account has is free.
        expect(records).toHaveLength(how === 'no IndexedDB' ? 1 : 2)
        if (how !== 'no IndexedDB')
          expect(emergencyCopies(tabs.at.storage)).toEqual([])
      }
    )

    it('in the other tab, and the store refuses this one’s words for a moment: the page says that both are kept', async () => {
      const tabs = await twoTabs(true)
      typed(tabs.one, 'newer')
      await tick(5_000)
      const real = tabs.at.store.keep.bind(tabs.at.store)
      tabs.at.store.keep = async () => null
      const answer = press(tabs)
      await tick(1_000)
      tabs.at.store.keep = real
      expect(await answer).toBe(true)
      expect(tabs.two.notice).toMatchObject({ kind: 'kept-both' })
      expect(inRows(tabs.ada)).toEqual([NEWER, tabs.words])
    })

    it.each([false, true])(
      'on another device (words of this tab’s own: %s)',
      async (typedThere) => {
        const tabs = await twoTabs(typedThere)
        await tabs.one.close()
        tabs.ada.editElsewhere('a00001', 'Letters', doc(...NEWER))
        expect(await press(tabs)).toBe(true)
        expect(linesOf(tabs.two.editorDoc)).toEqual(
          typedThere ? tabs.words : NEWER
        )
        expect(tabs.two.notice?.kind).toBe(typedThere ? 'kept-both' : undefined)
        expect(inRows(tabs.ada)).toEqual(
          typedThere ? [NEWER, tabs.words] : [NEWER]
        )
        await onDevice(tabs)
      }
    )

    it.each([false, true])(
      'on another device, and this one no longer has it (words of this tab’s own: %s): both are kept',
      async (typedThere) => {
        const tabs = await twoTabs(typedThere)
        await tabs.one.close()
        tabs.ada.editElsewhere('a00001', 'Letters', doc(...NEWER))
        expect(await tabs.at.store.remove(tabs.article)).toBe(true)
        expect(await press(tabs)).toBe(true)
        expect(tabs.two.notice).toMatchObject({ kind: 'kept-both' })
        expect(inRows(tabs.ada)).toEqual([NEWER, tabs.words])
        await onDevice(tabs)
      }
    )
  })

  describe('the draft it was added as has not changed', () => {
    it('and this device no longer has it: it stays one draft, and nothing is said', async () => {
      const tabs = await twoTabs(false)
      await tabs.one.close()
      expect(await tabs.at.store.remove(tabs.article)).toBe(true)
      expect(await press(tabs)).toBe(true)
      expect(tabs.two.status).toEqual({ kind: 'saved' })
      typed(tabs.two, 'and more')
      await tick(5_000)
      expect(tabs.two.notice).toBeNull()
      expect(inRows(tabs.ada)).toEqual([['written here', 'and more']])
      expect(await onDevice(tabs)).toEqual([['written here', 'and more']])
    })

    it('and the account has not answered the other tab yet: one draft, with the words of this one', async () => {
      const tabs = await twoTabs(false, false)
      tabs.ada.mode = 'hang'
      void tabs.one.addToAccount({ forAccount: 'uA' })
      await tick(1_000)
      tabs.ada.mode = 'ok'
      typed(tabs.two, 'typed there')
      expect(await press(tabs)).toBe(true)
      expect(tabs.two.notice).toBeNull()
      const words = ['written here', 'typed there']
      expect(inRows(tabs.ada)).toEqual([words])
      tabs.ada.release()
      await tick(10_000)
      expect(inRows(tabs.ada)).toEqual([words])
      expect(await onDevice(tabs)).toEqual([words])
    })
  })

  describe('the draft it was added as is published', () => {
    const published = (ada: FakeAccount) =>
      [...ada.rows.values()].filter((r) => r.published)

    it.each([
      ['here', true],
      ['on another device', false],
    ])('%s, with these words: the page shows the article', async (_, here) => {
      const tabs = await twoTabs(false)
      await tabs.one.close()
      tabs.ada.publish('a00001')
      const article = tabs.ada.row('a00001')
      if (here) {
        rememberPublished(tabs.article, 'a00001', tabs.at.storage)
        await tabs.at.store.remove(tabs.article)
      }
      // The press goes no further: there is nothing to publish.
      expect(await press(tabs)).toBe(!here)
      expect(tabs.two.status).toEqual({ kind: 'locked' })
      expect(tabs.two.serverId).toBe('a00001')
      expect(tabs.two.notice).toBeNull()
      expect([...tabs.ada.rows.values()]).toEqual([article])
      if (here) expect(await onDevice(tabs)).toEqual([])
    })

    it('here, with these words, and the store refuses: nothing of the draft is left on this device', async () => {
      const tabs = await twoTabs(false, false)
      await tabs.one.close()
      const { ada, at, article } = tabs
      ada.mode = 'drop'
      void ada.save({
        localId: article,
        id: null,
        baseUpdatedAt: null,
        clientId: article,
        title: 'Letters',
        content: doc('written here'),
        forAccount: 'uA',
      })
      ada.mode = 'ok'
      ada.publish('a00001')
      rememberPublished(article, 'a00001', at.storage)
      at.store.write = async () => failed
      expect(await press(tabs)).toBe(false)
      expect(tabs.two.status).toEqual({ kind: 'locked' })
      expect(await onDevice(tabs)).toEqual([])
    })

    it.each([
      ['here', true],
      ['on another device', false],
    ])(
      '%s, without words of this tab: the article stays as it is, and the page says that they are kept',
      async (_, here) => {
        const tabs = await twoTabs(true)
        await tabs.one.close()
        tabs.ada.publish('a00001')
        const article = tabs.ada.row('a00001')
        if (here) {
          rememberPublished(tabs.article, 'a00001', tabs.at.storage)
          await tabs.at.store.remove(tabs.article)
        }
        await press(tabs)
        expect(tabs.two.notice).toMatchObject({ kind: 'published-elsewhere' })
        expect(linesOf(tabs.two.editorDoc)).toEqual(tabs.words)
        expect(published(tabs.ada)).toEqual([article])
        expect(await onDevice(tabs)).toContainEqual(tabs.words)
      }
    )
  })

  describe('it was deleted: its words come back as a new draft, and the page says so', () => {
    it.each([false, true])(
      'on another device (words of this tab’s own: %s)',
      async (typedThere) => {
        const tabs = await twoTabs(typedThere)
        await tabs.one.close()
        tabs.ada.deleteRow('a00001')
        await press(tabs)
        expect(tabs.two.notice).toEqual({ kind: 'account-gone' })
        expect(inRows(tabs.ada)).toEqual([tabs.words])
        expect(await onDevice(tabs)).toEqual([tabs.words])
      }
    )

    it.each([
      ['on this browser’s desk, after it was added', true, false],
      ['on this browser’s desk, before it was added', false, false],
      ['there after it was added, and this tab typed on', true, true],
    ])('%s', async (_, add, typedThere) => {
      const tabs = await twoTabs(false, add)
      await tabs.one.close()
      if (add) tabs.ada.deleteRow('a00001')
      await removeDeleted(tabs.at.store, tabs.at.storage, {
        localId: add ? tabs.article : tabs.at.localId,
        serverId: add ? 'a00001' : null,
        ownerId: 'uA',
        ownerless: !add,
      })
      expect(await onDevice(tabs)).toEqual([])
      // Typed in the moment before the press: not stored yet.
      if (typedThere) typed(tabs.two, 'typed there')
      const words = linesOf(tabs.two.editorDoc)
      expect(await press(tabs)).toBe(true)
      expect(tabs.two.notice).toEqual({ kind: 'deleted' })
      expect(inRows(tabs.ada)).toEqual([words])
      expect(await onDevice(tabs)).toEqual([words])
    })

    it('without IndexedDB', async () => {
      const at = await holding({ idb: false })
      const ada = people.uA()
      const page = await open(at, 'uA', ada)
      await removeDeleted(at.store, at.storage, {
        localId: at.localId,
        serverId: null,
        ownerId: 'uA',
        ownerless: true,
      })
      expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
      expect(page.notice).toEqual({ kind: 'deleted' })
      expect(inRows(ada)).toEqual([['written here']])
    })
  })

  it('the draft changed in the other tab, and only the emergency place is full: nothing private is left', async () => {
    const tabs = await twoTabs(true, true, 'refused')
    typed(tabs.one, 'newer')
    await tick(5_000)
    tabs.at.storage.refuse = true
    expect(await press(tabs)).toBe(true)
    tabs.at.storage.refuse = false
    expect(emergencyCopies(tabs.at.storage)).toEqual([])
    expect(await onDevice({ ...tabs, at: await nextPage(tabs.at) })).toEqual(
      expect.arrayContaining([NEWER, tabs.words])
    )
    expect(await tabs.at.store.list()).toHaveLength(2)
  })

  it('she closes the page before the press is stored anywhere: her words are there once, still hers alone', async () => {
    const tabs = await twoTabs(true, true, 'refused')
    typed(tabs.one, 'newer')
    await tick(5_000)
    await tabs.one.close()
    tabs.at.storage.refuse = true
    void tabs.two.addToAccount({ forAccount: 'uA' })
    await tabs.two.close()
    await tick(10_000)
    tabs.at.storage.refuse = false
    const next = await nextPage(tabs.at)
    const records = await deviceRecords(next.store, next.storage)
    const having = (words: string[]) =>
      records.filter((r) => linesOf(r.doc).join() === words.join())
    expect(records).toHaveLength(2)
    expect(having(NEWER)).toHaveLength(1)
    expect(having(tabs.words).map((r) => r.localId)).toEqual([tabs.at.localId])
    expect(inRows(tabs.ada)).toEqual([NEWER])
    expect(emergencyCopies(next.storage)).toEqual([])
  })

  it('nothing happened meanwhile: no notice', async () => {
    const tabs = await twoTabs(false, false)
    expect(await press(tabs)).toBe(true)
    expect(tabs.two.notice).toBeNull()
    expect(inRows(tabs.ada)).toEqual([tabs.words])
  })

  it.each([
    ['before', 'stored'],
    ['before', 'refused'],
    ['after', 'stored'],
    ['after', 'refused'],
  ] as const)(
    'the page ends %s both versions are stored (its words: %s): the next one has each once, for her alone',
    async (when, how) => {
      const tabs = await twoTabs(true, true, how)
      typed(tabs.one, 'newer')
      await tick(5_000)
      await tabs.one.close()
      const real = tabs.at.store.keep.bind(tabs.at.store)
      tabs.at.store.keep = async (...of) => {
        if (when === 'after') await real(...of)
        return new Promise(() => {})
      }
      void tabs.two.addToAccount({ forAccount: 'uA' })
      await tick(1_000)
      const next = await nextPage(tabs.at)
      const records = await deviceRecords(next.store, next.storage)
      expect(records.map((r) => linesOf(r.doc))).toEqual(
        expect.arrayContaining([NEWER, tabs.words])
      )
      expect(records).toHaveLength(2)
      expect(inRows(tabs.ada)).toEqual([NEWER])
      expect(deskDrafts([], records, 'uB')).toEqual([])
      expect(deskDrafts([], records, null)).toEqual([])
    }
  )
})

describe('the emergency places', () => {
  it('it never takes the first one, which pages of an earlier version write over', async () => {
    const at = await holding()
    const page = await open(at, 'uA')
    typed(page, 'later')
    page.pageHidden()
    expect(at.storage.getItem(EMERGENCY_KEY)).toBeNull()
    expect(
      at.storage.getItem(`${OWN_EMERGENCY_KEY}${at.localId}`)
    ).not.toBeNull()
  })

  it('with every place of its own in use the words are refused, the page says so, and the others stay', async () => {
    const at = await holding()
    const guest = (n: number): DraftRecord => ({
      ...privateDraft(newLocalId(), `guest ${n}`),
      ownerId: null,
    })
    for (let n = 0; n <= 8; n++)
      expect(emergencyWrite(guest(n), at.storage)).toBe('written')
    const before = emergencyCopies(at.storage).map((r) => r.localId)
    expect(before).toHaveLength(9)

    vi.spyOn(at.store, 'write').mockResolvedValue(failed)
    const page = await open(at, 'uA')
    typed(page, 'later')
    await tick(5_000)
    expect(page.status).toMatchObject({ kind: 'not-saved' })
    expect(page.needsLeaveGuard).toBe(true)
    expect(shows(page, 'later')).toBe(true)
    expect(emergencyCopies(at.storage).map((r) => r.localId)).toEqual(before)
  })

  it('the first place is free and its own are not: refused all the same', async () => {
    const at = await holding()
    for (let n = 0; n < 8; n++) {
      const id = newLocalId()
      at.storage.setItem(
        `${OWN_EMERGENCY_KEY}${id}`,
        JSON.stringify({ ...privateDraft(id), ownerId: null })
      )
    }
    const held = (await at.store.get(at.localId))!
    expect(emergencyWrite({ ...held, rev: 9 }, at.storage)).toBe('refused')
    expect(at.storage.getItem(EMERGENCY_KEY)).toBeNull()
  })
})

describe('deleting it on the desk', () => {
  const rowOf = async (at: Browser) =>
    deskDrafts([], await deviceRecords(at.store, at.storage), 'uA')[0]!

  it('takes it away, with its emergency place', async () => {
    const at = await holding()
    const page = await open(at, 'uA')
    typed(page, 'later')
    page.pageHidden()
    await page.close()
    const row = await rowOf(at)
    await removeDeleted(at.store, at.storage, { ...row, ownerId: 'uB' })
    expect(await at.store.list()).toHaveLength(1)
    await removeDeleted(at.store, at.storage, row)
    expect(await deviceRecords(at.store, at.storage)).toEqual([])
    expect(await (await nextPage(at)).store.list()).toEqual([])
  })

  it('one that another tab added meanwhile stays in the account and here', async () => {
    const at = await holding()
    const row = await rowOf(at)
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await removeDeleted(at.store, at.storage, row)
    await added(at, ada, 'written here')
  })
})

describe('the draft it was added as takes its place', () => {
  const added = (over: Partial<DraftRecord> = {}): DraftRecord => ({
    ...held,
    localId: draftIdOf(held.localId),
    ...over,
  })
  const held = privateDraft(privateIdOf(newLocalId()))

  it('also once the account has answered, and nothing says what it was', () => {
    expect(tookThePlaceOf(added({ wasPrivate: true }), held)).toBe(true)
    expect(tookThePlaceOf(added({ serverId: 'a00001' }), held)).toBe(true)
  })

  it.each([
    ['another writer’s', added({ ownerId: 'uB' })],
    ['one that nobody has', added({ ownerId: null })],
    ['another draft', added({ localId: newLocalId() })],
    ['one without these words', added({ rev: 4, doc: doc('other words') })],
    ['the private one itself', held],
  ])('not %s', (_, draft) => {
    expect(tookThePlaceOf(draft, held)).toBe(false)
  })
})

describe('its address', () => {
  it('with nothing under it: not here, and typing makes nothing', async () => {
    const at = { ...(await holding()), localId: privateIdOf(newLocalId()) }
    const before = await at.store.list()
    for (const who of ['uA', 'uB', null] as const) {
      const page = await open(at, who)
      expect(page.status).toEqual({ kind: 'gone' })
      page.change({ title: 'New', doc: doc('typed') })
      page.pageHidden()
      await page.close()
    }
    expect(await at.store.list()).toEqual(before)
    expect(emergencyCopies(at.storage)).toEqual([])
  })

  it('once it was added: the draft it is now', async () => {
    const at = await holding()
    const ada = people.uA()
    const page = await open(at, 'uA', ada)
    expect(await page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await page.close()
    const again = await open(at, 'uA', ada)
    expect(again.localId).toBe(draftIdOf(at.localId))
    expect(again.serverId).toBe('a00001')
    await again.close()
  })

  it('once it was published here: its article', async () => {
    const at = { ...(await holding()), localId: privateIdOf(newLocalId()) }
    rememberPublished(draftIdOf(at.localId), 'a00009', at.storage)
    const page = await open(at, 'uA')
    expect(page.serverId).toBe('a00009')
    expect(page.loading).toBe(true)
  })
})

describe('this version makes none', () => {
  it('a guest’s draft that a signed-in writer changes stays as it is today', async () => {
    const storage = new MemoryStorage()
    const made = await freshStore(storage)
    const at = { ...made, storage, localId: newLocalId() }
    await putStored(at.idb, {
      ...privateDraft(at.localId, 'a guest’s'),
      ownerId: null,
    })
    const page = await open(at, 'uA')
    typed(page, 'later')
    await tick(60_000)
    const records = await deviceRecords(at.store, storage)
    expect(records.map((r) => r.localId)).toEqual([at.localId])
    expect(records[0]!.ownerId).toBeNull()
    expect(page.status).toEqual({ kind: 'device' })
  })
})
