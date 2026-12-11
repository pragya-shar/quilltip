/**
 * An account's draft opened with no one signed in: nothing of it is
 * stored on this device, so once its writer signs in their words open, and
 * another account finds it not here. A device record never holds an
 * account's draft unless that account made it, so the desk never shows an
 * empty copy over the account's row, and "Add to your account" never sends
 * one. Drafts written signed out at their own address keep working.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftSession, type SessionOptions } from '../../lib/drafts/session'
import { documentWords } from '../../lib/drafts/documentText'
import {
  emergencyWrite,
  readEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { deskDrafts, type AccountDraft } from '../../lib/drafts/desk'
import { draftsOnDeviceSentence } from '../../lib/drafts/afterSignIn'
import {
  EMERGENCY_KEY,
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

type Device = { store: DeviceStore; storage: MemoryStorage }
async function device(): Promise<Device> {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  return { store, storage }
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
