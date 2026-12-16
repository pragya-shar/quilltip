import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceStore } from '../../lib/drafts/deviceStore'
import { newLocalId, type DraftRecord } from '../../lib/drafts/record'
import { setCurrentWriter } from '../../lib/drafts/currentWriter'
import { signOutWarning, unsavedWordsSentence } from '../../lib/drafts/signOut'
import { signOutWarnings } from '../../shell/signOut'
import { warnings } from '../../shell/signOut/write'
import { doc, freshStore } from './helpers'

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
