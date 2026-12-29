/**
 * Deferred local ownership (`DraftSession.addToAccount({ forAccount })`) and
 * continuous `forAccount` enforcement on every `pushLoop` save:
 *   1. Refused (`WRONG_ACCOUNT`) leaves draft unowned on device, zero upload,
 *      no retry loop.
 *   2. Timed out then late yes + second press via `clientId`: one draft in
 *      account (not two), all words typed meanwhile preserved.
 *   3. Reload between server yes and device write: no `unownedAccountCopy`
 *      ever written (`ownerId` + `serverId` arrive in one atomic write), next
 *      press joins the existing server draft cleanly.
 *   4. Two tabs editing while waiting: server confirmation binds owner+id on
 *      the other tab's stored version without losing its words.
 *      Typed after it (4b, 4c), tab 2's words are a draft of their own.
 *      Two accounts (4d to 4p): the first one's record here is never written
 *      on, taken or removed by the second.
 *   5. Words typed while waiting for server confirmation: preserved and pushed
 *      in the next update with `forAccount`.
 *   6. Offline by hand (`addToAccount()` without `forAccount`): stays eager as
 *      today so offline taps still sync when back online.
 *   7. Every `pushLoop` save on an owned draft carries `forAccount: ownerId`,
 *      and `WRONG_ACCOUNT` stops cleanly with no retry loop.
 *   8. `accountRefusal` and `makeAccountPort` wire `WRONG_ACCOUNT` and
 *      `forAccount` end-to-end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexError } from 'convex/values'
import type { ConvexReactClient } from 'convex/react'
import {
  DraftSession,
  SaveFaultError,
  SignedOutError,
  WrongAccountError,
  statusSentence,
  statusWords,
  type AccountPort,
  type SessionOptions,
} from '../../lib/drafts/session'
import {
  EMERGENCY_KEY,
  OWN_EMERGENCY_KEY,
  newLocalId,
  revEntry,
  unownedAccountCopy,
  type DraftRecord,
} from '../../lib/drafts/record'
import {
  clearEmergency,
  emergencyCopies,
  emergencyWrite,
  recoverEmergency,
  writeEmergency,
} from '../../lib/drafts/deviceStore'
import { removeDeleted } from '../../lib/drafts/maintenance'
import { documentWords } from '../../lib/drafts/documentText'
import { accountRefusal, makeAccountPort } from '../../hooks/write/accountPort'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}
async function tick(ms: number) {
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

async function makeSignedOutDraft(words = 'first words') {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  const localId = newLocalId()
  const session = await DraftSession.open(
    { store, storage, userId: null, account: null },
    { kind: 'local', localId }
  )
  session.change({ title: 'My draft', doc: doc(words) })
  await tick(50)
  return { store, storage, localId, session }
}

describe('addToAccount({ forAccount }) — deferred local ownership', () => {
  it('1. refused (WRONG_ACCOUNT): stays unowned on device, zero server drafts, no retry loop', async () => {
    const { store, localId, session } = await makeSignedOutDraft('private text')
    // Server is actually signed in as uB while the kept press names uA.
    const accountB = new FakeAccount('uB')
    session.setAccount('uA', accountB)

    const claimed = await session.addToAccount({ forAccount: 'uA' })
    expect(claimed).toBe(false)
    expect(session.record.ownerId).toBeNull()
    expect(session.record.serverId).toBeNull()
    expect(session.status).toEqual({ kind: 'device' })
    expect(session.wrongAccount).toBe(true)
    expect(accountB.rows.size).toBe(0)
    expect(accountB.calls).toHaveLength(1)
    expect(accountB.calls[0]!.forAccount).toBe('uA')

    const stored = await store.get(localId)
    expect(stored?.ownerId).toBeNull()
    expect(stored?.serverId).toBeNull()
    expect(unownedAccountCopy(stored!)).toBe(false)

    // No background retry loop fires later.
    await tick(60_000)
    expect(accountB.calls).toHaveLength(1)
  })

  it('2. timed out then late yes + second press: one draft in account, words typed meanwhile kept', async () => {
    const { store, storage, localId, session } =
      await makeSignedOutDraft('initial paragraph')
    const accountA = new FakeAccount('uA')
    accountA.mode = 'hang'
    session.setAccount('uA', accountA)

    const firstAttempt = session.addToAccount({ forAccount: 'uA' })
    // Advance past the 30 s save timeout before the server answers.
    await tick(31_000)
    expect(await firstAttempt).toBe(false)

    // Timed out: draft is STILL unowned on device.
    expect(session.record.ownerId).toBeNull()
    expect(session.record.serverId).toBeNull()
    expect(session.status).toEqual({ kind: 'device' })

    // Now the first create actually succeeds late on the server!
    accountA.mode = 'ok'
    accountA.release()
    await settle()
    expect(accountA.creates).toBe(1)
    // Late answer after timeout must NOT silently flip local ownership.
    expect(session.record.ownerId).toBeNull()
    expect(session.record.serverId).toBeNull()

    // Writer types more words while the draft is still on this device.
    session.change({ doc: doc('initial paragraph', 'typed after timeout') })
    await tick(50)
    expect(session.record.ownerId).toBeNull()

    // Second press sends the same clientId: gets the existing draft back
    // (created: false), writes ownerId + serverId atomically, then pushes the
    // newly typed words onto that ONE draft.
    const secondAttempt = await session.addToAccount({ forAccount: 'uA' })
    await settle()
    expect(secondAttempt).toBe(true)
    expect(accountA.creates).toBe(1)
    expect(accountA.rows.size).toBe(1)
    const [row] = [...accountA.rows.values()]
    expect(row!.authorId).toBe('uA')
    expect(documentWords(row!.content)).toContain('typed after timeout')
    expect(session.record.ownerId).toBe('uA')
    expect(session.record.serverId).toBe(row!.id)
    expect(session.status.kind).toBe('saved')

    const stored = await store.get(localId)
    expect(stored?.ownerId).toBe('uA')
    expect(stored?.serverId).toBe(row!.id)
    expect(storage).toBeTruthy()
  })

  it('3. reload between server yes and device write: ownerId and serverId are written atomically, zero unownedAccountCopy', async () => {
    const { store, storage, localId, session } =
      await makeSignedOutDraft('before reload')
    const accountA = new FakeAccount('uA')
    // Server applies the create, then the browser reloads before the response
    // reaches the device store.
    accountA.mode = 'drop'
    session.setAccount('uA', accountA)

    const attempt = session.addToAccount({ forAccount: 'uA' })
    await tick(31_000)
    expect(await attempt).toBe(false)
    await session.close()

    // Account already holds the draft; device still has ownerId: null and
    // serverId: null (never an unownedAccountCopy).
    expect(accountA.creates).toBe(1)
    const beforeReopen = await store.get(localId)
    expect(beforeReopen?.ownerId).toBeNull()
    expect(beforeReopen?.serverId).toBeNull()
    expect(unownedAccountCopy(beforeReopen!)).toBe(false)

    // Spy on every store write/update to prove no intermediate record ever has
    // serverId !== null with ownerId === null.
    const seenRecords: DraftRecord[] = []
    const origUpdate = store.update.bind(store)
    store.update = async (id, fn) => {
      const res = await origUpdate(id, (stored) => {
        const next = fn(stored)
        if (next) seenRecords.push(structuredClone(next))
        return next
      })
      return res
    }

    // Reopen after reload and run addToAccount({ forAccount: 'uA' }) again.
    accountA.mode = 'ok'
    const reopened = await DraftSession.open(
      { store, storage, userId: 'uA', account: accountA },
      { kind: 'local', localId }
    )
    expect(reopened.record.ownerId).toBeNull()
    expect(reopened.record.serverId).toBeNull()
    expect(await reopened.addToAccount({ forAccount: 'uA' })).toBe(true)
    await settle()

    // Still only ONE draft in accountA, and every stored snapshot obeyed the
    // invariant `!unownedAccountCopy(record)`.
    expect(accountA.creates).toBe(1)
    expect(accountA.rows.size).toBe(1)
    expect(seenRecords.some((r) => unownedAccountCopy(r))).toBe(false)
    const finalStored = await store.get(localId)
    expect(finalStored?.ownerId).toBe('uA')
    expect(finalStored?.serverId).toBe([...accountA.rows.keys()][0])
  })

  it('4. two tabs: tab 2 edits the unowned draft while tab 1 waits: the account gets what was pressed, the draft keeps every word without an owner, and the next press adds them to the same article', async () => {
    const {
      store,
      storage,
      localId,
      session: tab1,
    } = await makeSignedOutDraft('from tab one')
    const tab2 = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'local', localId }
    )

    const accountA = new FakeAccount('uA')
    accountA.mode = 'hang'
    tab1.setAccount('uA', accountA)

    const claiming = tab1.addToAccount({ forAccount: 'uA' })
    await settle()
    expect(accountA.calls).toHaveLength(1)
    expect(tab1.record.ownerId).toBeNull()

    // While tab 1 waits on the server, tab 2 writes newer words to the same
    // device record (still unowned).
    tab2.change({ doc: doc('from tab one', 'added in tab two') })
    await tick(50)
    expect((await store.get(localId))?.ownerId).toBeNull()

    // Server confirms tab 1's create.
    accountA.mode = 'ok'
    accountA.release()
    expect(await claiming).toBe(false)

    const both = 'from tab one added in tab two'
    await tick(60_000)
    expect(await store.get(localId)).toMatchObject({
      ownerId: null,
      serverId: null,
      syncedRev: null,
    })
    expect(documentWords((await store.get(localId))!.doc)).toBe(both)
    expect(accountA.calls).toHaveLength(1)
    expect([...accountA.rows.values()].map((r) => r.content)).toEqual([
      doc('from tab one'),
    ])
    // Tab 1 shows them, and says that they are on this device only.
    expect(documentWords(tab1.editorDoc)).toBe(both)
    expect(tab1.status).toEqual({ kind: 'device' })

    expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
    await tick(60_000)
    const [row] = [...accountA.rows.values()]
    expect(accountA.rows.size).toBe(1)
    expect(documentWords(row!.content)).toBe(both)
    expect(await store.get(localId)).toMatchObject({
      ownerId: 'uA',
      serverId: row!.id,
    })
    expect(await store.list()).toHaveLength(1)
    await tab2.close()
  })

  // The account's yes gives the stored draft an owner and an id, and no new
  // revision: the other tab cannot see it by the revision.
  it.each([
    ['signed out', null],
    ['signed in to the same account', 'uA'],
    ['signed in to another account', 'uB'],
  ])(
    '4b. two tabs: tab 2, %s, types after the account confirmed: the account keeps its draft, and tab 2 keeps every word as a draft of its own',
    async (_, who) => {
      const {
        store,
        storage,
        localId,
        session: tab1,
      } = await makeSignedOutDraft('from tab one')
      const tab2 = await DraftSession.open(
        { store, storage, userId: null, account: null },
        { kind: 'local', localId }
      )
      const accounts = { uA: new FakeAccount('uA'), uB: new FakeAccount('uB') }
      tab1.setAccount('uA', accounts.uA)
      expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
      const { serverId } = tab1.record

      if (who) tab2.setAccount(who, accounts[who as 'uA' | 'uB'])
      tab2.change({ doc: doc('from tab one', 'typed later') })
      await tick(60_000)
      tab2.change({ doc: doc('from tab one', 'typed later', 'and more') })
      await tick(60_000)

      const all = await store.list()
      expect(all.filter(unownedAccountCopy)).toEqual([])
      const claimed = all.find((r) => r.localId === localId)
      expect(claimed).toMatchObject({ ownerId: 'uA', serverId })
      expect(documentWords(claimed!.doc)).toBe('from tab one')
      const own = all.filter((r) => r.localId !== localId)
      expect(own).toHaveLength(1)
      expect(own[0]).toMatchObject({ ownerId: null, serverId: null })
      expect(documentWords(own[0]!.doc)).toBe(
        'from tab one typed later and more'
      )
      expect(tab2.record.localId).toBe(own[0]!.localId)
      expect(tab2.notice?.kind).toBe('kept-both')
      expect(tab2.status).toEqual({ kind: 'device' })
      // Nothing of tab 2 reached an account.
      expect(accounts.uA.creates).toBe(1)
      expect(accounts.uB.rows.size).toBe(0)
      await tab2.close()
    }
  )

  it('4c. tab 2 closed with later words in the emergency copy: the next page keeps them beside the account’s draft', async () => {
    const {
      store,
      storage,
      localId,
      session: tab1,
    } = await makeSignedOutDraft('from tab one')
    const before = (await store.get(localId))!
    tab1.setAccount('uA', new FakeAccount('uA'))
    expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
    const { serverId } = tab1.record

    writeEmergency(
      {
        ...before,
        doc: doc('from tab one', 'left in the slot'),
        rev: before.rev + 1,
        lineage: [...(before.lineage ?? []), revEntry(before)],
      },
      storage
    )
    await recoverEmergency(store, storage)

    const all = await store.list()
    expect(all.filter(unownedAccountCopy)).toEqual([])
    expect(all.find((r) => r.localId === localId)).toMatchObject({
      ownerId: 'uA',
      serverId,
    })
    const own = all.filter((r) => r.localId !== localId)
    expect(own).toHaveLength(1)
    expect(own[0]).toMatchObject({ ownerId: null, serverId: null })
    expect(documentWords(own[0]!.doc)).toBe('from tab one left in the slot')
  })

  /** One signed-out draft open in two tabs; tab 1's account A confirmed it. */
  async function twoTabsOneClaimed() {
    const {
      store,
      storage,
      localId,
      session: tab1,
    } = await makeSignedOutDraft('from tab one')
    const tab2 = await DraftSession.open(
      { store, storage, userId: null, account: null },
      { kind: 'local', localId }
    )
    const shown: string[] = []
    tab2.setReplaceHandler((next) => shown.push(documentWords(next)))
    const accounts = {
      uA: new FakeAccount('uA'),
      uB: new FakeAccount('uB', 501),
    }
    tab1.setAccount('uA', accounts.uA)
    return { store, storage, localId, tab1, tab2, shown, accounts }
  }

  it.each([
    ['pressed, back from sign-in', 'A typed nothing more', false, true],
    ['pressed, back from sign-in', 'A typed on', true, true],
    ['added by hand', 'A typed nothing more', false, false],
    ['added by hand', 'A typed on', true, false],
  ])(
    '4d. two tabs, two accounts: tab 2 (%s, %s) adds the draft to B: A’s draft here stays as it was, and B gets the words tab 2 shows as a draft of its own',
    async (_, __, typedOn, pressed) => {
      const { store, localId, tab1, tab2, shown, accounts } =
        await twoTabsOneClaimed()
      expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
      if (typedOn) tab1.change({ doc: doc('from tab one', 'private to A') })
      await tick(60_000)
      const before = await store.get(localId)

      tab2.setAccount('uB', accounts.uB)
      if (pressed)
        expect(await tab2.addToAccount({ forAccount: 'uB' })).toBe(true)
      else await tab2.addToAccount()
      await tick(60_000)

      expect(await store.get(localId)).toEqual(before)
      const own = (await store.list()).filter((r) => r.localId !== localId)
      expect(own).toHaveLength(1)
      expect(own[0]).toMatchObject({
        ownerId: 'uB',
        serverId: [...accounts.uB.rows.keys()][0],
      })
      expect(own[0]!.localId).toBe(tab2.record.localId)
      expect(documentWords(own[0]!.doc)).toBe('from tab one')
      expect([...accounts.uB.rows.values()].map((r) => r.content)).toEqual([
        doc('from tab one'),
      ])
      expect(accounts.uA.creates).toBe(1)
      expect(shown.join(' ')).not.toContain('private to A')
      expect(tab2.status).toEqual({ kind: 'saved' })
      await tab2.close()
      expect(await store.get(localId)).toEqual(before)
    }
  )

  it('4e. two accounts answer at the same time: the record here is the first one’s, untouched by the second, and every later word of the second is kept', async () => {
    const { store, localId, tab1, tab2, shown, accounts } =
      await twoTabsOneClaimed()
    accounts.uB.mode = 'hang'
    tab2.setAccount('uB', accounts.uB)
    const second = tab2.addToAccount({ forAccount: 'uB' })
    await settle()
    expect(accounts.uB.calls).toHaveLength(1)

    expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
    tab1.change({ doc: doc('from tab one', 'private to A') })
    // Less than the time an answer may take: the second one is still awaited.
    await tick(10_000)
    const before = await store.get(localId)
    accounts.uB.mode = 'ok'
    accounts.uB.release()
    expect(await second).toBe(true)
    await tick(60_000)
    expect(await store.get(localId)).toEqual(before)

    // B's own copy changed on another device: it is shown, and what A
    // stored here is not.
    const [row] = [...accounts.uB.rows.values()]
    await tab2.applyAccountRow(row!)
    const elsewhere = {
      ...row!,
      content: doc('from tab one', 'B elsewhere'),
      updatedAt: row!.updatedAt + 50,
    }
    accounts.uB.rows.set(row!.id, elsewhere)
    await tab2.applyAccountRow(elsewhere)
    await tick(60_000)
    expect(documentWords(tab2.record.doc)).toBe('from tab one B elsewhere')
    expect(tab2.status).toEqual({ kind: 'saved' })
    expect(await store.get(localId)).toEqual(before)

    tab2.change({ doc: doc('from tab one', 'B elsewhere', 'B typed') })
    await tick(60_000)
    expect(await store.get(localId)).toEqual(before)
    const own = (await store.list()).filter((r) => r.localId !== localId)
    expect(own.map((r) => [r.ownerId, documentWords(r.doc)])).toEqual([
      ['uB', 'from tab one B elsewhere B typed'],
    ])
    expect(tab2.status).toEqual({ kind: 'saved' })
    expect(shown.join(' ')).not.toContain('private to A')
    expect(accounts.uA.creates).toBe(1)
    await tab2.close()
  })

  it.each([
    ['at the same time', true],
    ['after the first', false],
  ])(
    '4f. the second account answers %s and publishes: the first one’s record stays here',
    async (_, together) => {
      const { store, localId, tab1, tab2, accounts } = await twoTabsOneClaimed()
      tab2.setAccount('uB', accounts.uB)
      const press = () => tab2.addToAccount({ forAccount: 'uB' })
      accounts.uB.mode = together ? 'hang' : 'ok'
      const early = together ? press() : null
      await settle()
      expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
      const before = await store.get(localId)
      expect(before?.ownerId).toBe('uA')
      accounts.uB.mode = 'ok'
      accounts.uB.release()
      expect(await (early ?? press())).toBe(true)
      expect(tab2.record.syncedRev).toBe(tab2.record.rev)
      expect(tab2.record.serverId).not.toBe(before!.serverId)
      await tab2.forget()
      expect(await store.get(localId)).toEqual(before)
    }
  )

  it.each([
    ['changed', false],
    ['published', true],
  ])(
    '4g. two accounts at the same time, and the second made this draft before (%s since): its words here are kept beside, and none of the first one’s are taken in',
    async (_, published) => {
      const { store, localId, tab1, tab2, shown, accounts } =
        await twoTabsOneClaimed()
      await accounts.uB.save({
        localId,
        id: null,
        baseUpdatedAt: null,
        clientId: localId,
        title: 'My draft',
        content: doc('what B has'),
      })
      const [old] = [...accounts.uB.rows.values()]
      old!.published = published
      accounts.uB.mode = 'hang'
      tab2.setAccount('uB', accounts.uB)
      const second = tab2.addToAccount({ forAccount: 'uB' })
      await settle()
      expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
      tab1.change({ doc: doc('from tab one', 'private to A') })
      await tick(10_000)
      const before = await store.get(localId)
      accounts.uB.mode = 'ok'
      accounts.uB.release()
      await second
      await tick(60_000)

      expect(await store.get(localId)).toEqual(before)
      const own = (await store.list()).filter((r) => r.localId !== localId)
      expect(own.map((r) => documentWords(r.doc))).toEqual(['from tab one'])
      expect(accounts.uB.rows.get(old!.id)!.content).toEqual(doc('what B has'))
      expect(shown.join(' ')).not.toContain('private to A')
      await tab2.close()
    }
  )

  it('4h. the second account’s copy changes while it types: its words are kept beside, and the first one’s record is not removed', async () => {
    const { store, localId, tab1, tab2, accounts } = await twoTabsOneClaimed()
    accounts.uB.mode = 'hang'
    tab2.setAccount('uB', accounts.uB)
    const second = tab2.addToAccount({ forAccount: 'uB' })
    await settle()
    expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
    const before = await store.get(localId)
    accounts.uB.mode = 'ok'
    accounts.uB.release()
    expect(await second).toBe(true)
    const [row] = [...accounts.uB.rows.values()]
    await tab2.applyAccountRow(row!)
    accounts.uB.editElsewhere(row!.id, 'My draft', doc('B elsewhere'))
    tab2.change({ doc: doc('from tab one', 'B typed') })
    tab2.setCaret({ pos: 3, rev: 1, block: 0, size: 12 })
    await tab2.applyAccountRow(accounts.uB.rows.get(row!.id)!)
    await tick(60_000)
    expect(await store.get(localId)).toEqual(before)
    const own = (await store.list()).filter((r) => r.localId !== localId)
    expect(own.map((r) => [r.ownerId, documentWords(r.doc)])).toEqual([
      ['uB', 'from tab one B typed'],
    ])
    await tab2.close()
    expect(await store.get(localId)).toEqual(before)
  })

  it('4i. another account signs in while the answer is awaited: a late yes gives the draft here to nobody, and what is typed since goes to neither account', async () => {
    const { store, localId, session } = await makeSignedOutDraft('pressed by B')
    const accounts = {
      uA: new FakeAccount('uA'),
      uB: new FakeAccount('uB', 501),
    }
    accounts.uB.mode = 'hang'
    session.setAccount('uB', accounts.uB)
    const pressed = session.addToAccount({ forAccount: 'uB' })
    await settle()
    session.setAccount('uA', accounts.uA)
    session.change({ doc: doc('pressed by B', 'typed by A') })
    await tick(1_000)
    accounts.uB.mode = 'ok'
    accounts.uB.release()
    expect(await pressed).toBe(false)
    await tick(60_000)
    expect(accounts.uA.calls).toEqual([])
    expect([...accounts.uB.rows.values()].map((r) => r.content)).toEqual([
      doc('pressed by B'),
    ])
    const stored = await store.get(localId)
    expect(stored).toMatchObject({ ownerId: null, serverId: null })
    expect(documentWords(stored!.doc)).toBe('pressed by B typed by A')
    expect(session.status).toEqual({ kind: 'device' })
    expect(session.foreign).toBe(false)

    // B signs in again: nothing A typed goes to B by itself.
    session.setAccount('uB', accounts.uB)
    await tick(60_000)
    expect(accounts.uB.calls).toHaveLength(1)
  })

  it.each(
    (['yes', 'no', 'never'] as const).flatMap((answer) => [
      [answer, 'by hand', false] as const,
      [answer, 'by a press', true] as const,
    ])
  )(
    '4l. one page: B pressed and left, A adds the draft, then B is answered (%s; A %s): A’s draft is A’s, and “saved” means in A’s account',
    async (answer, _, pressed) => {
      const { store, localId, session } = await makeSignedOutDraft('the words')
      const accounts = {
        uA: new FakeAccount('uA'),
        uB: new FakeAccount('uB', 501),
      }
      accounts.uB.mode = 'hang'
      session.setAccount('uB', accounts.uB)
      const first = session.addToAccount({ forAccount: 'uB' })
      await tick(10)
      session.setAccount(null, null)
      await tick(10)
      session.setAccount('uA', accounts.uA)
      const second = pressed
        ? session.addToAccount({ forAccount: 'uA' })
        : session.addToAccount()
      await tick(10)
      accounts.uB.mode = answer === 'yes' ? 'ok' : 'refuse'
      if (answer === 'yes') accounts.uB.release()
      if (answer === 'no') accounts.uB.refuseHeld()
      await tick(60_000)
      expect(await first).toBe(false)
      expect(await second).toBe(pressed ? true : undefined)

      const [row] = [...accounts.uA.rows.values()]
      expect(accounts.uA.creates).toBe(1)
      expect(row!.content).toEqual(doc('the words'))
      expect(session.status).toEqual({ kind: 'saved' })
      expect(session.record).toMatchObject({ ownerId: 'uA', serverId: row!.id })
      expect(await store.get(localId)).toMatchObject({
        ownerId: 'uA',
        serverId: row!.id,
        baseUpdatedAt: row!.updatedAt,
      })
      // A's next words still go out.
      session.change({ doc: doc('the words', 'and more') })
      await tick(60_000)
      expect(accounts.uA.rows.get(row!.id)!.content).toEqual(
        doc('the words', 'and more')
      )
      expect(accounts.uB.rows.size).toBe(answer === 'yes' ? 1 : 0)
    }
  )

  it('4m. B pressed and left, A typed on, B is back before the answer: B’s account gets nothing A typed until B presses again', async () => {
    const { store, localId, session } = await makeSignedOutDraft('pressed by B')
    const uB = new FakeAccount('uB', 501)
    uB.mode = 'hang'
    session.setAccount('uB', uB)
    const pressed = session.addToAccount({ forAccount: 'uB' })
    await tick(10)
    session.setAccount('uA', new FakeAccount('uA'))
    session.change({ doc: doc('pressed by B', 'typed by A') })
    await tick(1_000)
    session.setAccount('uB', uB)
    await tick(10)
    uB.mode = 'ok'
    uB.release()
    expect(await pressed).toBe(false)
    await tick(60_000)
    expect(uB.calls).toHaveLength(1)
    expect([...uB.rows.values()].map((r) => r.content)).toEqual([
      doc('pressed by B'),
    ])
    const stored = await store.get(localId)
    expect(stored).toMatchObject({ ownerId: null, serverId: null })
    expect(documentWords(stored!.doc)).toBe('pressed by B typed by A')
    expect(session.status).toEqual({ kind: 'device' })
  })

  it('4n. a page of A’s that has not heard of the sign-out: its answer does not take what B typed in another tab', async () => {
    const { store, localId, tab1, tab2, accounts } = await twoTabsOneClaimed()
    accounts.uA.mode = 'hang'
    const pressed = tab1.addToAccount({ forAccount: 'uA' })
    await tick(10)
    tab2.setAccount('uB', accounts.uB)
    tab2.change({ doc: doc('from tab one', 'typed by B') })
    await tick(1_000)
    accounts.uA.mode = 'ok'
    accounts.uA.release()
    expect(await pressed).toBe(false)
    await tick(60_000)
    expect([...accounts.uA.rows.values()].map((r) => r.content)).toEqual([
      doc('from tab one'),
    ])
    expect(await store.get(localId)).toMatchObject({ ownerId: null })

    expect(await tab2.addToAccount({ forAccount: 'uB' })).toBe(true)
    const [row] = [...accounts.uB.rows.values()]
    expect(documentWords(row!.content)).toBe('from tab one typed by B')
    expect(await store.get(localId)).toMatchObject({
      ownerId: 'uB',
      serverId: row!.id,
    })
  })

  it('4o. this editor’s own words, on their way to the store as the account answers, are its own: the press goes through', async () => {
    const { store, localId, session } = await makeSignedOutDraft('pressed')
    const account = new FakeAccount('uA')
    account.mode = 'hang'
    session.setAccount('uA', account)
    const pressed = session.addToAccount({ forAccount: 'uA' })
    await tick(10)
    // Stored, and the store's answer still to come, while more is typed.
    const write = store.write.bind(store)
    let answered = () => {}
    const waits = new Promise<void>((resolve) => (answered = resolve))
    store.write = async (...args) => {
      const result = await write(...args)
      await waits
      return result
    }
    session.change({ doc: doc('pressed', 'more') })
    await tick(1_000)
    session.change({ doc: doc('pressed', 'more', 'and more') })
    expect(documentWords((await store.get(localId))!.doc)).toBe('pressed more')
    account.mode = 'ok'
    account.release()
    await tick(10)
    expect(await store.get(localId)).toMatchObject({ ownerId: 'uA' })
    answered()
    await tick(60_000)
    expect(await pressed).toBe(true)
    const [row] = [...account.rows.values()]
    expect(account.rows.size).toBe(1)
    expect(documentWords(row!.content)).toBe('pressed more and more')
    expect(await store.list()).toHaveLength(1)
  })

  it.each([
    ['in the same page', false, false],
    ['in the same page, which ends before its save goes', false, true],
    ['after a reload', true, false],
    ['after a reload, in a page that ends before its save goes', true, true],
  ])(
    '4p. A’s add is refused, and B adds the draft %s: B’s earlier article made from it keeps its words, and so does the draft',
    async (_, loadedAsB, ends) => {
      const made = await makeSignedOutDraft('older words')
      const { store, storage, localId } = made
      let { session } = made
      const accounts = {
        uA: new FakeAccount('uA'),
        uB: new FakeAccount('uB', 501),
      }
      const load = async () => {
        session = await DraftSession.open(
          { store, storage, userId: 'uB', account: accounts.uB },
          { kind: 'local', localId }
        )
      }
      // B made an article from this draft before this device was cleared.
      await accounts.uB.save({
        localId,
        id: null,
        baseUpdatedAt: null,
        clientId: localId,
        title: 'My draft',
        content: doc('B’s article'),
        forAccount: 'uB',
      })
      session.change({ doc: doc('words typed now') })
      await tick(50)
      accounts.uA.mode = 'refuse'
      session.setAccount('uA', accounts.uA)
      expect(await session.addToAccount({ forAccount: 'uA' })).toBe(false)
      if (loadedAsB) {
        await session.close()
        await load()
      }
      session.setAccount('uB', accounts.uB)
      if (ends) {
        // The device has the draft as B's, and the page ends there: what it
        // sends is never written down, and never goes.
        const never = () => new Promise<never>(() => {})
        const update = vi.spyOn(store, 'update').mockImplementation(never)
        void session.addToAccount()
        await tick(100)
        update.mockRestore()
        expect(accounts.uB.calls).toHaveLength(1)
        expect((await store.get(localId))?.ownerId).toBe('uB')
        await load()
        session.retryNow()
      } else await session.addToAccount()
      await tick(60_000)
      expect(documentWords(session.editorDoc)).toBe('words typed now')
      expect(session.status).toEqual({ kind: 'saved' })
      expect(
        [...accounts.uB.rows.values()].map((r) => documentWords(r.content))
      ).toEqual(['B’s article', 'words typed now'])
      expect(session.notice?.kind).toBe('kept-both')
    }
  )

  it('4j. the emergency copy of one account is never dropped, or written over, for the other’s, even with the same words', async () => {
    const { store, storage, localId, tab1, tab2, accounts } =
      await twoTabsOneClaimed()
    accounts.uB.mode = 'hang'
    tab2.setAccount('uB', accounts.uB)
    const second = tab2.addToAccount({ forAccount: 'uB' })
    await settle()
    expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
    const before = (await store.get(localId))!
    accounts.uB.mode = 'ok'
    accounts.uB.release()
    expect(await second).toBe(true)

    // A's copy, with a word on its way still: B publishes, or writes.
    const unsent = { ...before, syncedRev: null }
    writeEmergency(unsent, storage)
    await tab2.forget()
    expect(emergencyCopies(storage)).toEqual([unsent])
    // A place of its own, while there is one.
    const ofB = { ...before, ownerId: 'uB', serverId: null, syncedRev: null }
    expect(emergencyWrite(ofB, storage)).toBe('written')
    expect(emergencyCopies(storage)).toHaveLength(2)
    expect(emergencyCopies(storage)).toEqual(
      expect.arrayContaining([unsent, ofB])
    )
    clearEmergency(localId, storage)

    // B's own copy: the same words, added to B by hand as the page closed.
    writeEmergency(
      {
        ...before,
        ownerId: 'uB',
        serverId: null,
        rev: before.rev + 1,
        syncedRev: null,
        lineage: [revEntry(before)],
      },
      storage
    )
    await recoverEmergency(store, storage)
    expect(await store.get(localId)).toEqual(before)
    const own = (await store.list()).filter((r) => r.localId !== localId)
    expect(own.map((r) => [r.ownerId, documentWords(r.doc)])).toEqual([
      ['uB', 'from tab one'],
    ])
    expect(emergencyCopies(storage)).toEqual([])
  })

  it.each([
    ['A’s copy in the first place', false],
    ['B’s copy in the first place', true],
  ])(
    '4q. two accounts’ copies of the same words in the slot, %s: what A has goes, what B lacks is kept as B’s',
    async (_, firstIsB) => {
      const { store, storage, localId, tab1 } = await twoTabsOneClaimed()
      expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
      const ofA = (await store.get(localId))!
      const ofB = { ...ofA, ownerId: 'uB', serverId: null, syncedRev: null }
      const own = `${OWN_EMERGENCY_KEY}${localId}`
      const [first, second] = firstIsB ? [ofB, ofA] : [ofA, ofB]
      storage.setItem(EMERGENCY_KEY, JSON.stringify(first))
      storage.setItem(own, JSON.stringify(second))
      await recoverEmergency(store, storage)
      expect(await store.get(localId)).toEqual(ofA)
      expect(
        (await store.list())
          .filter((r) => r.localId !== localId)
          .map((r) => [r.ownerId, documentWords(r.doc)])
      ).toEqual([['uB', 'from tab one']])
      expect(emergencyCopies(storage)).toEqual([])
    }
  )

  it.each([
    ['saved there', true],
    ['not saved there yet', false],
  ])(
    '4r. the page closed before the store heard that A has the draft (%s): it is A’s when it opens again',
    async (_, saved) => {
      const { store, storage, localId } =
        await makeSignedOutDraft('from tab one')
      const unowned = (await store.get(localId))!
      const ofA = {
        ...unowned,
        ownerId: 'uA',
        serverId: saved ? 'a00001' : null,
        syncedRev: saved ? unowned.rev : null,
      }
      expect(emergencyWrite(ofA, storage)).toBe('written')
      await recoverEmergency(store, storage)
      expect(await store.list()).toHaveLength(1)
      expect(await store.get(localId)).toMatchObject({
        ownerId: 'uA',
        serverId: ofA.serverId,
        syncedRev: ofA.syncedRev,
      })
      expect(emergencyCopies(storage)).toEqual([])
    }
  )

  it.each([
    ['A has them: nothing more is kept', true, []],
    ['A lacks them: they are kept as A’s', false, [['uA', 'from tab one']]],
  ])(
    '4s. later words with no account in the store, and A’s own copy of the same words in the slot (%s)',
    async (_, saved, kept) => {
      const { store, storage, localId } =
        await makeSignedOutDraft('from tab one')
      const before = (await store.get(localId))!
      const later = { ...before, rev: before.rev + 2 }
      expect(await store.write(later, before.rev)).toMatchObject({ ok: true })
      const now = await store.get(localId)
      const ofA = {
        ...before,
        ownerId: 'uA',
        serverId: saved ? 'a00001' : null,
        syncedRev: saved ? before.rev : null,
      }
      expect(emergencyWrite(ofA, storage)).toBe('written')
      await recoverEmergency(store, storage)
      expect(await store.get(localId)).toEqual(now)
      expect(
        (await store.list())
          .filter((r) => r.localId !== localId)
          .map((r) => [r.ownerId, documentWords(r.doc)])
      ).toEqual(kept)
      expect(emergencyCopies(storage)).toEqual([])
    }
  )

  it('4t. an earlier editor’s backup that waits for its writer stays as it is beside the writer’s own copy of the same words', async () => {
    const { store, storage, localId } = await makeSignedOutDraft('old backup')
    const unowned = (await store.get(localId))!
    const waiting = {
      ...unowned,
      localId: 's-a00001',
      awaitsOwner: 'a00001',
    }
    expect(await store.remove(localId)).toBe(true)
    expect(await store.write(waiting, null)).toMatchObject({ ok: true })
    const { awaitsOwner: _waits, ...taken } = waiting
    writeEmergency({ ...taken, ownerId: 'uA' }, storage)
    await recoverEmergency(store, storage)
    expect(await store.list()).toEqual([waiting])
    expect(emergencyCopies(storage)).toEqual([])
  })

  it('4k. a delete on the desk takes the draft that was deleted, not the one another tab added to an account under the same id here', async () => {
    const { store, storage, localId, tab1, accounts } =
      await twoTabsOneClaimed()
    expect(await tab1.addToAccount({ forAccount: 'uA' })).toBe(true)
    const before = await store.get(localId)
    await removeDeleted(store, storage, {
      localId,
      serverId: null,
      ownerless: true,
    })
    await removeDeleted(store, storage, { localId, serverId: 'b00001' })
    expect(await store.get(localId)).toEqual(before)
    await removeDeleted(store, storage, {
      localId,
      serverId: [...accounts.uA.rows.keys()][0]!,
    })
    expect(await store.get(localId)).toBeNull()
  })

  it('5. words typed in this tab while waiting are preserved and synced with forAccount', async () => {
    const { localId, store, session } = await makeSignedOutDraft('sentence one')
    const accountA = new FakeAccount('uA')
    accountA.mode = 'hang'
    session.setAccount('uA', accountA)

    const claiming = session.addToAccount({ forAccount: 'uA' })
    await settle()
    expect(accountA.calls).toHaveLength(1)

    // Writer keeps typing while waiting for server confirmation.
    session.change({ doc: doc('sentence one', 'sentence two while waiting') })
    await tick(50)
    expect(session.record.ownerId).toBeNull()

    accountA.mode = 'ok'
    accountA.release()
    expect(await claiming).toBe(true)
    await tick(2_500)

    expect(accountA.rows.size).toBe(1)
    const [row] = [...accountA.rows.values()]
    expect(documentWords(row!.content)).toContain('sentence two while waiting')
    expect(accountA.calls.every((call) => call.forAccount === 'uA')).toBe(true)
    const stored = await store.get(localId)
    expect(stored?.ownerId).toBe('uA')
    expect(stored?.serverId).toBe(row!.id)
  })

  it('6. manual offline addToAccount() stays eager so offline desk taps still sync later', async () => {
    const { store, localId, session } =
      await makeSignedOutDraft('offline draft')
    const accountA = new FakeAccount('uA')
    accountA.mode = 'offline'
    session.setAccount('uA', accountA)

    const adding = session.addToAccount()
    await settle()
    // Eager: ownerId is written on device right away even while offline.
    expect(session.record.ownerId).toBe('uA')
    expect((await store.get(localId))?.ownerId).toBe('uA')

    accountA.mode = 'ok'
    accountA.release()
    await adding
    expect(session.status.kind).toBe('saved')
    expect(accountA.calls[0]!.forAccount).toBe('uA')
  })

  it.each([
    ['an error', () => new Error('The account could not answer')],
    ['no one signed in', () => new SignedOutError()],
  ])(
    'the next press by hand asks again after the account answered the kept one with %s',
    async (_name, refusal) => {
      const { session } = await makeSignedOutDraft('pressed twice')
      const accountA = new FakeAccount('uA')
      const save = accountA.save.bind(accountA)
      accountA.save = () => Promise.reject(refusal())
      session.setAccount('uA', accountA)
      expect(await session.addToAccount({ forAccount: 'uA' })).toBe(false)
      expect(session.status).toEqual({ kind: 'device' })

      accountA.save = save
      await session.addToAccount()
      expect(accountA.creates).toBe(1)
      expect(session.status.kind).toBe('saved')
    }
  )

  it('a writer who left the page while the account answered: the draft is theirs, the press is over', async () => {
    const { store, localId, session } = await makeSignedOutDraft('left early')
    const accountA = new FakeAccount('uA')
    accountA.mode = 'hang'
    session.setAccount('uA', accountA)
    const claiming = session.addToAccount({ forAccount: 'uA' })
    await settle()
    const leaving = session.close()
    accountA.mode = 'ok'
    accountA.release()
    await leaving
    expect(await claiming).toBe(false)
    expect((await store.get(localId))?.ownerId).toBe('uA')
    expect(accountA.creates).toBe(1)
  })

  it('an answer that lands while the page still stores its last words: the press is over too', async () => {
    const { store, localId, session } = await makeSignedOutDraft('slow device')
    const accountA = new FakeAccount('uA')
    accountA.mode = 'hang'
    session.setAccount('uA', accountA)
    const claiming = session.addToAccount({ forAccount: 'uA' })
    await settle()
    // The writer leaves; the device is slow to take the caret's place.
    let deviceAnswers = () => {}
    vi.spyOn(
      session as unknown as { writeCaret(): Promise<void> },
      'writeCaret'
    ).mockReturnValue(new Promise<void>((done) => (deviceAnswers = done)))
    let closed = false
    const leaving = session.close().then(() => (closed = true))
    await settle()
    accountA.mode = 'ok'
    accountA.release()
    expect(await claiming).toBe(false)
    expect(closed).toBe(false)
    expect(session.left).toBe(true)
    // Asked again while leaving: nothing starts.
    expect(await session.addToAccount({ forAccount: 'uA' })).toBe(false)
    deviceAnswers()
    await leaving
    expect((await store.get(localId))?.ownerId).toBe('uA')
    expect(accountA.creates).toBe(1)
  })

  it('7. every pushLoop save on an owned draft sends forAccount and stops cleanly on WRONG_ACCOUNT', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const accountA = new FakeAccount('uA')
    const opts: SessionOptions = {
      store,
      storage,
      userId: 'uA',
      account: accountA,
    }
    const session = await DraftSession.open(opts, {
      kind: 'local',
      localId: newLocalId(),
    })
    session.change({ title: 'Owned', doc: doc('first') })
    await tick(2_500)
    expect(session.status.kind).toBe('saved')
    expect(accountA.calls).toHaveLength(1)
    expect(accountA.calls[0]!.forAccount).toBe('uA')

    // Another tab switches the underlying connection to uB without this tab
    // hearing yet: the server rejects the next automatic save with WRONG_ACCOUNT.
    accountA.authorId = 'uB'
    session.change({ doc: doc('first', 'second') })
    await tick(2_500)
    expect(accountA.calls).toHaveLength(2)
    expect(accountA.calls[1]!.forAccount).toBe('uA')
    expect(session.wrongAccount).toBe(true)
    expect(session.status).toEqual({
      kind: 'device-only',
      reason: 'signed-out',
    })
    // Words stay safe on device and no retry loop keeps hammering the server.
    await tick(60_000)
    expect(accountA.calls).toHaveLength(2)
    const stored = await store.get(session.localId)
    expect(documentWords(stored!.doc)).toContain('second')
  })

  it('8. accountRefusal maps WRONG_ACCOUNT to WrongAccountError and makeAccountPort forwards forAccount', async () => {
    expect(
      accountRefusal(new ConvexError({ code: 'WRONG_ACCOUNT' }))
    ).toBeInstanceOf(WrongAccountError)

    const seen: unknown[] = []
    const fakeConvex = {
      mutation: async (_fn: unknown, args: unknown) => {
        seen.push(args)
        throw new ConvexError({ code: 'WRONG_ACCOUNT' })
      },
      query: async () => null,
    } as unknown as ConvexReactClient
    const port = makeAccountPort(fakeConvex, 'uA')
    await expect(
      port.save({
        localId: newLocalId(),
        id: null,
        baseUpdatedAt: null,
        clientId: null,
        title: 'T',
        content: doc('x'),
        forAccount: 'uA',
      })
    ).rejects.toBeInstanceOf(WrongAccountError)
    expect(seen).toEqual([
      expect.objectContaining({ title: 'T', forAccount: 'uA' }),
    ])
  })

  it('9. old R71 tab: update hits draft-not-found after switch to B, forks, and create without forAccount gets base-required (0 retries, 0 drafts in B, true sentence)', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const server = new FakeAccount('uA')
    const r71Calls: Array<{ id: string | null; title: string }> = []
    // Simulates an open R71 tab whose accountPort never sends `forAccount`,
    // talking to the R72 server (`write.saveDraft` enforces `base-required` on
    // create without `forAccount` and `draft-not-found` on cross-author update).
    const r71Port: AccountPort = {
      readRow: server.readRow,
      async save(request) {
        r71Calls.push({ id: request.id, title: request.title })
        const { forAccount: _stripped, ...r71Request } = request
        if (r71Request.id === null) {
          throw accountRefusal(new ConvexError({ code: 'base-required' }))
        }
        return server.save(r71Request)
      },
    }

    // Draft already existed in A's account before the R72 deploy.
    const existing = await server.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'Alice existing draft',
      content: doc('original words'),
      forAccount: 'uA',
    })
    const session = await DraftSession.open(
      { store, storage, userId: 'uA', account: r71Port },
      { kind: 'account', serverId: existing.id }
    )
    await session.applyAccountRow(server.row(existing.id))
    await settle()
    expect(session.status.kind).toBe('saved')

    // Another tab switches the browser to B while this R71 editor stays open.
    server.authorId = 'uB'
    const consoleErr = vi.spyOn(console, 'error').mockImplementation(() => {})
    session.change({ doc: doc('original words', 'typed after switch') })
    await tick(2_500)
    // Let the fork's scheduleAccount(0) fire the create call too.
    await tick(100)

    // 1) Update on A's row hit draft-not-found (DraftGoneError) -> forked.
    // 2) Fork tried to create a new draft without forAccount -> base-required
    //    (SaveFaultError) -> stopped immediately with ZERO retries.
    expect(r71Calls.map((c) => c.id)).toEqual([existing.id, null])
    expect(session.status).toEqual({ kind: 'device-only', reason: 'fault' })
    expect(statusWords(session.status)).toBe('On this device')
    expect(statusSentence(session.status, { signedIn: true })).toBe(
      'Saved on this device. It could not be saved to your account.'
    )

    // Zero drafts created in B's account; A's original row untouched.
    const bRows = [...server.rows.values()].filter((r) => r.authorId === 'uB')
    expect(bRows).toHaveLength(0)
    expect(documentWords(server.row(existing.id)!.content)).toBe(
      'original words'
    )

    // Even after 60 s and further typing, the old tab makes ZERO more calls,
    // and all words remain safe on device.
    session.change({ doc: doc('original words', 'typed later too') })
    await tick(60_000)
    expect(r71Calls).toHaveLength(2)
    const stored = await store.get(session.localId)
    expect(documentWords(stored!.doc)).toContain('typed later too')
    expect(
      accountRefusal(new ConvexError({ code: 'base-required' }))
    ).toBeInstanceOf(SaveFaultError)
    consoleErr.mockRestore()
  })

  it('10. waited retry carries the account of the first press (never another account)', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const server = new FakeAccount('uA')
    server.mode = 'offline'
    const session = await DraftSession.open(
      { store, storage, userId: 'uA', account: server },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Waited retry', doc: doc('first text') })
    await tick(2_500)
    expect(server.calls).toHaveLength(1)
    expect(server.calls[0]!.forAccount).toBe('uA')

    // Timeout and retry later while offline -> still carries uA, then lands
    // cleanly or refuses WRONG_ACCOUNT if another account replaced uA.
    await tick(31_000)
    server.authorId = 'uB'
    server.mode = 'ok'
    server.release()
    await settle()
    expect(server.rows.size).toBe(0)
    expect(session.wrongAccount).toBe(true)
    expect(server.calls.every((c) => c.forAccount === 'uA')).toBe(true)
  })
})
