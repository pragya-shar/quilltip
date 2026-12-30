/**
 * A Publish kept over a sign-in: from that press on, what is written in the
 * draft is the writer's who pressed, also while their account has not
 * answered, and for good when its answer is lost. On a shared browser nobody
 * else is shown those words: not on the desk, not at the draft's address,
 * not on the same page, and "Add to your account" is not offered for them.
 * The sign-out warning counts them. Nothing is sent again without a press.
 */
import type { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WrongAccountError } from '../../lib/drafts/accountErrors'
import {
  emergencyCopies,
  openDeviceStore,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { deskDrafts } from '../../lib/drafts/desk'
import { documentWords } from '../../lib/drafts/documentText'
import {
  clearSyncedRecords,
  deviceRecords,
  removeDeleted,
  unsyncedRecordsOf,
} from '../../lib/drafts/maintenance'
import {
  newLocalId,
  parseRecord,
  visibleTo,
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

/** This browser: its two stores. */
type Browser = {
  store: DeviceStore
  storage: MemoryStorage
  idb: IDBFactory | null
  localId: string
}
type Page = Browser & { page: DraftSession; ada: FakeAccount }
const people = {
  uA: () => new FakeAccount('uA'),
  uB: () => new FakeAccount('uB', 501),
}
type Person = keyof typeof people

const open = (
  { store, storage, localId }: Browser,
  who: Person | null,
  account = who ? people[who]() : null
) =>
  DraftSession.open(
    { store, storage, userId: who, account },
    { kind: 'local', localId }
  )

/** Written signed out, then signed in as Ada: her kept Publish goes on. */
async function pressed(
  answer: FakeAccount['mode'],
  { idb = true }: { idb?: boolean } = {}
): Promise<Page & { press: Promise<boolean> }> {
  const storage = new MemoryStorage()
  const made = idb
    ? await freshStore(storage)
    : { store: await openDeviceStore({ indexedDB: null, storage }), idb: null }
  const browser = { ...made, storage, localId: newLocalId() }
  const page = await open(browser, null)
  page.change({ title: 'Letters', doc: doc('written signed out') })
  await tick(1_000)
  const ada = people.uA()
  ada.mode = answer
  page.setAccount('uA', ada)
  const press = page.addToAccount({ forAccount: 'uA' })
  await settle()
  return { ...browser, page, ada, press }
}

const typed = (page: DraftSession, word: string) =>
  page.change({
    doc: doc(...documentWords(page.editorDoc).split('\n'), word),
  })
const says = (record: { doc: DraftRecord['doc'] }, word: string) =>
  documentWords(record.doc).includes(word)

/** Every way on which `who` could be shown `word` from this browser. */
async function shownTo(
  browser: Browser,
  who: Person | null,
  word: string
): Promise<string[]> {
  const { store, storage } = browser
  const ways: string[] = []
  const records = await deviceRecords(store, storage)
  const its = [...records, ...emergencyCopies(storage)].filter((r) =>
    says(r, word)
  )
  if (its.some((r) => visibleTo(r, who))) ways.push('kept here for them')
  const rows = deskDrafts([], records, who)
  const listed = records.filter((r) => says(r, word))
  const row = rows.find((r) => listed.some((i) => i.localId === r.localId))
  if (row) ways.push('desk')
  if (row?.ownerless) ways.push('offered to add')
  for (const { localId } of its) {
    const at = await open({ ...browser, localId }, who)
    if (!at.foreign && says({ doc: at.editorDoc }, word)) ways.push('address')
    await at.close()
  }
  return [...new Set(ways)]
}

/** Ada's words are hers alone, and the sign-out warning counts them. */
async function onlyAdas(browser: Browser, word: string) {
  expect(await shownTo(browser, 'uB', word)).toEqual([])
  expect(await shownTo(browser, null, word)).toEqual([])
  expect(await shownTo(browser, 'uA', word)).toEqual([
    'kept here for them',
    'desk',
    'offered to add',
    'address',
  ])
  const waiting = await unsyncedRecordsOf(browser.store, 'uA', browser.storage)
  expect(waiting.some((r) => says(r, word))).toBe(true)
  // Signing out takes nothing of it away.
  await clearSyncedRecords(browser.store, browser.storage)
  expect(await shownTo(browser, 'uA', word)).toContain('desk')
}

/** Another page of this browser: it opens the store again. */
const nextPage = async (browser: Browser): Promise<Browser> => ({
  ...browser,
  store: await openDeviceStore({
    indexedDB: browser.idb,
    storage: browser.storage,
  }),
})

describe('the account has not answered', () => {
  it.each([
    ['the word reached the device store', 5_000],
    ['the page went before the store had it', 0],
  ])('the page is killed: %s', async (_, wait) => {
    const at = await pressed('hang')
    typed(at.page, 'private')
    if (wait) await tick(wait)
    else at.page.pageHidden()
    await onlyAdas(await nextPage(at), 'private')
  })

  it.each([
    ['lost on its way', 'drop'],
    ['never given', 'hang'],
  ] as const)('the answer is %s', async (_, mode) => {
    const at = await pressed(mode)
    typed(at.page, 'private')
    await tick(40_000)
    expect(await at.press).toBe(false)
    typed(at.page, 'later')
    await tick(1_000)
    await onlyAdas(at, 'private')
    await onlyAdas(at, 'later')
  })

  it('she signs out while it is out: the page says that she is signed out, and a late yes changes nothing', async () => {
    const at = await pressed('hang')
    typed(at.page, 'private')
    await tick(5_000)
    at.page.setAccount(null, null)
    expect(at.page.ownerSignedOut).toBe(true)
    expect(at.page.foreign).toBe(true)
    at.ada.release()
    await tick(60_000)
    expect(at.page.ownerSignedOut).toBe(true)
    await onlyAdas(at, 'private')
  })

  it('the next account signs in on the same page: nothing of it is shown, added or sent', async () => {
    const at = await pressed('hang')
    typed(at.page, 'private')
    await tick(5_000)
    const ben = people.uB()
    at.page.setAccount('uB', ben)
    expect(at.page.foreign).toBe(true)
    expect(at.page.keptForAnother).toBe(true)
    expect(await at.page.addToAccount({ forAccount: 'uB' })).toBe(false)
    await at.page.addToAccount()
    void at.page.saveNow()
    at.ada.release()
    await tick(60_000)
    expect(ben.calls).toEqual([])
    expect(at.page.foreign).toBe(true)
    await onlyAdas(at, 'private')

    // Ada again, on this page: her words, and her press adds them.
    at.ada.mode = 'ok'
    at.page.setAccount('uA', at.ada)
    expect(at.page.foreign).toBe(false)
    expect(says({ doc: at.page.editorDoc }, 'private')).toBe(true)
    expect(await at.page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(1_000)
    expect(at.ada.creates).toBe(1)
    expect(
      [...at.ada.rows.values()].some((r) => says({ doc: r.content }, 'private'))
    ).toBe(true)
  })

  it('without IndexedDB, in the emergency copy alone', async () => {
    const at = await pressed('hang', { idb: false })
    typed(at.page, 'private')
    await tick(5_000)
    expect(at.store.kind).toBe('emergency')
    await onlyAdas(await nextPage(at), 'private')
  })

  it('the device store starts to refuse: the emergency copy is hers', async () => {
    const at = await pressed('hang')
    const failed = { ok: false, reason: 'failed', error: new Error() } as const
    const write = vi.spyOn(at.store, 'write').mockResolvedValue(failed)
    typed(at.page, 'private')
    await tick(5_000)
    expect(emergencyCopies(at.storage)[0]).toMatchObject({ ownerId: 'uA' })
    write.mockRestore()
    await onlyAdas(at, 'private')
    await onlyAdas(await nextPage(at), 'private')
  })

  it('every place refuses: the words are only on her page, and not for the next account', async () => {
    const at = await pressed('hang')
    const failed = { ok: false, reason: 'failed', error: new Error() } as const
    vi.spyOn(at.store, 'write').mockResolvedValue(failed)
    at.storage.refuse = true
    typed(at.page, 'private')
    await tick(5_000)
    expect(at.page.status).toEqual({ kind: 'not-saved' })
    expect(says({ doc: at.page.editorDoc }, 'private')).toBe(true)
    at.page.setAccount('uB', people.uB())
    expect(at.page.foreign).toBe(true)
    at.page.setAccount(null, null)
    expect(at.page.ownerSignedOut).toBe(true)
  })
})

describe('another tab has the draft open too, signed out', () => {
  /** Ada's page read the draft before the other tab typed in it. */
  async function twoTabs(answer: FakeAccount['mode']) {
    const storage = new MemoryStorage()
    const browser = {
      ...(await freshStore(storage)),
      storage,
      localId: newLocalId(),
    }
    const page = await open(browser, null)
    page.change({ title: 'Letters', doc: doc('written signed out') })
    await tick(1_000)
    const other = await open(browser, null)
    const ada = people.uA()
    ada.mode = answer
    return { ...browser, page, other, ada }
  }

  it('it typed before the press: its words stay without an owner, and a word of hers typed before the device heard the answer is hers alone', async () => {
    const at = await twoTabs('hang')
    typed(at.other, 'theirs')
    await tick(1_000)
    at.page.setAccount('uA', at.ada)
    const press = at.page.addToAccount({ forAccount: 'uA' })
    await settle()
    typed(at.page, 'private')
    at.ada.mode = 'ok'
    at.ada.release()
    await press
    await tick(60_000)

    expect(await shownTo(at, 'uB', 'private')).toEqual([])
    expect(await shownTo(at, null, 'private')).toEqual([])
    expect(says({ doc: at.page.editorDoc }, 'private')).toBe(true)
    // The other tab's words are nobody's, as they were.
    expect(await shownTo(at, null, 'theirs')).toContain('desk')
    expect(emergencyCopies(at.storage)).toEqual([])
    await at.other.close()
  })

  it('her page then shows its words: what she types on them is hers', async () => {
    const at = await twoTabs('hang')
    typed(at.other, 'theirs')
    await tick(1_000)
    at.page.setAccount('uA', at.ada)
    const press = at.page.addToAccount({ forAccount: 'uA' })
    await settle()
    at.ada.mode = 'ok'
    at.ada.release()
    expect(await press).toBe(false)
    await tick(60_000)
    expect(says({ doc: at.page.editorDoc }, 'theirs')).toBe(true)
    expect(await shownTo(at, null, 'theirs')).toContain('desk')
    expect(emergencyCopies(at.storage)).toEqual([])

    typed(at.page, 'private')
    await tick(1_000)
    await onlyAdas(at, 'private')
    await at.other.close()
  })

  it('a sentence that she chooses on those words goes on a draft of hers', async () => {
    const at = await twoTabs('hang')
    typed(at.other, 'theirs')
    await tick(1_000)
    at.page.setAccount('uA', at.ada)
    const press = at.page.addToAccount({ forAccount: 'uA' })
    await settle()
    at.ada.mode = 'ok'
    at.ada.release()
    expect(await press).toBe(false)
    await tick(60_000)
    const before = await at.store.get(at.localId)
    expect(before).toMatchObject({ ownerId: null, shareLine: null })

    at.page.setShareLine({ text: 'written signed out' })
    await tick(1_000)
    // The draft without an owner stays as it was, for whoever wrote it.
    expect(await at.store.get(at.localId)).toEqual(before)
    expect(await at.store.get(at.page.localId)).toMatchObject({
      ownerId: 'uA',
      shareLine: { text: 'written signed out' },
    })
    expect(await shownTo(at, 'uB', 'theirs')).toContain('desk')
    await at.other.close()
  })

  it('her words become a draft beside its words while the account is silent: that draft waits for her press too', async () => {
    const at = await twoTabs('hang')
    typed(at.other, 'theirs')
    await tick(1_000)
    at.page.setAccount('uA', at.ada)
    const press = at.page.addToAccount({ forAccount: 'uA' })
    await settle()
    typed(at.page, 'private')
    await tick(40_000)
    expect(await press).toBe(false)
    expect(at.page.localId).not.toBe(at.localId)
    expect(at.page.record).toMatchObject({ ownerId: 'uA', askedToAdd: true })
    const sent = at.ada.calls.length
    at.ada.mode = 'ok'
    typed(at.page, 'later')
    await tick(60_000)
    expect(at.ada.calls).toHaveLength(sent)
    await onlyAdas(at, 'later')
    expect(await shownTo(at, null, 'theirs')).toContain('desk')
    await at.other.close()
  })

  it('it types after the press: its words are a draft of their own without an owner, and her press goes on', async () => {
    const at = await twoTabs('hang')
    at.page.setAccount('uA', at.ada)
    const press = at.page.addToAccount({ forAccount: 'uA' })
    await settle()
    typed(at.other, 'theirs')
    typed(at.page, 'private')
    await tick(1_000)
    at.ada.mode = 'ok'
    at.ada.release()
    expect(await press).toBe(true)
    await tick(60_000)

    expect(at.ada.creates).toBe(1)
    const [row] = [...at.ada.rows.values()]
    expect(says({ doc: row!.content }, 'private')).toBe(true)
    expect(says({ doc: row!.content }, 'theirs')).toBe(false)
    expect(await shownTo(at, null, 'theirs')).toContain('desk')
    expect(await shownTo(at, null, 'private')).toEqual([])
    expect(await shownTo(at, 'uB', 'private')).toEqual([])
    expect(at.other.record).toMatchObject({ ownerId: null })
    await at.other.close()
  })
})

describe('the server says that another account is signed in', () => {
  it('nothing is sent, her words stay on the page, which says where they go', async () => {
    const ben = people.uB()
    const storage = new MemoryStorage()
    const browser = {
      ...(await freshStore(storage)),
      storage,
      localId: newLocalId(),
    }
    const page = await open(browser, null)
    page.change({ title: 'Letters', doc: doc('written signed out') })
    await tick(1_000)
    const at = { ...browser, page, ada: people.uA() }
    // The page is Ada's; the connection names Ben by now.
    page.setAccount('uA', ben)
    const press = page.addToAccount({ forAccount: 'uA' })
    typed(page, 'private')
    expect(await press).toBe(false)
    await tick(60_000)
    expect(ben.rows.size).toBe(0)
    expect(ben.calls).toHaveLength(1)
    expect(at.page.foreign).toBe(false)
    expect(at.page.refusedForAnother).toBe(true)
    expect(says({ doc: at.page.editorDoc }, 'private')).toBe(true)

    // The page loads as the other account: it says that the draft is kept.
    const next = await nextPage(at)
    const asBen = await open(next, 'uB')
    expect(asBen.foreign).toBe(true)
    expect(asBen.keptForAnother).toBe(true)
    await asBen.close()
    await onlyAdas(next, 'private')

    // Ada signs in again and presses.
    const back = await open(next, 'uA', at.ada)
    at.ada.mode = 'ok'
    expect(back.refusedForAnother).toBe(false)
    expect(back.keptForAnother).toBe(false)
    expect(await back.addToAccount({ forAccount: 'uA' })).toBe(true)
    expect(
      [...at.ada.rows.values()].some((r) => says({ doc: r.content }, 'private'))
    ).toBe(true)
  })
})

describe('until her account answers', () => {
  /** The account has the draft: this page's words go there with no press. */
  async function sendsItself(page: DraftSession, ada: FakeAccount) {
    expect(page.record.askedToAdd).toBeUndefined()
    const [id] = [...ada.rows.keys()]
    expect(page.serverId).toBe(id)
    await page.applyAccountRow(await ada.readRow(id!))
    await tick(60_000)
    expect(page.status).toEqual({ kind: 'saved' })
    expect(
      [...ada.rows.values()].map((r) => says({ doc: r.content }, 'private'))
    ).toEqual([true])
  }

  it('nothing is sent again without a press: not by typing, not on the next page, not by the desk', async () => {
    const at = await pressed('drop')
    await tick(40_000)
    const sent = at.ada.calls.length
    typed(at.page, 'private')
    await tick(60_000)
    await at.page.close()
    at.ada.mode = 'ok'
    const again = await open(at, 'uA', at.ada)
    typed(again, 'later')
    await tick(60_000)
    await again.close()
    await sendWaitingDrafts({
      store: at.store,
      userId: 'uA',
      account: at.ada,
      readRow: at.ada.readRow,
      open: new Set(),
      storage: at.storage,
    })
    expect(at.ada.calls).toHaveLength(sent)
    await onlyAdas(at, 'later')
  })

  it('the mark stays through a timeout, a sign-out and a second page, and goes with the answer', async () => {
    const at = await pressed('hang')
    const mark = async () => (await at.store.get(at.localId))?.askedToAdd
    expect(await mark()).toBe(true)
    await tick(40_000)
    expect(await mark()).toBe(true)
    at.page.setAccount(null, null)
    await tick(1_000)
    at.page.setAccount('uA', at.ada)
    typed(at.page, 'private')
    await tick(1_000)
    expect(await mark()).toBe(true)
    at.ada.mode = 'ok'
    expect(await at.page.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(1_000)
    expect(await mark()).toBeUndefined()
    expect(at.page.record.askedToAdd).toBeUndefined()
    expect(await at.store.get(at.localId)).toMatchObject({
      ownerId: 'uA',
      serverId: [...at.ada.rows.keys()][0],
    })
  })

  it('no answer, and she presses again on the same page: it is asked anew, and added once', async () => {
    const at = await pressed('hang')
    await tick(40_000)
    expect(await at.press).toBe(false)
    at.ada.mode = 'ok'
    const again = at.page.addToAccount({ forAccount: 'uA' })
    await tick(1_000)
    expect(at.ada.calls).toHaveLength(2)
    expect(await again).toBe(true)
    // The first request is answered after all.
    at.ada.release()
    await tick(60_000)
    expect(at.ada.creates).toBe(1)
    expect(at.page.record.askedToAdd).toBeUndefined()
  })

  it('a second tab of hers does not bring the mark back once the account has answered', async () => {
    const at = await pressed('hang')
    const second = await open(at, 'uA', at.ada)
    expect(second.record.askedToAdd).toBe(true)
    at.ada.mode = 'ok'
    at.ada.release()
    expect(await at.press).toBe(true)
    typed(second, 'private')
    await tick(60_000)
    const all = (await at.store.list()).filter((r) => says(r, 'private'))
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ ownerId: 'uA' })
    expect(all[0]!.askedToAdd).toBeUndefined()
    expect(await shownTo(at, 'uB', 'private')).toEqual([])
    await sendsItself(second, at.ada)
    await second.close()
  })

  it('her press in that second tab was refused before the account answered the first: it sends her words again all the same', async () => {
    const at = await pressed('hang')
    const second = await open(at, 'uA', at.ada)
    vi.spyOn(at.ada, 'save').mockRejectedValueOnce(new WrongAccountError())
    expect(await second.addToAccount({ forAccount: 'uA' })).toBe(false)
    expect(second.refusedForAnother).toBe(true)
    at.ada.mode = 'ok'
    at.ada.release()
    expect(await at.press).toBe(true)
    typed(second, 'private')
    await tick(1_000)
    expect(second.refusedForAnother).toBe(false)
    await sendsItself(second, at.ada)
    await second.close()
  })

  it('her desk can delete it, and another account’s desk row does not', async () => {
    const at = await pressed('drop')
    typed(at.page, 'private')
    await tick(40_000)
    await at.page.close()
    const row = deskDrafts([], await at.store.list(), 'uA')[0]!
    expect(row).toMatchObject({ ownerless: true, offered: true })
    await removeDeleted(at.store, at.storage, {
      ...row,
      ownerId: 'uB',
    })
    expect(await at.store.list()).toHaveLength(1)
    await removeDeleted(at.store, at.storage, row)
    expect(await at.store.list()).toEqual([])
    expect(emergencyCopies(at.storage)).toEqual([])
  })
})

/**
 * The press gives the draft to its writer, also when no word follows it (an
 * import, a draft written before): the revision stays, and only whose it is
 * changes. That has to reach this device by itself.
 */
describe('the press alone, with no word after it', () => {
  /** Written signed out; the device store has not been asked yet. */
  async function written() {
    const storage = new MemoryStorage()
    const browser = {
      ...(await freshStore(storage)),
      storage,
      localId: newLocalId(),
    }
    const page = await open(browser, null)
    page.change({ title: 'Letters', doc: doc('written signed out') })
    return { ...browser, page }
  }
  const press = (page: DraftSession, ada: FakeAccount) => {
    page.setAccount('uA', ada)
    return page.addToAccount({ forAccount: 'uA' })
  }
  /** Holds back what the store answers to its next `name`, until `go`. */
  function holdBack(
    store: DeviceStore,
    name: 'write' | 'keep',
    answer?: unknown
  ) {
    let go!: () => void
    const gate = new Promise<void>((resolve) => (go = resolve))
    const real = store[name].bind(store) as (...a: unknown[]) => unknown
    vi.spyOn(store, name).mockImplementationOnce((async (
      ...args: unknown[]
    ) => {
      const said = answer ?? (await real(...args))
      await gate
      return said
    }) as never)
    return go
  }
  const failed = { ok: false, reason: 'failed', error: new Error() } as const
  const answers = {
    'does not come in time': () => {
      const ada = people.uA()
      ada.mode = 'hang'
      return ada
    },
    'is a refusal': () => {
      const ada = people.uA()
      ada.mode = 'refuse'
      return ada
    },
    'names another account': () => people.uB(),
  }
  const each = Object.entries(answers)

  it.each(each)(
    'another page had stored this page’s emergency copy, and the answer %s',
    async (_, account) => {
      const at = await written()
      at.page.pageHidden()
      // That page moves the copy into the store; this one has not heard it.
      const next = await nextPage(at)
      expect(await at.store.get(at.localId)).toMatchObject({ ownerId: null })
      const ada = account()
      const done = press(at.page, ada)
      await tick(40_000)
      expect(await done).toBe(false)
      expect(at.page.record.askedToAdd).toBe(true)
      const sent = ada.calls.length
      await tick(60_000)
      expect(ada.calls).toHaveLength(sent)
      await onlyAdas(next, 'written')
      expect(emergencyCopies(at.storage)).toEqual([])
    }
  )

  it.each(each)(
    'a device write is on its way as the press comes, and the answer %s',
    async (_, account) => {
      const at = await written()
      const go = holdBack(at.store, 'write')
      await tick(1_000)
      const ada = account()
      const done = press(at.page, ada)
      await settle()
      go()
      await tick(40_000)
      expect(await done).toBe(false)
      expect(at.page.record.askedToAdd).toBe(true)
      const sent = ada.calls.length
      await tick(60_000)
      expect(ada.calls).toHaveLength(sent)
      await onlyAdas(at, 'written')
      await onlyAdas(await nextPage(at), 'written')
      expect(emergencyCopies(at.storage)).toEqual([])
    }
  )

  it('that device write is refused: the emergency copy is hers alone', async () => {
    const at = await written()
    const go = holdBack(at.store, 'write', failed)
    await tick(1_000)
    const ada = people.uA()
    ada.mode = 'hang'
    void press(at.page, ada)
    await settle()
    vi.spyOn(at.store, 'write').mockResolvedValue(failed)
    go()
    await tick(40_000)
    vi.restoreAllMocks()
    expect(await at.store.list()).toEqual([])
    await onlyAdas(at, 'written')
    await onlyAdas(await nextPage(at), 'written')
  })

  it.each([
    ['refuses', () => Promise.resolve(null)],
    [
      'has not answered as the page is killed',
      () => new Promise<null>(() => {}),
    ],
  ])(
    'the store %s: the emergency copy says that it is hers',
    async (_, update) => {
      const at = await written()
      await tick(1_000)
      expect(await at.store.get(at.localId)).toMatchObject({ ownerId: null })
      vi.spyOn(at.store, 'update').mockImplementation(update)
      const ada = people.uA()
      ada.mode = 'hang'
      void press(at.page, ada)
      await tick(5_000)
      vi.restoreAllMocks()
      // Beside the stored one, which says nobody's; then moved into it.
      await onlyAdas(at, 'written')
      const next = await nextPage(at)
      expect(await next.store.get(at.localId)).toMatchObject({
        ownerId: 'uA',
        askedToAdd: true,
      })
      expect(emergencyCopies(at.storage)).toEqual([])
      await onlyAdas(next, 'written')
    }
  )

  it('another page had stored this page’s emergency copy, and the store refuses as the press comes: once it works again, the stored one is hers', async () => {
    const at = await written()
    at.page.pageHidden()
    await nextPage(at)
    expect(await at.store.get(at.localId)).toMatchObject({ ownerId: null })
    vi.spyOn(at.store, 'write').mockResolvedValueOnce(failed)
    vi.spyOn(at.store, 'update').mockResolvedValueOnce(null)
    const ada = people.uA()
    ada.mode = 'hang'
    void press(at.page, ada)
    await tick(60_000)
    expect(await at.store.get(at.localId)).toMatchObject({
      ownerId: 'uA',
      askedToAdd: true,
    })
    expect(emergencyCopies(at.storage)).toEqual([])
    await onlyAdas(at, 'written')
  })

  it('an emergency copy with words that the store lacks stays, and is hers', async () => {
    const at = await written()
    await tick(1_000)
    const write = vi.spyOn(at.store, 'write').mockResolvedValue(failed)
    typed(at.page, 'refused')
    await tick(5_000)
    const ada = people.uA()
    ada.mode = 'hang'
    void press(at.page, ada)
    await tick(5_000)
    write.mockRestore()
    await onlyAdas(at, 'refused')
    await onlyAdas(await nextPage(at), 'refused')
  })

  describe('the store refuses her words and holds another tab’s', () => {
    async function refusing() {
      const at = await written()
      await tick(1_000)
      const other = await open(await nextPage(at), null)
      const write = vi.spyOn(at.store, 'write').mockResolvedValue(failed)
      typed(at.page, 'private')
      typed(other, 'theirs')
      await tick(5_000)
      const ada = people.uA()
      ada.mode = 'hang'
      return { ...at, other, write, ada }
    }
    const only = async (browser: Browser) => {
      expect(await shownTo(browser, 'uB', 'private')).toEqual([])
      expect(await shownTo(browser, null, 'private')).toEqual([])
      expect(await shownTo(browser, 'uA', 'private')).not.toEqual([])
      expect(await shownTo(browser, null, 'theirs')).toContain('desk')
    }

    it('hers stay in the emergency place, and the next page keeps them beside the other tab’s: they wait for her press', async () => {
      const at = await refusing()
      void press(at.page, at.ada)
      await tick(40_000)
      at.write.mockRestore()
      await only(at)
      const next = await nextPage(at)
      await only(next)
      const hers = (await next.store.list()).filter((r) => says(r, 'private'))
      expect(hers).toMatchObject([{ ownerId: 'uA', askedToAdd: true }])
      await at.other.close()
    })

    it('the page is killed at the press, before it asks the store again', async () => {
      const at = await refusing()
      at.write
        .mockResolvedValueOnce(failed)
        .mockReturnValue(new Promise(() => {}))
      void press(at.page, at.ada)
      await settle()
      at.write.mockRestore()
      await only(await nextPage(at))
      await at.other.close()
    })
  })

  it.each([
    ['a kept Publish', true],
    ['Add', false],
  ])(
    'the page’s words are being stored as a copy when %s comes: the copy is hers',
    async (_, kept) => {
      const at = await written()
      await tick(1_000)
      const other = await open(at, null)
      typed(other, 'theirs')
      await tick(1_000)
      const go = holdBack(at.store, 'keep')
      typed(at.page, 'private')
      await tick(1_000)
      const ada = people.uA()
      ada.mode = 'hang'
      at.page.setAccount('uA', ada)
      if (kept) void at.page.addToAccount({ forAccount: 'uA' })
      else void at.page.addToAccount()
      await settle()
      go()
      await tick(40_000)
      expect(at.page.localId).not.toBe(at.localId)
      expect(at.page.record.ownerId).toBe('uA')
      expect(ada.calls.length).toBeGreaterThan(0)
      expect(emergencyCopies(at.storage)).toEqual([])
      for (const browser of [at, await nextPage(at)]) {
        expect(await shownTo(browser, 'uB', 'private')).toEqual([])
        expect(await shownTo(browser, null, 'private')).toEqual([])
        expect(await shownTo(browser, null, 'theirs')).toContain('desk')
        const hers = await unsyncedRecordsOf(
          browser.store,
          'uA',
          browser.storage
        )
        expect(hers.map((r) => says(r, 'private'))).toEqual([true])
      }
      expect(emergencyCopies(at.storage)).toEqual([])
      await other.close()
    }
  )

  it('her account answers: nothing stays in the emergency place', async () => {
    const at = await written()
    await tick(1_000)
    const ada = people.uA()
    expect(await press(at.page, ada)).toBe(true)
    await tick(1_000)
    expect(emergencyCopies(at.storage)).toEqual([])
    expect(await at.store.list()).toHaveLength(1)
    expect(await at.store.get(at.localId)).toMatchObject({ ownerId: 'uA' })
    expect((await at.store.get(at.localId))!.askedToAdd).toBeUndefined()
  })
})

describe('a draft made by an import: the whole article comes in one change', () => {
  const article = [
    'The letters came on Tuesday.',
    'Nobody had asked for them.',
    'First published at example.com.',
  ]
  const whole = [...article, 'private'].join(' ')

  // "Add to your account", and a Publish kept over the sign-in.
  it.each([
    ['Add', 'answered late', 'hang'],
    ['Add', 'answered, and the answer is lost', 'drop'],
    ['a kept Publish', 'answered late', 'hang'],
    ['a kept Publish', 'answered, and the answer is lost', 'drop'],
  ] as const)(
    '%s, %s: article and later words are hers alone, and reach her account once',
    async (press, _, mode) => {
      const storage = new MemoryStorage()
      const browser = {
        ...(await freshStore(storage)),
        storage,
        localId: newLocalId(),
      }
      const page = await open(browser, null)
      page.change({ title: 'Letters', doc: doc(...article) })
      await tick(1_000)
      const ada = people.uA()
      ada.mode = mode
      page.setAccount('uA', ada)
      if (press === 'Add') void page.addToAccount()
      else void page.addToAccount({ forAccount: 'uA' })
      await tick(5_000)
      page.change({ doc: doc(...article, 'private') })
      await tick(40_000)

      // The page goes; the next one opens this browser's stores again.
      page.pageHidden()
      const next = await nextPage(browser)
      for (const word of [article[0]!, 'private']) {
        expect(await shownTo(next, 'uB', word)).toEqual([])
        expect(await shownTo(next, null, word)).toEqual([])
      }
      const waiting = await unsyncedRecordsOf(next.store, 'uA', storage)
      expect(waiting.map((r) => documentWords(r.doc))).toEqual([whole])

      // Ada again: her press, and her account has the whole of it.
      ada.mode = 'ok'
      const back = await open(next, 'uA', ada)
      expect(documentWords(back.editorDoc)).toBe(whole)
      if (press === 'Add') await back.saveNow()
      else expect(await back.addToAccount({ forAccount: 'uA' })).toBe(true)
      await tick(60_000)
      const rows = [...ada.rows.values()]
      expect(rows.map((r) => documentWords(r.content))).toEqual([whole])
      expect(rows[0]).toMatchObject({ title: 'Letters' })
      expect(ada.creates).toBe(1)
      await back.close()
    }
  )
})

describe('a page of an earlier version', () => {
  it('drops the mark: the draft is then hers, and a page of this version sends it for nobody else', async () => {
    const at = await pressed('drop')
    typed(at.page, 'private')
    await tick(40_000)
    await at.page.close()
    // An earlier page reads what it knows and writes it back.
    const { askedToAdd: _mark, ...known } = (await at.store.get(at.localId))!
    await putStored(at.idb!, { ...known, rev: known.rev + 1 })

    const next = await nextPage(at)
    expect(await shownTo(next, 'uB', 'private')).toEqual([])
    expect(await shownTo(next, null, 'private')).toEqual([])
    const ben = people.uB()
    const desk = {
      store: next.store,
      open: new Set<string>(),
      storage: next.storage,
    }
    await sendWaitingDrafts({
      ...desk,
      userId: 'uB',
      account: ben,
      readRow: ben.readRow,
    })
    const asBen = await open(next, 'uB', ben)
    expect(await asBen.addToAccount({ forAccount: 'uB' })).toBe(false)
    await asBen.addToAccount()
    await asBen.saveNow()
    await tick(60_000)
    await asBen.close()
    expect(ben.calls).toEqual([])
    const signedOut = await open(next, null)
    await signedOut.saveNow()
    await tick(60_000)
    await signedOut.close()

    // For her it is a draft of her own: her desk sends it, with her name.
    at.ada.mode = 'ok'
    const before = at.ada.calls.length
    await sendWaitingDrafts({
      ...desk,
      userId: 'uA',
      account: at.ada,
      readRow: at.ada.readRow,
    })
    await tick(1_000)
    const sent = at.ada.calls.slice(before)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.every((call) => call.forAccount === 'uA')).toBe(true)
  })

  it('a mark that says nothing is not read: no owner, or an article already', () => {
    const base: DraftRecord = {
      localId: newLocalId(),
      serverId: null,
      ownerId: 'uA',
      title: 'Letters',
      doc: doc('words'),
      rev: 1,
      baseUpdatedAt: null,
      baseFingerprint: null,
      shareLine: null,
      savedAt: 1,
      syncedRev: null,
      askedToAdd: true,
    }
    expect(parseRecord(base)?.askedToAdd).toBe(true)
    expect(parseRecord({ ...base, ownerId: null })?.askedToAdd).toBeUndefined()
    expect(
      parseRecord({ ...base, serverId: 'a00001' })?.askedToAdd
    ).toBeUndefined()
    expect(
      parseRecord({ ...base, askedToAdd: 'yes' })?.askedToAdd
    ).toBeUndefined()
  })
})
