/**
 * An account's draft opened with no one signed in: nothing of it is
 * stored on this device, so once its writer signs in their words open, and
 * another account finds it not here. A device record never holds an
 * account's draft unless that account made it, so the desk never shows an
 * empty copy over the account's row, and "Add to your account" never sends
 * one. Drafts written signed out at their own address keep working.
 */
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DraftSession,
  sendWaitingDrafts,
  type SessionOptions,
} from '../../lib/drafts/session'
import { documentWords } from '../../lib/drafts/documentText'
import {
  asDeviceDraft,
  emergencyWrite,
  openDeviceStore,
  readEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { deskDrafts, type AccountDraft } from '../../lib/drafts/desk'
import { draftsOnDeviceSentence } from '../../lib/drafts/afterSignIn'
import {
  EMERGENCY_KEY,
  isLocalId,
  localIdForServer,
  newLocalId,
  unownedAccountCopy,
  visibleTo,
  type DraftRecord,
} from '../../lib/drafts/record'
import { toAccountRow } from '../../hooks/write/accountPort'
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

type Device = { store: DeviceStore; storage: MemoryStorage; idb: IDBFactory }
async function device(): Promise<Device> {
  const storage = new MemoryStorage()
  const { store, idb } = await freshStore(storage)
  return { store, storage, idb }
}
/** The same device, as the next page opens its store. */
async function reopened(d: Device): Promise<Device> {
  return {
    ...d,
    store: await openDeviceStore({ indexedDB: d.idb, storage: d.storage }),
  }
}
const opts = (
  d: Device,
  userId: string | null,
  account: FakeAccount | null
): SessionOptions => ({ store: d.store, storage: d.storage, userId, account })

/** X's draft, saved in X's account from another device: nothing of it is
 * on this one. */
async function accountDraft() {
  const elsewhere = await device()
  const x = new FakeAccount('uX')
  const s = await DraftSession.open(opts(elsewhere, 'uX', x), {
    kind: 'local',
    localId: newLocalId(),
  })
  s.change({ title: 'River', doc: doc('X wrote this.') })
  await tick(2_500)
  expect(s.status.kind).toBe('saved')
  await s.close()
  return { x, serverId: s.serverId! }
}

/** The address opened signed out, then left in every way the page has. */
async function openedSignedOut(d: Device, serverId: string) {
  const s = await DraftSession.open(opts(d, null, null), {
    kind: 'account',
    serverId,
  })
  // As the editor does signed out: no account copy can be read.
  s.accountUnknown()
  expect(s.status.kind).toBe('gone')
  s.setAccount(null, null)
  await s.flushDevice()
  s.pageHidden()
  await tick(5_000)
  return s
}

const stray = (serverId: string, over: Partial<DraftRecord> = {}) =>
  ({
    localId: localIdForServer(serverId),
    serverId,
    ownerId: null,
    title: '',
    doc: doc(),
    rev: 0,
    baseUpdatedAt: null,
    baseFingerprint: null,
    shareLine: null,
    savedAt: 5,
    syncedRev: null,
    ...over,
  }) satisfies DraftRecord

describe('an account draft opened signed out', () => {
  it('stores nothing on this device, in the store or the emergency slot', async () => {
    const { serverId } = await accountDraft()
    const d = await device()
    const write = vi.spyOn(d.store, 'write')
    const s = await openedSignedOut(d, serverId)
    expect(write).not.toHaveBeenCalled()
    expect(await d.store.list()).toEqual([])
    expect(readEmergency(d.storage)).toBeNull()
    await s.close()
    expect(await d.store.list()).toEqual([])
  })

  it('its writer signs in in the same tab: their words open, and stay theirs', async () => {
    const { x, serverId } = await accountDraft()
    const d = await device()
    const s = await openedSignedOut(d, serverId)
    s.setAccount('uX', x)
    expect(s.loading).toBe(true)
    await s.applyAccountRow(x.row(serverId))
    await tick(2_500)
    expect(s.status.kind).toBe('saved')
    expect(s.foreign).toBe(false)
    expect(documentWords(s.editorDoc)).toBe('X wrote this.')
    s.change({ doc: doc('X wrote this. And more.') })
    await tick(5_000)
    expect(documentWords(x.row(serverId)!.content)).toBe(
      'X wrote this. And more.'
    )
    expect(x.creates).toBe(1)
  })

  it('its writer signs in, and an answer from before the sign-in comes first: their words still open', async () => {
    const { x, serverId } = await accountDraft()
    const d = await device()
    const s = await openedSignedOut(d, serverId)
    s.setAccount('uX', x)
    await s.applyAccountRow(null)
    expect(s.status.kind).toBe('gone')
    await s.applyAccountRow(x.row(serverId))
    await tick(2_500)
    expect(s.status.kind).toBe('saved')
    expect(documentWords(s.editorDoc)).toBe('X wrote this.')
  })

  it('another account signs in: the draft is not here, and nothing is stored', async () => {
    const { serverId } = await accountDraft()
    const d = await device()
    const s = await openedSignedOut(d, serverId)
    const y = new FakeAccount('uY')
    s.setAccount('uY', y)
    await s.applyAccountRow(toAccountRow(null, 'uY'))
    await tick(2_500)
    expect(s.status.kind).toBe('gone')
    expect(await d.store.list()).toEqual([])
    expect(y.calls).toEqual([])
  })

  it('a fresh load as its writer opens their words, past a copy an earlier version left', async () => {
    const { x, serverId } = await accountDraft()
    const d = await device()
    expect(await d.store.commit({ put: [stray(serverId)] })).toBe(true)
    const s = await DraftSession.open(opts(d, 'uX', x), {
      kind: 'account',
      serverId,
    })
    await s.applyAccountRow(x.row(serverId))
    await tick(2_500)
    expect(s.status.kind).toBe('saved')
    expect(documentWords(s.editorDoc)).toBe('X wrote this.')
    expect(s.record.title).toBe('River')
  })
})

describe('a device record never holds an account draft no account made', () => {
  it('a copy an earlier version left in the emergency slot is not opened', async () => {
    const { x, serverId } = await accountDraft()
    const d = await device()
    d.storage.setItem(
      EMERGENCY_KEY,
      JSON.stringify(stray(serverId, { rev: 3, title: 'Left', doc: doc() }))
    )
    const s = await DraftSession.open(opts(d, 'uX', x), {
      kind: 'account',
      serverId,
    })
    await s.applyAccountRow(x.row(serverId))
    await tick(2_500)
    expect(s.status.kind).toBe('saved')
    expect(documentWords(s.editorDoc)).toBe('X wrote this.')
    expect(s.record.title).toBe('River')
  })

  it('the store and the emergency slot refuse one', async () => {
    const d = await device()
    const result = await d.store.write(stray('a00001'), null)
    expect(result.ok).toBe(false)
    expect(await d.store.list()).toEqual([])
    expect(emergencyWrite(stray('a00001', { rev: 1 }), d.storage)).toBe(
      'refused'
    )
    expect(readEmergency(d.storage)).toBeNull()
  })

  it('one left by an earlier version is seen by no one and offered to no account', async () => {
    const left = stray('a00001', { rev: 1 })
    expect(unownedAccountCopy(left)).toBe(true)
    expect(visibleTo(left, null)).toBe(false)
    expect(visibleTo(left, 'uX')).toBe(false)
    expect(draftsOnDeviceSentence([left])).toBeNull()
    const d = await device()
    expect(await d.store.commit({ put: [left] })).toBe(true)
    expect(await d.store.findByServerId('a00001')).toBeNull()
  })

  it('on the desk, the account row shows with its words, and nothing to add', () => {
    const row: AccountDraft = {
      _id: 'a00001',
      title: 'River',
      firstLine: 'X wrote this.',
      words: 3,
      updatedAt: 2,
    }
    const rows = deskDrafts([row], [stray('a00001')], 'uX')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      title: 'River',
      words: 3,
      ownerless: false,
      serverId: 'a00001',
    })
    expect(deskDrafts(undefined, [stray('a00001')], null)).toEqual([])
  })

  it('an earlier editor’s backup, which names its article, still waits for its writer', () => {
    const backup = stray('a00001', { rev: 1, awaitsOwner: 'a00001' })
    expect(unownedAccountCopy(backup)).toBe(false)
  })
})

