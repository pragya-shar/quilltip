/**
 * The drafts written signed out, on the desk of a signed-in writer: only
 * those they chose go to their account, and only as the desk showed them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addChosen } from '../../lib/drafts/addChosen'
import { deskDrafts } from '../../lib/drafts/desk'
import { deviceRecords } from '../../lib/drafts/maintenance'
import { notAddedText } from '../../lib/drafts/notAdded'
import {
  newLocalId,
  sameDraft,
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
afterEach(() => vi.useRealTimers())

const guests = (title: string, text: string): DraftRecord => ({
  localId: newLocalId(),
  serverId: null,
  ownerId: null,
  title,
  doc: doc(text),
  rev: 3,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: 1_700_000_000_000,
  syncedRev: null,
})

/** A browser with these drafts, and Ada's account beside it. */
async function desk(...drafts: DraftRecord[]) {
  const storage = new MemoryStorage()
  const { store, idb } = await freshStore(storage)
  await putStored(idb, ...drafts)
  const account = new FakeAccount('uA')
  const options = { store, storage, userId: 'uA', account }
  const listed = () => deviceRecords(store, storage)
  const add = async (records: DraftRecord[]) => {
    const missed = await addChosen(options, records)
    await tick(60_000)
    return missed
  }
  return { store, storage, idb, account, options, listed, add }
}
const titles = (account: FakeAccount) =>
  [...account.rows.values()].map((r) => r.title).sort()

describe('drafts written signed out, added from the desk', () => {
  it('only the chosen one goes; the other stays without an owner, to the letter', async () => {
    const trip = guests('Trip', 'To the sea.')
    const list = guests('List', 'Bread.')
    const at = await desk(trip, list)
    const before = await at.store.get(list.localId)
    const records = await at.listed()
    expect(
      await at.add(records.filter((r) => r.localId === trip.localId))
    ).toEqual([])
    expect(titles(at.account)).toEqual(['Trip'])
    expect(await at.store.get(trip.localId)).toMatchObject({
      ownerId: 'uA',
      serverId: 'a00001',
    })
    expect(await at.store.get(list.localId)).toEqual(before)
  })

  it('her own version of it is not in that list, and does not go with it', async () => {
    const trip = guests('Trip', 'To the sea.')
    const at = await desk(trip)
    const page = await DraftSession.open(at.options, {
      kind: 'local',
      localId: trip.localId,
    })
    page.change({ doc: doc('To the sea.', 'And back.') })
    await tick(1_000)
    await page.close()
    const records = await at.listed()
    expect(records).toHaveLength(2)
    const offered = deskDrafts([], records, 'uA').filter(
      (d) => d.ownerless && !d.own
    )
    expect(offered.map((d) => d.localId)).toEqual([trip.localId])

    expect(
      await at.add(records.filter((r) => r.localId === trip.localId))
    ).toEqual([])
    expect(at.account.creates).toBe(1)
    expect([...at.account.rows.values()][0]!.content).toEqual(
      doc('To the sea.')
    )
    const own = (await at.listed()).filter((r) => r.localId !== trip.localId)
    expect(own).toHaveLength(1)
    expect(own[0]).toMatchObject({ ownerId: 'uA', serverId: null })
  })

  it.each([
    ['its text', { doc: doc('To the sea. Tomorrow.') }],
    ['its title', { title: 'Trip home' }],
    ['the sentence for its card', { shareLine: { text: 'To the sea.' } }],
  ])(
    'changed in %s since the desk listed it: it stays, and the desk says so',
    async (_, change) => {
      const trip = guests('Trip', 'To the sea.')
      const at = await desk(trip)
      const records = await at.listed()
      await putStored(at.idb, { ...trip, ...change, rev: 4 })
      expect(await at.add(records)).toEqual([{ title: 'Trip', why: 'changed' }])
      expect(at.account.calls).toEqual([])
      expect(await at.store.get(trip.localId)).toMatchObject({
        ...change,
        ownerId: null,
      })
    }
  )

  it('stored again with the same words: it goes', async () => {
    const trip = guests('Trip', 'To the sea.')
    const at = await desk(trip)
    const records = await at.listed()
    await putStored(at.idb, { ...trip, savedAt: trip.savedAt + 5_000 })
    expect(await at.add(records)).toEqual([])
    expect(titles(at.account)).toEqual(['Trip'])
  })

  it('gone since the desk listed it: no empty article, and the desk says so', async () => {
    const trip = guests('', 'To the sea.')
    const list = guests('List', 'Bread.')
    const at = await desk(trip, list)
    const records = await at.listed()
    await at.store.remove(trip.localId)
    expect(await at.add(records)).toEqual([{ title: 'Untitled', why: 'gone' }])
    expect(titles(at.account)).toEqual(['List'])
  })
})

describe('whether a draft is still the one the desk showed', () => {
  const link = { href: 'https://example.com', target: null }
  const draft: DraftRecord = {
    ...guests('Trip', 'by train'),
    doc: { type: 'doc', content: [{ type: 'link', attrs: link }] },
    original: doc('by train, first'),
    kept: { excerpt: 'A trip', tags: ['rail', 'sea'] },
    shareLine: { text: 'by train', startOffset: 0, occurrences: 1 },
  }

  it('the same, written again later: another time, another order of keys, a field that is not set', () => {
    const turned = { target: null, href: 'https://example.com', rel: undefined }
    expect(
      sameDraft(draft, {
        ...draft,
        rev: 9,
        savedAt: draft.savedAt + 60_000,
        caret: { rev: 9, pos: 2, block: 0, size: 8 },
        doc: { content: [{ attrs: turned, type: 'link' }], type: 'doc' },
      })
    ).toBe(true)
  })

  it.each<[string, Partial<DraftRecord>]>([
    ['title', { title: 'Trip ' }],
    ['a link', { doc: { type: 'doc', content: [{ type: 'link' }] } }],
    ['one paragraph more', { doc: doc('by train', '') }],
    ['the sentence chosen', { shareLine: null }],
    ['the first text', { original: doc('by train') }],
    ['no first text', { original: undefined }],
    ['a tag', { kept: { excerpt: 'A trip', tags: ['rail'] } }],
  ])('not the same: %s', (_, change) => {
    expect(sameDraft(draft, { ...draft, ...change })).toBe(false)
    expect(sameDraft({ ...draft, ...change }, draft)).toBe(false)
  })
})

describe('what the desk says of a draft that was not added', () => {
  it.each([
    [[], null],
    [
      [{ title: 'Trip', why: 'kept' as const }],
      '“Trip” was not added to your account. It is still on this device.',
    ],
    [
      [{ title: 'Trip', why: 'changed' as const }],
      '“Trip” was not added to your account. It has changed on this device since this page listed it.',
    ],
    [
      [{ title: 'Trip', why: 'gone' as const }],
      '“Trip” was not added to your account. It is not on this device any more.',
    ],
    [
      [
        { title: 'Trip', why: 'gone' as const },
        { title: 'List', why: 'changed' as const },
      ],
      '2 drafts were not added to your account. They have changed since this page listed them, or are not on this device any more.',
    ],
  ])('%j', (drafts, text) => {
    expect(notAddedText(drafts)).toBe(text)
  })
})
