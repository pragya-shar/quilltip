/**
 * An account can already have an article that was made from this draft's id:
 * another tab saved it, and a sign-out cleared this device since. Words typed
 * at that address are new. When their first save fails, the account answers
 * the next one with the older article. Only the same words, or a version that
 * these were built on, show that nothing is lost. Any other article stays as
 * it is, and the page keeps its own version in a draft beside it.
 */
import type { JSONContent } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { newLocalId } from '../../lib/drafts/record'
import { DraftSession } from '../../lib/drafts/session'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((run) => setImmediate(run))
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
})

/** An account with an article made from `localId`, and an empty device. */
async function older(title = 'Trip', content = doc('the old article')) {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  const localId = newLocalId()
  const account = new FakeAccount('u1')
  const { id } = await account.save({
    localId,
    id: null,
    baseUpdatedAt: null,
    clientId: localId,
    title,
    content,
    forAccount: 'u1',
  })
  return { storage, store, localId, account, id }
}

/** The save on its way is lost: it never reaches the account. */
const lose = (account: FakeAccount) => {
  ;(account as unknown as { held: unknown[] }).held = []
}

const WAYS = ['typed signed in', 'added by hand', 'a kept Publish'] as const
type Way = (typeof WAYS)[number]
type World = Awaited<ReturnType<typeof older>>
const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }

const open = (world: World, signedIn: boolean) =>
  DraftSession.open(
    {
      store: world.store,
      storage: world.storage,
      userId: signedIn ? 'u1' : null,
      account: signedIn ? world.account : null,
      sources,
    },
    { kind: 'local', localId: world.localId }
  )

/** The writer asks for the draft to be in their account, as `way` does. */
const ask = (way: Way, session: DraftSession) => {
  if (way === 'added by hand') void session.addToAccount()
  if (way === 'a kept Publish') void session.addToAccount({ forAccount: 'u1' })
}

type Mark = { type: string; attrs?: Record<string, unknown> }
const text = (words: string, ...marks: Mark[]): JSONContent => ({
  type: 'text',
  text: words,
  ...(marks.length ? { marks } : {}),
})
const line = (...content: JSONContent[]): JSONContent => ({
  type: 'paragraph',
  content,
})
const whole = (...content: JSONContent[]): JSONContent => ({
  type: 'doc',
  content,
})
const link = (href: string): Mark => ({ type: 'link', attrs: { href } })
const picture = (name: string): JSONContent => ({
  type: 'resizableImage',
  attrs: { src: `${sources.storageOrigin}/api/storage/${name}` },
})
const heading = (level: number, words: string): JSONContent => ({
  type: 'heading',
  attrs: { level },
  content: [text(words)],
})

type Version = { title: string; doc: JSONContent }
/** What differs, the version on the page, and the account's version. */
const EDITS: [string, Version, Version][] = [
  [
    'other words',
    { title: 'Trip', doc: doc('new words') },
    { title: 'Trip', doc: doc('the old article') },
  ],
  [
    'words taken out',
    { title: 'Trip', doc: doc('Meet today') },
    { title: 'Trip', doc: doc('Meet today at my home') },
  ],
  [
    'words added',
    { title: 'Trip', doc: doc('Meet today at my home') },
    { title: 'Trip', doc: doc('Meet today') },
  ],
  [
    'a shorter title',
    { title: 'Trip', doc: doc('words') },
    { title: 'Trip with family', doc: doc('words') },
  ],
  [
    'another link address',
    {
      title: 'Trip',
      doc: whole(line(text('my source', link('https://example.org/new')))),
    },
    {
      title: 'Trip',
      doc: whole(line(text('my source', link('https://example.org/old')))),
    },
  ],
  [
    'a link taken out',
    { title: 'Trip', doc: whole(line(text('my source'))) },
    {
      title: 'Trip',
      doc: whole(line(text('my source', link('https://example.org/old')))),
    },
  ],
  [
    'a paragraph break',
    { title: 'Trip', doc: doc('One', 'two') },
    { title: 'Trip', doc: doc('One two') },
  ],
  [
    'an empty line',
    { title: 'Trip', doc: doc('One', '', 'two') },
    { title: 'Trip', doc: doc('One', 'two') },
  ],
  [
    'a picture taken out',
    { title: 'Trip', doc: whole(line(text('a')), line(text('b'))) },
    {
      title: 'Trip',
      doc: whole(line(text('a')), picture('one'), line(text('b'))),
    },
  ],
  [
    'a picture moved',
    {
      title: 'Trip',
      doc: whole(picture('one'), line(text('a')), line(text('b'))),
    },
    {
      title: 'Trip',
      doc: whole(line(text('a')), picture('one'), line(text('b'))),
    },
  ],
  [
    'bold taken off',
    { title: 'Trip', doc: whole(line(text('One '), text('two'))) },
    {
      title: 'Trip',
      doc: whole(line(text('One '), text('two', { type: 'bold' }))),
    },
  ],
  [
    'a heading made smaller',
    { title: 'Trip', doc: whole(heading(3, 'Part one')) },
    { title: 'Trip', doc: whole(heading(2, 'Part one')) },
  ],
  [
    'two sentences the other way round',
    { title: 'Trip', doc: doc('We left. It rained.') },
    { title: 'Trip', doc: doc('It rained. We left.') },
  ],
  [
    'a doubled word made one',
    { title: 'Trip', doc: doc('very late') },
    { title: 'Trip', doc: doc('very very late') },
  ],
]