describe('drafts written signed out at their own address', () => {
  it('are stored, listed, and offered to the account as before', async () => {
    const d = await device()
    const s = await DraftSession.open(opts(d, null, null), {
      kind: 'local',
      localId: newLocalId(),
      fresh: true,
    })
    s.change({ title: 'Mine', doc: doc('Written signed out.') })
    await tick(2_500)
    await s.close()
    const records = await d.store.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ ownerId: null, serverId: null })
    expect(visibleTo(records[0]!, null)).toBe(true)
    expect(deskDrafts([], records, 'uX')[0]).toMatchObject({
      title: 'Mine',
      ownerless: true,
    })
    expect(draftsOnDeviceSentence(records)).not.toBeNull()
  })
})

describe('a copy an earlier version stored', () => {
  it('with words: a draft of this device, opened signed out, on the desk, counted after sign-in, and never sent', async () => {
    const { x, serverId } = await accountDraft()
    let d = await device()
    const left = stray(serverId, {
      rev: 4,
      title: 'Kept',
      doc: doc('Written on the copy.'),
      savedAt: 7,
    })
    expect(await d.store.commit({ put: [left] })).toBe(true)
    d = await reopened(d)
    const records = await d.store.list()
    expect(records).toHaveLength(1)
    const moved = records[0]!
    expect(moved).toMatchObject({
      serverId: null,
      ownerId: null,
      title: 'Kept',
      rev: 4,
      savedAt: 7,
      syncedRev: null,
    })
    expect(isLocalId(moved.localId)).toBe(true)
    expect(documentWords(moved.doc)).toBe('Written on the copy.')
    expect(await d.store.findByServerId(serverId)).toBeNull()

    const s = await DraftSession.open(opts(d, null, null), {
      kind: 'local',
      localId: moved.localId,
    })
    expect(s.status.kind).not.toBe('gone')
    expect(documentWords(s.editorDoc)).toBe('Written on the copy.')
    await s.close()
    expect(deskDrafts(undefined, records, null)[0]).toMatchObject({
      title: 'Kept',
      ownerless: true,
    })
    expect(draftsOnDeviceSentence(records)).not.toBeNull()

    // Signed in as X: X's draft opens with X's words, and the copy is
    // sent nowhere.
    const sent = await sendWaitingDrafts({
      store: d.store,
      userId: 'uX',
      account: x,
      readRow: async (id) => x.row(id),
      open: new Set(),
      storage: d.storage,
    })
    expect(sent).toBe(0)
    const opened = await DraftSession.open(opts(d, 'uX', x), {
      kind: 'account',
      serverId,
    })
    await opened.applyAccountRow(x.row(serverId))
    await tick(2_500)
    expect(opened.status.kind).toBe('saved')
    expect(documentWords(opened.editorDoc)).toBe('X wrote this.')
    expect(documentWords(x.row(serverId)!.content)).toBe('X wrote this.')
    expect(x.creates).toBe(1)
  })

  it('with no words: removed, and its writer opens their draft with no conflict and no second copy', async () => {
    const { x, serverId } = await accountDraft()
    let d = await device()
    expect(await d.store.commit({ put: [stray(serverId, { rev: 2 })] })).toBe(
      true
    )
    d = await reopened(d)
    expect(await d.store.list()).toEqual([])
    const s = await DraftSession.open(opts(d, 'uX', x), {
      kind: 'account',
      serverId,
    })
    await s.applyAccountRow(x.row(serverId))
    await tick(2_500)
    s.change({ doc: doc('X wrote this. And more.') })
    await tick(5_000)
    expect(s.status.kind).toBe('saved')
    expect(documentWords(x.row(serverId)!.content)).toBe(
      'X wrote this. And more.'
    )
    const records = await d.store.list()
    expect(records.map((r) => [r.serverId, r.ownerId, r.title])).toEqual([
      [serverId, 'uX', 'River'],
    ])
  })

  it('in the emergency slot, with IndexedDB or without: one with words is moved, a blank one cleared', async () => {
    for (const idb of [new IDBFactory(), null]) {
      const storage = new MemoryStorage()
      storage.setItem(
        EMERGENCY_KEY,
        JSON.stringify(
          stray('a00001', { rev: 2, title: 'Slot', doc: doc('In the slot.') })
        )
      )
      const store = await openDeviceStore({ indexedDB: idb, storage })
      const records = await store.list()
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({
        serverId: null,
        ownerId: null,
        title: 'Slot',
        rev: 2,
      })
      expect(isLocalId(records[0]!.localId)).toBe(true)
      expect(documentWords(records[0]!.doc)).toBe('In the slot.')

      const blank = new MemoryStorage()
      blank.setItem(EMERGENCY_KEY, JSON.stringify(stray('a00002', { rev: 1 })))
      const empty = await openDeviceStore({ indexedDB: idb, storage: blank })
      expect(readEmergency(blank)).toBeNull()
      expect(
        (await empty.list()).filter((r) => r.title === '' && r.rev === 1)
      ).toEqual([])
    }
  })

  it('run again, or by two pages at once, makes one draft', async () => {
    let d = await device()
    const left = stray('a00001', {
      rev: 3,
      title: 'Twice',
      doc: doc('Once only.'),
    })
    expect(await d.store.commit({ put: [left] })).toBe(true)
    d.storage.setItem(EMERGENCY_KEY, JSON.stringify(left))
    const [a, b] = await Promise.all([
      openDeviceStore({ indexedDB: d.idb, storage: d.storage }),
      openDeviceStore({ indexedDB: d.idb, storage: d.storage }),
    ])
    d = await reopened(d)
    for (const store of [a, b, d.store]) {
      const records = await store.list()
      expect(records.map((r) => [r.serverId, r.title, r.rev])).toEqual([
        [null, 'Twice', 3],
      ])
    }
    expect(readEmergency(d.storage)).toBeNull()
  })

  it('met again once its draft of this device has newer words: the newer words stay', async () => {
    let d = await device()
    const left = stray('a00001', {
      rev: 3,
      title: 'Again',
      doc: doc('As it was.'),
    })
    const since = {
      ...asDeviceDraft(left),
      rev: 5,
      doc: doc('Written since the move.'),
    }
    expect(await d.store.commit({ put: [left, since] })).toBe(true)
    d = await reopened(d)
    const records = await d.store.list()
    expect(records.map((r) => [r.localId, r.serverId, r.rev])).toEqual([
      [since.localId, null, 5],
    ])
    expect(documentWords(records[0]!.doc)).toBe('Written since the move.')
  })
})
