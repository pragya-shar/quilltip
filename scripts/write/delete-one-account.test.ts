/**
 * Two accounts can hold one draft of this browser under the same id: each
 * added it in a tab of its own. What one of them deletes is their draft. The
 * other's words stay, in the store and in the emergency copy.
 */
import { describe, expect, it } from 'vitest'
import {
  emergencyCopies,
  emergencyWrite,
  openDeviceStore,
} from '../../lib/drafts/deviceStore'
import { deskDrafts, type AccountDraft } from '../../lib/drafts/desk'
import { documentWords } from '../../lib/drafts/documentText'
import { removeDeleted } from '../../lib/drafts/maintenance'
import { newLocalId, type DraftRecord } from '../../lib/drafts/record'
import { MemoryStorage, doc, freshStore, putStored } from './helpers'

const record = (over: Partial<DraftRecord>): DraftRecord => ({
  localId: newLocalId(),
  serverId: null,
  ownerId: null,
  title: 'Letters',
  doc: doc('words'),
  rev: 2,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: 1,
  syncedRev: null,
  ...over,
})
const words = (records: DraftRecord[]) =>
  records.map((r) => documentWords(r.doc))

/** Ada's row on her desk, with this device's copy of the draft. */
const adasRow = (hers: DraftRecord) => {
  const listed: AccountDraft = {
    _id: 'a1',
    title: 'Letters',
    firstLine: 'hers',
    words: 1,
    updatedAt: 1,
    clientId: hers.localId,
  }
  const [row] = deskDrafts(hers.serverId ? [listed] : [], [hers], 'uA')
  expect(row).toMatchObject({ localId: hers.localId, serverId: hers.serverId })
  return row!
}

const HERS = {
  'in her account': { serverId: 'a1', ownerId: 'uA', syncedRev: 2 },
  'in her account, with words it lacks': { serverId: 'a1', ownerId: 'uA' },
  'not in her account yet': { ownerId: 'uA' },
  'waiting for her press': { ownerId: 'uA', askedToAdd: true as const },
}
const HIS = {
  'on its way to his account': { ownerId: 'uB' },
  'waiting for his press': { ownerId: 'uB', askedToAdd: true as const },
  'in his account': { ownerId: 'uB', serverId: 'b1' },
}

describe.each(Object.entries(HERS))('Ada deletes a draft %s', (_, mine) => {
  const hers = record({ ...mine, doc: doc('hers') })

  it('it goes, from the store and from the emergency copy', async () => {
    const storage = new MemoryStorage()
    const { store, idb } = await freshStore(storage)
    await putStored(idb, hers)
    emergencyWrite({ ...hers, rev: 3, syncedRev: null }, storage)
    await removeDeleted(store, storage, adasRow(hers))
    expect(await store.list()).toEqual([])
    expect(emergencyCopies(storage)).toEqual([])
    const next = await openDeviceStore({ indexedDB: idb, storage })
    expect(await next.list()).toEqual([])
  })

  it.each(Object.entries(HIS))('Ben’s, %s, stays', async (_name, his) => {
    const row = adasRow(hers)
    const bens = record({ ...his, localId: hers.localId, doc: doc('his') })
    const inStore = await freshStore(new MemoryStorage())
    await putStored(inStore.idb, bens)
    await removeDeleted(inStore.store, new MemoryStorage(), row)
    expect(words(await inStore.store.list())).toEqual(['his'])

    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    emergencyWrite(bens, storage)
    await removeDeleted(store, storage, row)
    expect(words(emergencyCopies(storage))).toEqual(['his'])
  })
})

it('a draft written signed out: only that one goes, no account’s', async () => {
  const guests = record({ doc: doc('signed out') })
  const [row] = deskDrafts([], [guests], 'uA')
  const { store, idb } = await freshStore(new MemoryStorage())
  await putStored(idb, record({ localId: guests.localId, ownerId: 'uA' }))
  await removeDeleted(store, null, row!)
  expect(await store.list()).toHaveLength(1)
  await putStored(idb, guests)
  await removeDeleted(store, null, row!)
  expect(await store.list()).toEqual([])
})

it('a copy of her draft from before she added it goes with it', async () => {
  const hers = record({ ...HERS['in her account'], doc: doc('hers') })
  const storage = new MemoryStorage()
  const { store, idb } = await freshStore(storage)
  await putStored(idb, hers)
  emergencyWrite(
    record({ localId: hers.localId, rev: 1, doc: doc('hers') }),
    storage
  )
  await removeDeleted(store, storage, adasRow(hers))
  expect(emergencyCopies(storage)).toEqual([])
  const next = await openDeviceStore({ indexedDB: idb, storage })
  expect(await next.list()).toEqual([])
})

it('her account has the draft by the time the delete ends: it stays', async () => {
  const hers = record(HERS['waiting for her press'])
  const row = adasRow(hers)
  const { store, idb } = await freshStore(new MemoryStorage())
  await putStored(
    idb,
    record({ ...HERS['in her account'], localId: hers.localId })
  )
  await removeDeleted(store, null, row)
  expect(await store.list()).toHaveLength(1)
})
