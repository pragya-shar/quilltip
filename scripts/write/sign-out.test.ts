import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftsOnDeviceStep } from '../../lib/drafts/afterSignIn'
import { deskDrafts } from '../../lib/drafts/desk'
import {
  emergencyCopies,
  emergencyWrite,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import {
  claimBackups,
  deviceRecords,
  pruneRecords,
} from '../../lib/drafts/maintenance'
import { newLocalId, type DraftRecord } from '../../lib/drafts/record'
import { setCurrentWriter } from '../../lib/drafts/currentWriter'
import { DraftSession, sendWaitingDrafts } from '../../lib/drafts/session'
import { signOutWarning, unsavedWordsSentence } from '../../lib/drafts/signOut'
import { runSignOutCleanups, signOutWarnings } from '../../shell/signOut'
import {
  SIGNED_IN_MARKER,
  markSignedIn,
  settleSignedOut,
} from '../../shell/signOut/session'
import { cleanups, warnings } from '../../shell/signOut/write'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

let store: DeviceStore
vi.mock('../../lib/drafts/openStore', () => ({
  deviceStore: () => Promise.resolve(store),
}))

const record = (over: Partial<DraftRecord> = {}): DraftRecord => ({
  localId: newLocalId(),
  serverId: null,
  ownerId: 'u1',
  title: 'A small thing',
  doc: doc('The kettle knows before I do.'),
  rev: 2,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: 1,
  syncedRev: 1,
  ...over,
})

const ONE =
  'One draft has words saved only on this device, not yet in your account. It stays here, and you see it when you sign in again.'

describe('the warning before sign-out', () => {
  beforeEach(async () => {
    store = (await freshStore(null)).store
    setCurrentWriter(null)
  })

  it('says how many drafts hold words the account lacks, and that they stay', () => {
    expect(unsavedWordsSentence(0)).toBeNull()
    expect(unsavedWordsSentence(1)).toBe(ONE)
    expect(unsavedWordsSentence(3)).toBe(
      '3 drafts have words saved only on this device, not yet in your account. They stay here, and you see them when you sign in again.'
    )
  })

  it('counts only the writer signed in now, and only words the account lacks', async () => {
    await store.write(record(), null)
    await store.write(record({ rev: 2, syncedRev: 2 }), null)
    await store.write(record({ ownerId: 'u2' }), null)
    setCurrentWriter('u1')
    expect(await signOutWarning()).toBe(ONE)
    await store.write(record(), null)
    expect(await signOutWarning()).toMatch(/^2 drafts have words/)
    setCurrentWriter('u3')
    expect(await signOutWarning()).toBeNull()
  })

  it('says nothing when Write never saw a writer, or when the account holds everything', async () => {
    await store.write(record(), null)
    expect(await signOutWarning()).toBeNull()
    setCurrentWriter('u1')
    await store.write(record({ ownerId: 'u1', rev: 1, syncedRev: 1 }), null)
    expect(await signOutWarning()).toBe(ONE)
  })

  it('after a fresh load on another surface: the writer the shell names is warned', async () => {
    await store.write(record(), null)
    // Write never ran on this page: it knows no writer.
    expect(await signOutWarning()).toBeNull()
    expect(await signOutWarning('u1')).toBe(ONE)
    expect(await signOutWarning('u2')).toBeNull()
    // The shell's answer wins over the writer Write last saw.
    setCurrentWriter('u2')
    expect(await signOutWarning('u1')).toBe(ONE)
  })

  it('through the shell, which names who signs out: told after a fresh load, never for another account, silent with nothing unsent', async () => {
    // A fresh load on another surface: Write never ran, it knows no writer.
    await store.write(record(), null)
    expect(await signOutWarnings(warnings, 800, { userId: 'u1' })).toEqual([
      ONE,
    ])
    // Another account signing out: the first writer's drafts never count.
    expect(await signOutWarnings(warnings, 800, { userId: 'u2' })).toEqual([])
    // Not known in time: Write's own last writer, if any.
    expect(await signOutWarnings(warnings, 800, { userId: null })).toEqual([])
    // Everything in the account: nothing to say.
    store = (await freshStore(null)).store
    await store.write(record({ rev: 2, syncedRev: 2 }), null)
    expect(await signOutWarnings(warnings, 800, { userId: 'u1' })).toEqual([])
  })

  it('reaches the shell: its registered check returns the sentence', async () => {
    await store.write(record(), null)
    setCurrentWriter('u1')
    expect(warnings.map((w) => w.name)).toEqual([
      'words saved only on this device',
    ])
    expect(await signOutWarnings(warnings)).toEqual([ONE])
  })
})

/**
 * The page went between the end of the session and the end of the clean-up:
 * the first writer's drafts and the marker are still in this browser, and no
 * signed-out page loads before somebody else signs in.
 */
describe('a sign-out whose clean-up was cut off, and then another person', () => {
  const TOKEN = '__convexAuthJWT_example'
  const title = (r: { title: string }) => r.title
  let storage: MemoryStorage

  beforeEach(async () => {
    storage = new MemoryStorage()
    vi.stubGlobal('localStorage', storage)
    store = (await freshStore(storage)).store
    setCurrentWriter(null)
    // In the account; not yet in it; and one that only the slot holds.
    await store.write(
      record({ title: 'Saved', serverId: 'a00001', syncedRev: 2 }),
      null
    )
    await store.write(record({ title: 'Waiting' }), null)
    emergencyWrite(record({ title: 'In the slot' }), storage)
    markSignedIn(storage)
  })
  afterEach(() => vi.unstubAllGlobals())

  const held = async () =>
    (await deviceRecords(store, storage)).map(title).sort()
  const cleanUp = () =>
    settleSignedOut(storage, (after) => runSignOutCleanups(cleanups, after))

  it('shows them no word, title or number of it, and sends none of it', async () => {
    storage.setItem(TOKEN, 'the second person')
    // Their page finishes nothing: it is signed in.
    expect(await cleanUp()).toBe(false)
    expect(storage.getItem(SIGNED_IN_MARKER)).toBe('1')
    expect(await held()).toEqual(['In the slot', 'Saved', 'Waiting'])

    const records = await deviceRecords(store, storage)
    expect(deskDrafts([], records, 'u2')).toEqual([])
    expect(deskDrafts([], records, null)).toEqual([])
    expect(await draftsOnDeviceStep.run()).toBeNull()
    expect(await signOutWarnings(warnings, 800, { userId: 'u2' })).toEqual([])
    const account = new FakeAccount('u2')
    for (const { localId, serverId } of records) {
      const as = { store, userId: 'u2', account, storage }
      const targets = [
        { kind: 'local' as const, localId },
        ...(serverId ? [{ kind: 'account' as const, serverId }] : []),
      ]
      for (const target of targets) {
        const opened = await DraftSession.open(as, target)
        expect(opened.foreign).toBe(true)
        await opened.close()
      }
    }
    const open = new Set<string>()
    const readRow = async () => null
    expect(
      await sendWaitingDrafts({
        store,
        userId: 'u2',
        account,
        readRow,
        open,
        storage,
      })
    ).toBe(0)
    expect(await claimBackups(store, 'u2', new Set(['a00001']))).toBe(0)
    expect(await pruneRecords(store, 'u2', open)).toBe(0)
    expect(account.calls).toEqual([])
    expect(await held()).toEqual(['In the slot', 'Saved', 'Waiting'])
  })

  it('goes with their own sign-out: what the first account has leaves, the rest waits for its writer alone', async () => {
    storage.setItem(TOKEN, 'the second person')
    expect(await cleanUp()).toBe(false)
    storage.removeItem(TOKEN)
    expect(await cleanUp()).toBe(true)
    expect(storage.getItem(SIGNED_IN_MARKER)).toBeNull()
    expect(await held()).toEqual(['In the slot', 'Waiting'])
    expect(emergencyCopies(storage).map(title)).toEqual(['In the slot'])
    const records = await deviceRecords(store, storage)
    expect(deskDrafts([], records, 'u2')).toEqual([])
    expect(deskDrafts([], records, 'u1').map(title).sort()).toEqual([
      'In the slot',
      'Waiting',
    ])
  })
})