/** The page has its own version, in a draft of its own that the account has
 * too, and says that both are kept. The account's article is as it was. */
async function bothKept(
  world: World,
  session: DraftSession,
  here: Version,
  there: Version
) {
  const title = `${here.title} (this device)`
  expect(session.editorDoc).toEqual(here.doc)
  expect(session.record.title).toBe(title)
  expect(session.notice?.kind).toBe('kept-both')
  const { account, store, storage } = world
  expect(account.rows.get(world.id)).toMatchObject({
    title: there.title,
    content: there.doc,
  })
  const mine = [...account.rows.values()].filter((row) => row.id !== world.id)
  expect(mine).toMatchObject([{ title, content: here.doc }])
  expect(await store.list()).toMatchObject([
    { title, doc: here.doc, serverId: mine[0]!.id },
  ])
  // After a reload too, from this device alone.
  const again = await DraftSession.open(
    { store, storage, userId: 'u1', account: null, sources },
    { kind: 'local', localId: session.record.localId }
  )
  expect(again.editorDoc).toEqual(here.doc)
  expect(again.record.title).toBe(title)
}

describe.each(WAYS)('%s', (way) => {
  describe.each(EDITS)('%s', (_, here, there) => {
    it('the first save is refused, and the next one is answered with the older article', async () => {
      const world = await older(there.title, there.doc)
      const session = await open(world, way === 'typed signed in')
      session.change(here)
      await settle()
      world.account.mode = 'refuse'
      session.setAccount('u1', world.account)
      ask(way, session)
      await tick(3_000)
      world.account.mode = 'ok'
      // The same writer asks once more, on the same page.
      ask(way, session)
      await tick(31_000)
      void session.saveNow()
      await tick(60_000)
      await bothKept(world, session, here, there)
    })

    it('the first save is lost with its page', async () => {
      const world = await older(there.title, there.doc)
      const before = await open(world, way === 'typed signed in')
      before.change(here)
      await settle()
      world.account.mode = 'hang'
      before.setAccount('u1', world.account)
      ask(way, before)
      await tick(3_000)
      lose(world.account)
      vi.clearAllTimers()
      world.account.mode = 'ok'
      const session = await open(world, true)
      ask(way, session)
      await tick(31_000)
      void session.saveNow()
      await tick(60_000)
      await bothKept(world, session, here, there)
    })
  })

  it.each(EDITS)(
    'the older article has the very same version (%s): one draft',
    async (_, here) => {
      const world = await older(here.title, here.doc)
      const session = await open(world, way === 'typed signed in')
      session.change(here)
      await settle()
      world.account.mode = 'refuse'
      session.setAccount('u1', world.account)
      ask(way, session)
      await tick(3_000)
      world.account.mode = 'ok'
      ask(way, session)
      await tick(31_000)
      void session.saveNow()
      await tick(60_000)
      expect(session.editorDoc).toEqual(here.doc)
      expect(session.record.title).toBe(here.title)
      expect(session.record.serverId).toBe(world.id)
      expect(session.notice).toBeNull()
      expect(world.account.rows.size).toBe(1)
      expect(await world.store.list()).toHaveLength(1)
    }
  )
})

describe('the first save arrives, and its answer is lost', () => {
  /** The account then has `there`, saved on another device; undefined: what
   * this page sent. The page opens again. */
  async function openedAgain(here: Version, there?: Version) {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const account = new FakeAccount('u1')
    const world = { storage, store, localId: newLocalId(), account, id: '' }
    const before = await open(world, true)
    before.change(here)
    account.mode = 'drop'
    await tick(3_000)
    vi.clearAllTimers()
    world.id = [...account.rows.keys()][0]!
    if (there) account.editElsewhere(world.id, there.title, there.doc)
    account.mode = 'ok'
    const session = await open(world, true)
    await tick(31_000)
    void session.saveNow()
    await tick(60_000)
    return { world, session }
  }

  it.each(EDITS)(
    'nothing changed elsewhere (%s): one draft, and no notice',
    async (_, here) => {
      const { world, session } = await openedAgain(here)
      expect(session.editorDoc).toEqual(here.doc)
      expect(session.record.title).toBe(here.title)
      expect(session.notice).toBeNull()
      expect(world.account.rows.size).toBe(1)
    }
  )

  // Both ways round: nothing shows which of the two the writer meant.
  it.each([
    ...EDITS,
    ...EDITS.map(([name, here, there]): (typeof EDITS)[number] => [
      `${name}, the other way round`,
      there,
      here,
    ]),
  ])(
    'changed on another device since (%s): both are kept',
    async (_, here, there) => {
      const { world, session } = await openedAgain(here, there)
      await bothKept(world, session, here, there)
    }
  )
})
