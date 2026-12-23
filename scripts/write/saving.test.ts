import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notSavedText } from '@/components/write/editor/EditorNotices'
import type { JSONContent } from '@tiptap/core'
import {
  DEVICE_SLOW_MS,
  DraftSession,
  announcedKind,
  sendWaitingDrafts,
  statusSentence,
  statusWords,
  type AccountRow,
  type SessionOptions,
} from '../../lib/drafts/session'
import { documentWords } from '../../lib/drafts/documentText'
import {
  emergencyCopies,
  emergencyWrite,
  keptCopy,
  readEmergency,
  recoverEmergency,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import {
  EMERGENCY_KEY,
  MAX_LINEAGE,
  extendLineage,
  fingerprint,
  newLocalId,
  revEntry,
} from '../../lib/drafts/record'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

/** Lets IndexedDB (which runs on real macrotasks) finish its work. */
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

type Setup = {
  store: DeviceStore
  storage: MemoryStorage
  account: FakeAccount
  events: string[]
  options: (over?: Partial<SessionOptions>) => SessionOptions
}

async function setup(): Promise<Setup> {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  const account = new FakeAccount('u1')
  const events: string[] = []
  // Record, in order, what the device stored and what the account was asked.
  const write = store.write.bind(store)
  store.write = async (record, expected) => {
    const result = await write(record, expected)
    if (result.ok) events.push(`device:${documentWords(record.doc)}`)
    return result
  }
  account.onSave = (request) =>
    events.push(`account:${documentWords(request.content)}`)
  return {
    store,
    storage,
    account,
    events,
    options: (over = {}) => ({
      store,
      storage,
      userId: 'u1',
      account,
      ...over,
    }),
  }
}

const newDraft = (s: Setup, over: Partial<SessionOptions> = {}) =>
  DraftSession.open(s.options(over), { kind: 'local', localId: newLocalId() })

async function accountDraft(s: Setup, content: JSONContent) {
  const { id } = await s.account.save({
    localId: newLocalId(),
    id: null,
    baseUpdatedAt: null,
    clientId: null,
    title: 'River',
    content,
  })
  s.account.calls = []
  s.events.length = 0
  const session = await DraftSession.open(s.options(), {
    kind: 'account',
    serverId: id,
  })
  await session.applyAccountRow(s.account.row(id))
  await settle()
  return { id, session }
}

describe('the order of the layers', () => {
  it('a change reaches the device on the next task, so On this device is true when it shows', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Kettle', doc: doc('The kettle knows.') })
    expect(session.status.kind).toBe('unsent')
    await tick(0)
    expect((await s.store.get(session.localId))?.doc).toEqual(
      doc('The kettle knows.')
    )
  })

  it('a page hidden before that write: the words are in the emergency slot at once', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Kettle', doc: doc('The kettle knows.') })
    // No task has run: the device write has not started.
    expect(session.pageHidden()).toBe(true)
    expect(s.storage.getItem(EMERGENCY_KEY)).toContain('The kettle knows.')
  })

  it('stores each change on the device before the account is asked for it', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Kettle', doc: doc('one') })
    await tick(2_000)
    session.change({ doc: doc('one two') })
    await session.saveNow()
    await settle()
    for (const words of ['one', 'one two']) {
      const device = s.events.indexOf(`device:${words}`)
      const asked = s.events.indexOf(`account:${words}`)
      expect(asked, words).toBeGreaterThan(-1)
      expect(device, words).toBeGreaterThan(-1)
      expect(device, words).toBeLessThan(asked)
    }
    expect(session.status.kind).toBe('saved')
  })

  it('asks the account only after a slow device write has finished', async () => {
    const s = await setup()
    const write = s.store.write.bind(s.store)
    let open!: () => void
    const gate = new Promise<void>((resolve) => (open = resolve))
    s.store.write = async (record, expected) => {
      await gate
      return write(record, expected)
    }
    const session = await newDraft(s)
    session.change({ title: 'Kettle', doc: doc('slow disk') })
    await tick(2_000)
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    open()
    await tick(0)
    await tick(2_000)
    expect(s.events).toEqual(['device:slow disk', 'account:slow disk'])
  })

  it('writes the emergency copy at once when the page hides', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Kettle', doc: doc('typed just now') })
    expect(session.pageHidden()).toBe(true)
    expect(readEmergency(s.storage)?.doc).toEqual(doc('typed just now'))
  })

  it('guards leaving only while the device lacks the latest words', async () => {
    const s = await setup()
    const session = await newDraft(s, { account: null, userId: null })
    expect(session.needsLeaveGuard).toBe(false)
    session.change({ doc: doc('a') })
    expect(session.needsLeaveGuard).toBe(true)
    await tick(300)
    expect(session.needsLeaveGuard).toBe(false)
  })
})

describe('one draft per account row', () => {
  it('a save that times out stays pending: the next save waits for it and no second article is made', async () => {
    const s = await setup()
    s.account.mode = 'hang'
    const session = await newDraft(s)
    session.change({ title: 'Slow', doc: doc('first') })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(1)
    await tick(30_000)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'offline',
    })
    session.change({ doc: doc('first second') })
    await tick(2_000)
    await tick(30_000)
    // Still the one create; nothing else sent while it is unanswered.
    expect(s.account.calls).toHaveLength(1)
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    await tick(2_000)
    expect(s.account.creates).toBe(1)
    expect(s.account.rows.size).toBe(1)
    const [row] = [...s.account.rows.values()]
    expect(documentWords(row!.content)).toBe('first second')
    expect(session.serverId).toBe(row!.id)
    expect(session.status.kind).toBe('saved')
  })

  it('a create whose answer was lost in a reload is sent again with the same client id: one article, the latest words', async () => {
    const s = await setup()
    // The create lands; the page reloads before its answer arrives.
    s.account.mode = 'drop'
    const before = await newDraft(s)
    before.change({ title: 'Lost answer', doc: doc('words') })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(1)
    expect(s.account.rows.size).toBe(1)
    s.account.mode = 'ok'
    const after = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: before.localId,
    })
    after.change({ doc: doc('words more') })
    await tick(2_000)
    await tick(0)
    const creates = s.account.calls.filter((c) => c.id === null)
    expect(creates.map((c) => c.clientId)).toEqual([
      before.localId,
      before.localId,
    ])
    expect(s.account.creates).toBe(1)
    expect(s.account.rows.size).toBe(1)
    expect(documentWords(s.account.row(after.serverId!)!.content)).toBe(
      'words more'
    )
    expect(after.status.kind).toBe('saved')
    expect(after.notice).toBeNull()
  })

  it('every update names the account revision it started from', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, doc('v1'))
    const base = s.account.row(id)!.updatedAt
    session.change({ doc: doc('v2') })
    await tick(2_000)
    session.change({ doc: doc('v3') })
    await tick(2_000)
    const updates = s.account.calls.filter((c) => c.id === id)
    expect(updates.map((c) => c.baseUpdatedAt)).toEqual([
      base,
      expect.any(Number),
    ])
    expect(updates[1]!.baseUpdatedAt).toBeGreaterThan(base)
    expect(updates.every((c) => c.clientId === null)).toBe(true)
  })

  it('an update that times out is never overtaken by a later one', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, doc('v1'))
    s.account.mode = 'hang'
    session.change({ doc: doc('v2') })
    await tick(2_000)
    await tick(30_000)
    session.change({ doc: doc('v3') })
    await tick(2_000)
    expect(s.account.calls.map((c) => documentWords(c.content))).toEqual(['v2'])
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    await tick(2_000)
    expect(s.account.calls.map((c) => documentWords(c.content))).toEqual([
      'v2',
      'v3',
    ])
    expect(documentWords(s.account.row(session.serverId!)!.content)).toBe('v3')
  })
})

describe('the account fails', () => {
  it('keeps the words on the device, says so, and saves once the account answers', async () => {
    const s = await setup()
    s.account.mode = 'refuse'
    const session = await newDraft(s)
    session.change({ title: 'Offline', doc: doc('kept here') })
    await tick(2_000)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'failed',
    })
    expect(statusWords(session.status)).toBe('On this device')
    expect(statusSentence(session.status)).toBe(
      'Saved on this device. Not yet saved to your account. Trying again.'
    )
    expect((await s.store.get(session.localId))?.doc).toEqual(doc('kept here'))
    s.account.mode = 'ok'
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    expect(s.account.rows.size).toBe(1)
  })
})

describe('no silent overwrite', () => {
  it('a change made elsewhere while this editor has unsaved words: both are kept', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, doc('shared start'))
    session.change({ doc: doc('this device text') })
    s.account.editElsewhere(id, 'River', doc('other device text'))
    await session.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(session.notice).toEqual({
      kind: 'kept-both',
      title: 'River (this device)',
    })
    expect(documentWords(s.account.row(id)!.content)).toBe('other device text')
    const texts = [...s.account.rows.values()].map((r) =>
      documentWords(r.content)
    )
    expect(texts.sort()).toEqual(['other device text', 'this device text'])
    expect(session.serverId).not.toBe(id)
  })

  it('a change made elsewhere while nothing is unsaved here is shown, not saved back', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, doc('old'))
    const replaced: string[] = []
    session.setReplaceHandler((d) => replaced.push(documentWords(d)))
    s.account.editElsewhere(id, 'River', doc('newer elsewhere'))
    await session.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(replaced).toEqual(['newer elsewhere'])
    expect(s.account.calls).toHaveLength(0)
    expect(s.account.rows.size).toBe(1)
  })

  it('an update over a change made elsewhere that this editor has not heard of is refused: both are kept', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, doc('start'))
    // Another device saves; this editor's subscription has not delivered it.
    s.account.editElsewhere(id, 'River', doc('saved elsewhere'))
    session.change({ doc: doc('typed here') })
    await tick(2_000)
    await tick(0)
    expect(documentWords(s.account.row(id)!.content)).toBe('saved elsewhere')
    expect(session.notice?.kind).toBe('kept-both')
    const texts = [...s.account.rows.values()].map((r) =>
      documentWords(r.content)
    )
    expect(texts.sort()).toEqual(['saved elsewhere', 'typed here'])
  })

  it('when the base must be read and the read fails, the update waits: a failed read is not an absence', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const before = await newDraft(s)
    before.change({ title: 'Lost answer', doc: doc('words') })
    await tick(2_000)
    s.account.mode = 'ok'
    s.account.reads = false
    const after = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: before.localId,
    })
    after.change({ doc: doc('words more') })
    await tick(2_000)
    await tick(0)
    expect(after.status).toMatchObject({
      kind: 'device-only',
      reason: 'failed',
    })
    expect(after.notice).toBeNull()
    expect(s.account.calls.filter((c) => c.id !== null)).toHaveLength(0)
    s.account.reads = true
    await tick(2_000)
    await tick(0)
    expect(after.status.kind).toBe('saved')
    expect(s.account.rows.size).toBe(1)
    expect(documentWords(s.account.row(after.serverId!)!.content)).toBe(
      'words more'
    )
  })

  it('two tabs typing in one draft on one device: both texts are kept', async () => {
    const s = await setup()
    const { id, session: a } = await accountDraft(s, doc('start'))
    const b = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await b.applyAccountRow(s.account.row(id))
    a.change({ doc: doc('tab a') })
    await tick(300)
    b.change({ doc: doc('tab b') })
    await tick(300)
    expect(b.notice?.kind).toBe('kept-both')
    const onDevice = (await s.store.list())
      .map((r) => documentWords(r.doc))
      .sort()
    expect(onDevice).toEqual(['tab a', 'tab b'])
    await tick(2_000)
    await a.applyAccountRow(s.account.row(id))
    const texts = [...s.account.rows.values()].map((r) =>
      documentWords(r.content)
    )
    expect(texts.sort()).toEqual(['tab a', 'tab b'])
  })

  it('opening: a device copy ahead of an unchanged account copy is sent', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, doc('base'))
    s.account.mode = 'refuse'
    session.change({ doc: doc('base and more') })
    await tick(2_000)
    await session.close()
    await session.settled()
    s.account.mode = 'ok'
    const reopened = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    expect(documentWords(reopened.editorDoc)).toBe('base and more')
    await reopened.applyAccountRow(s.account.row(id))
    await tick(0)
    await settle()
    expect(reopened.notice).toBeNull()
    expect(documentWords(s.account.row(id)!.content)).toBe('base and more')
    expect(s.account.rows.size).toBe(1)
  })

  it('opening: device and account both changed since the base: both kept', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, doc('base'))
    s.account.mode = 'refuse'
    session.change({ doc: doc('device words') })
    await tick(2_000)
    await session.close()
    await session.settled()
    s.account.mode = 'ok'
    s.account.editElsewhere(id, 'River', doc('account words'))
    const reopened = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await reopened.applyAccountRow(s.account.row(id))
    await tick(0)
    await settle()
    expect(reopened.notice?.kind).toBe('kept-both')
    const texts = [...s.account.rows.values()].map((r) =>
      documentWords(r.content)
    )
    expect(texts.sort()).toEqual(['account words', 'device words'])
  })
})

describe('what a save sends', () => {
  it('sends the title and the document only, so excerpt, tags, cover image and notes are never touched', async () => {
    const s = await setup()
    const kept = {
      excerpt: 'An excerpt',
      tags: ['rivers', 'winter'],
      coverImage: 'https://example.com/cover.jpg',
      writerNotes: 'remember the bridge',
    }
    const { id, session } = await accountDraft(s, doc('text'))
    s.account.setKept(id, kept)
    session.change({ doc: doc('text changed') })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(1)
    expect(Object.keys(s.account.calls[0]!).sort()).toEqual([
      'baseUpdatedAt',
      'clientId',
      'content',
      'id',
      'localId',
      'title',
    ])
    expect(s.account.row(id)!.kept).toEqual(kept)
  })

  it('sends nothing for a change that leaves the text as the account has it', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, doc('text'))
    session.setShareLine({ text: 'text' })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    expect(session.status.kind).toBe('saved')
    expect((await s.store.get(session.localId))?.shareLine).toEqual({
      text: 'text',
    })
  })

  it('keeps a draft past the limits on the device and says why', async () => {
    const s = await setup()
    const session = await newDraft(s)
    const big = 'x'.repeat(900_000)
    session.change({ title: 'Big', doc: doc(...big.match(/.{1,40000}/g)!) })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'too-large',
      limit: 'size',
    })
    expect((await s.store.get(session.localId))?.rev).toBe(1)
  })

  it('keeps a single paragraph past the reading limit on the device', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Long', doc: doc('y'.repeat(60_000)) })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    expect(session.status).toMatchObject({ reason: 'too-large', limit: 'text' })
  })
})

describe('signed out', () => {
  it('keeps the draft on this device only, and sends it only after the writer adds it', async () => {
    const s = await setup()
    const session = await newDraft(s, { userId: null, account: null })
    expect(statusWords(session.status)).toBe('New draft')
    session.change({ title: 'Morning', doc: doc('signed out words') })
    await tick(2_000)
    expect(session.status.kind).toBe('device')
    expect(statusWords(session.status)).toBe('On this device')
    expect(statusSentence(session.status)).toBe(
      'Saved on this device. Publishing signs you in and keeps it in your account.'
    )
    const stored = await s.store.get(session.localId)
    expect(stored?.ownerId).toBeNull()
    // Signing in alone moves nothing (a shared computer).
    session.setAccount('u1', s.account)
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    await session.addToAccount()
    await settle()
    expect(s.account.creates).toBe(1)
    expect((await s.store.get(session.localId))?.ownerId).toBe('u1')
    expect(session.status.kind).toBe('saved')
  })

  it('does not show a draft that belongs to another account', async () => {
    const s = await setup()
    const mine = await newDraft(s)
    mine.change({ doc: doc('mine') })
    await tick(300)
    const asOther = await DraftSession.open(s.options({ userId: 'u2' }), {
      kind: 'local',
      localId: mine.localId,
    })
    expect(asOther.foreign).toBe(true)
    const signedOut = await DraftSession.open(
      s.options({ userId: null, account: null }),
      { kind: 'local', localId: mine.localId }
    )
    expect(signedOut.foreign).toBe(true)
  })
})

describe('opening never drops words', () => {
  const withFootnote: JSONContent = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Before.' }] },
      { type: 'footnote', content: [{ type: 'text', text: 'A note.' }] },
    ],
  }

  it('holds a draft the editor would cut short, sends nothing, and keeps the original', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, withFootnote)
    expect(session.held).toBe(true)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'held',
    })
    session.change({ doc: doc('typed while held') })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    expect(s.account.row(id)!.content).toEqual(withFootnote)
    expect((await s.store.findByServerId(id))?.original).toEqual(withFootnote)
  })

  it('Keep editing saves the editable part; the original stays on the device', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, withFootnote)
    await session.keepEditing()
    await tick(0)
    await settle()
    expect(documentWords(s.account.row(id)!.content)).toBe('Before.')
    expect((await s.store.findByServerId(id))?.original).toEqual(withFootnote)
  })
})

describe('the device refuses', () => {
  it('falls back to the emergency copy when IndexedDB refuses a write', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    const session = await newDraft(s, { account: null, userId: null })
    session.change({ title: 'Q', doc: doc('in the slot') })
    await tick(300)
    expect(readEmergency(s.storage)?.doc).toEqual(doc('in the slot'))
    expect(session.status.kind).toBe('device')
    expect(session.needsLeaveGuard).toBe(false)
  })

  it('says Not saved when both refuse, and guards leaving until the account has the words', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    s.storage.refuse = true
    s.account.mode = 'refuse'
    const session = await newDraft(s)
    session.change({ title: 'Q', doc: doc('nowhere yet') })
    await tick(2_000)
    expect(statusWords(session.status)).toBe('Not saved')
    expect(statusSentence(session.status)).toBe(
      'Not saved. Keep this page open and try again.'
    )
    expect(announcedKind(session.status)).toBe('not-saved')
    expect(session.needsLeaveGuard).toBe(true)
    s.account.mode = 'ok'
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    expect(session.needsLeaveGuard).toBe(false)
  })
})

describe('drafts waiting on this device', () => {
  it('are sent to the account later, after checking its copy', async () => {
    const s = await setup()
    s.account.mode = 'refuse'
    const session = await newDraft(s)
    session.change({ title: 'Later', doc: doc('waiting') })
    await tick(2_000)
    await session.close()
    await session.settled()
    s.account.mode = 'ok'
    const sent = await sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: async (id) => s.account.row(id) as AccountRow | null,
      open: new Set(),
      storage: s.storage,
    })
    expect(sent).toBe(1)
    expect(s.account.rows.size).toBe(1)
    const record = await s.store.get(session.localId)
    expect(record?.syncedRev).toBe(record?.rev)
  })

  it('are left alone when it is not known which drafts are open', async () => {
    const s = await setup()
    const sent = await sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: async () => null,
      open: null,
    })
    expect(sent).toBe(0)
  })
})

describe('after publishing', () => {
  it('removes this device’s copy once the account holds it, and writes nothing again', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Live', doc: doc('published words') })
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    await session.forget()
    expect(await s.store.get(session.localId)).toBeNull()
    expect(session.locked).toBe(true)
    session.change({ doc: doc('typed after') })
    session.pageHidden()
    await session.close()
    await tick(2_000)
    expect(await s.store.get(session.localId)).toBeNull()
    expect(s.account.calls).toHaveLength(1)
  })

  it('keeps the copy when the account does not hold the latest words', async () => {
    const s = await setup()
    s.account.mode = 'refuse'
    const session = await newDraft(s)
    session.change({ title: 'Live', doc: doc('not there yet') })
    await tick(2_000)
    await session.forget()
    expect((await s.store.get(session.localId))?.doc).toEqual(
      doc('not there yet')
    )
  })
})

/** A draft as the store keeps it, titled "Two tabs". */
const draftRecord = (localId: string, words: string, rev: number) => ({
  localId,
  serverId: null,
  ownerId: 'u1',
  title: 'Two tabs',
  doc: doc(words),
  rev,
  baseUpdatedAt: null,
  baseFingerprint: null,
  shareLine: null,
  savedAt: rev,
  syncedRev: null,
})

describe('a page that leaves holds no store', () => {
  // A page frozen right after it leaves (the back-forward cache) cannot
  // finish a write it began, and that write would keep every other page
  // of this browser from reading a draft until it came back.
  it('a hidden page starts no device write in its own task; the next task does', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Leaving', doc: doc('one') })
    await tick(2_000)
    let started = 0
    const write = s.store.write.bind(s.store)
    const update = s.store.update.bind(s.store)
    s.store.write = (record, expected) => {
      started++
      return write(record, expected)
    }
    s.store.update = (localId, change) => {
      started++
      return update(localId, change)
    }
    session.change({ doc: doc('one two') })
    session.setCaret({ pos: 4, rev: 2, block: 0, size: 7 })
    expect(session.pageHidden()).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(started).toBe(0)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one two')
    await tick(0)
    expect(started).toBeGreaterThan(0)
    expect(documentWords((await s.store.get(session.localId))!.doc)).toBe(
      'one two'
    )
  })

  it('its own words, moved in from the slot by another page, are not taken for another tab’s', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Back', doc: doc('one') })
    await tick(2_000)
    session.change({ doc: doc('one two') })
    // The page is frozen before its own write reads the store: a write it
    // has begun waits until it runs again (on the base, the leave write
    // began at once and landed before another page looked).
    const write = s.store.write.bind(s.store)
    const otherPage: DeviceStore = { ...s.store, write }
    let resume!: () => void
    const frozen = new Promise<void>((done) => (resume = done))
    s.store.write = async (record, expected) => {
      await frozen
      return write(record, expected)
    }
    expect(session.pageHidden()).toBe(true)
    // Another page opens the store while this one is away.
    await recoverEmergency(otherPage, s.storage)
    // This page comes back: its own write runs.
    resume()
    await tick(0)
    await tick(2_000)
    const records = await s.store.list()
    expect(records).toHaveLength(1)
    expect(documentWords(records[0]!.doc)).toBe('one two')
    expect(session.notice).toBeNull()
    session.change({ doc: doc('one two three') })
    await tick(2_000)
    expect(documentWords((await s.store.get(session.localId))!.doc)).toBe(
      'one two three'
    )
    expect(await s.store.list()).toHaveLength(1)
  })

  it('a stalled device write: every newer revision goes to the slot as it is typed', async () => {
    const s = await setup()
    const session = await newDraft(s)
    s.store.write = () => new Promise(() => {})
    session.change({ title: 'Held', doc: doc('one') })
    await tick(DEVICE_SLOW_MS)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one')
    // Typed on while the store is still held: each change reaches the
    // slot on the device write's own debounce, not when the page hides.
    session.change({ doc: doc('one two') })
    await tick(0)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one two')
    session.change({ doc: doc('one two three') })
    await tick(0)
    expect(readEmergency(s.storage)).toMatchObject({
      localId: session.localId,
      rev: 3,
    })
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one two three')
    expect(session.status.kind).toBe('unsent')
    expect(session.needsLeaveGuard).toBe(false)
  })

  it('words typed after a write that does not answer began, and then a pause: the slot holds them all', async () => {
    const s = await setup()
    const session = await newDraft(s)
    s.store.write = () => new Promise(() => {})
    session.change({ title: 'Held', doc: doc('one') })
    await tick(0)
    // Typed on in the first 2 seconds; then nothing more.
    session.change({ doc: doc('one two') })
    await tick(DEVICE_SLOW_MS)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one two')
    expect(session.status.kind).toBe('unsent')
    expect(session.needsLeaveGuard).toBe(false)
  })

  it('words typed after a write that does not answer began, and storage refuses: Not saved', async () => {
    const s = await setup()
    const session = await newDraft(s)
    s.storage.refuse = true
    let answer!: () => void
    const write = s.store.write.bind(s.store)
    s.store.write = (record, expected) =>
      new Promise((done) => {
        answer = () => done(write(record, expected))
      })
    session.change({ title: 'Held', doc: doc('one') })
    await tick(0)
    session.change({ doc: doc('one two') })
    await tick(DEVICE_SLOW_MS)
    expect(session.status).toEqual({ kind: 'not-saved' })
    // The first write lands: the newest words are still not stored.
    answer()
    await tick(0)
    expect(session.status).toEqual({ kind: 'not-saved' })
    answer()
    await tick(0)
    expect(session.status.kind).toBe('saved')
    expect(documentWords((await s.store.get(session.localId))!.doc)).toBe(
      'one two'
    )
  })

  it('a stalled device write puts its words beside another draft’s, never over them', async () => {
    const s = await setup()
    const other = draftRecord(newLocalId(), 'other words', 1)
    emergencyWrite(other, s.storage)
    const session = await newDraft(s)
    s.store.write = () => new Promise(() => {})
    session.change({ title: 'Held', doc: doc('one') })
    await tick(DEVICE_SLOW_MS)
    session.change({ doc: doc('one two') })
    await tick(0)
    expect(
      emergencyCopies(s.storage).map((r) => [r.localId, documentWords(r.doc)])
    ).toEqual([
      [other.localId, 'other words'],
      [session.localId, 'one two'],
    ])
    expect(session.status.kind).toBe('unsent')
    expect(session.needsLeaveGuard).toBe(false)
  })

  it('a device write that does not answer: the words go to the slot', async () => {
    const s = await setup()
    const session = await newDraft(s)
    s.store.write = () => new Promise(() => {})
    session.change({ title: 'Held', doc: doc('held store') })
    await tick(DEVICE_SLOW_MS)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('held store')
    expect(session.status.kind).toBe('unsent')
  })

  it('a device write that does not answer, and storage refuses: Not saved', async () => {
    const s = await setup()
    const session = await newDraft(s)
    s.storage.refuse = true
    s.store.write = () => new Promise(() => {})
    session.change({ title: 'Held', doc: doc('held store') })
    await tick(DEVICE_SLOW_MS - 100)
    expect(session.status.kind).toBe('unsent')
    await tick(200)
    expect(session.status).toEqual({ kind: 'not-saved' })
    expect(session.needsLeaveGuard).toBe(true)
  })

  it('the same revision with other words in the slot: both are kept', async () => {
    const s = await setup()
    const id = newLocalId()
    await s.store.write(draftRecord(id, 'base', 1), null)
    // Two tabs each reached revision 2: tab B stored its words; tab A's
    // are in the slot, and tab A is gone (evicted from the cache).
    await s.store.write(draftRecord(id, 'tab B words', 2), 1)
    emergencyWrite(draftRecord(id, 'tab A words', 2), s.storage)
    await recoverEmergency(s.store, s.storage)
    const all = await s.store.list()
    expect(all.map((r) => documentWords(r.doc)).sort()).toEqual([
      'tab A words',
      'tab B words',
    ])
    const kept = all.find((r) => documentWords(r.doc) === 'tab A words')!
    expect(kept.localId).not.toBe(id)
    expect(kept.title).toBe('Two tabs (this device)')
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('the same revision with the same words in the slot: one copy', async () => {
    const s = await setup()
    const id = newLocalId()
    await s.store.write(draftRecord(id, 'base', 1), null)
    await s.store.write(draftRecord(id, 'same words', 2), 1)
    emergencyWrite(draftRecord(id, 'same words', 2), s.storage)
    await recoverEmergency(s.store, s.storage)
    expect(await s.store.list()).toHaveLength(1)
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('the left tab comes back after its words were kept as a copy: still one copy', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const stored = (await s.store.get(a.localId))!
    a.change({ doc: doc('tab A words') })
    expect(a.pageHidden()).toBe(true)
    // While tab A is away, tab B stores its own revision 2, and a page
    // opens the store: tab A's words are kept as a copy.
    await s.store.write({ ...stored, doc: doc('tab B words'), rev: 2 }, 1)
    await recoverEmergency(s.store, s.storage)
    // Tab A comes back: its late write meets tab B's revision.
    await tick(0)
    await tick(2_000)
    const all = await s.store.list()
    expect(all).toHaveLength(2)
    expect(all.filter((r) => documentWords(r.doc) === 'tab A words')).toEqual([
      expect.objectContaining({ localId: a.localId }),
    ])
    expect(a.notice).toEqual({
      kind: 'kept-both',
      title: 'Two tabs (this device)',
    })
  })

  it('the left tab comes back and keeps its words before any page recovers them: one copy', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const stored = (await s.store.get(a.localId))!
    a.change({ doc: doc('tab A words') })
    expect(a.pageHidden()).toBe(true)
    await s.store.write({ ...stored, doc: doc('tab B words'), rev: 2 }, 1)
    // Tab A comes back first: its late write meets tab B's revision, and
    // it keeps its words as a copy.
    await tick(0)
    await tick(2_000)
    expect(await s.store.list()).toHaveLength(2)
    // Then a page opens the store: the slot's words are kept already.
    await recoverEmergency(s.store, s.storage)
    const all = await s.store.list()
    expect(all.map((r) => documentWords(r.doc)).sort()).toEqual([
      'tab A words',
      'tab B words',
    ])
    expect(readEmergency(s.storage)?.localId).not.toBe(stored.localId)
  })

  it('two pages recover the same forked words at once: one copy', async () => {
    const s = await setup()
    const id = newLocalId()
    await s.store.write(draftRecord(id, 'base', 1), null)
    await s.store.write(draftRecord(id, 'tab B words', 2), 1)
    emergencyWrite(draftRecord(id, 'tab A words', 2), s.storage)
    await Promise.all([
      recoverEmergency(s.store, s.storage),
      recoverEmergency(s.store, s.storage),
    ])
    const all = await s.store.list()
    expect(all.map((r) => documentWords(r.doc)).sort()).toEqual([
      'tab A words',
      'tab B words',
    ])
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('another account’s copy of the same words is never taken for this tab’s', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const stored = (await s.store.get(a.localId))!
    // Another account on this browser keeps a copy with the same words.
    const theirs = {
      ...draftRecord(newLocalId(), 'tab A words', 1),
      ownerId: 'u2',
      title: 'Two tabs (this device)',
    }
    await s.store.write(theirs, null)
    a.change({ doc: doc('tab A words') })
    expect(a.pageHidden()).toBe(true)
    await s.store.write({ ...stored, doc: doc('tab B words'), rev: 2 }, 1)
    await tick(0)
    await tick(2_000)
    const mine = (await s.store.list()).filter(
      (r) => r.ownerId === 'u1' && documentWords(r.doc) === 'tab A words'
    )
    expect(mine).toHaveLength(1)
    expect(mine[0]!.localId).toBe(a.localId)
    expect((await s.store.get(theirs.localId))!.ownerId).toBe('u2')
  })

  it('a stalled write answers while the next one stalls: the newest words still go to the slot at once', async () => {
    const s = await setup()
    const session = await newDraft(s)
    const write = s.store.write.bind(s.store)
    let answer!: () => void
    let calls = 0
    s.store.write = (record, expected) => {
      calls++
      // The first write is held, then answers; the next is held for good.
      if (calls === 1)
        return new Promise((done) => {
          answer = () => done(write(record, expected))
        })
      return new Promise(() => {})
    }
    session.change({ title: 'Held', doc: doc('one') })
    await tick(DEVICE_SLOW_MS)
    session.change({ doc: doc('one two') })
    await tick(0)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one two')
    // The first write lands (revision 1); revision 2 is still only in the
    // slot, and the store is held again.
    answer()
    await tick(0)
    session.change({ doc: doc('one two three') })
    await tick(0)
    expect(documentWords(readEmergency(s.storage)!.doc)).toBe('one two three')
  })

  it('the writer edits the kept copy, then the left tab comes back: the edit stays, and the tab’s words are kept beside it', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const stored = (await s.store.get(a.localId))!
    a.change({ doc: doc('tab A words') })
    expect(a.pageHidden()).toBe(true)
    await s.store.write({ ...stored, doc: doc('tab B words'), rev: 2 }, 1)
    await recoverEmergency(s.store, s.storage)
    const copy = (await s.store.list()).find(
      (r) => r.title === 'Two tabs (this device)'
    )!
    await s.store.write({ ...copy, doc: doc('edited copy'), rev: 2 }, 1)
    // Tab A comes back: its late write meets tab B's revision.
    await tick(0)
    await tick(2_000)
    const all = (await s.store.list()).map((r) => documentWords(r.doc)).sort()
    expect(all).toEqual(['edited copy', 'tab A words', 'tab B words'])
  })

  it('recovery finds the copy’s place taken by an edited copy: the slot’s words go beside it, and the slot is drained', async () => {
    const s = await setup()
    const id = newLocalId()
    await s.store.write(draftRecord(id, 'base', 1), null)
    await s.store.write(draftRecord(id, 'tab B words', 2), 1)
    const held = draftRecord(id, 'tab A words', 2)
    emergencyWrite(held, s.storage)
    // The copy's own place, holding words the writer changed.
    const place = keptCopy(held)
    await s.store.write({ ...place, doc: doc('edited copy') }, null)
    await recoverEmergency(s.store, s.storage)
    const all = (await s.store.list()).map((r) => documentWords(r.doc)).sort()
    expect(all).toEqual(['edited copy', 'tab A words', 'tab B words'])
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('a stalled store that answers, slower than the typing: no "Not saved" while it answers', async () => {
    const s = await setup()
    s.storage.refuse = true
    const session = await newDraft(s)
    const write = s.store.write.bind(s.store)
    let answer!: () => void
    let calls = 0
    s.store.write = (record, expected) => {
      calls++
      if (calls === 1)
        return new Promise((done) => {
          answer = () => done(write(record, expected))
        })
      // Later writes answer, half a second late.
      return new Promise((done) =>
        setTimeout(() => done(write(record, expected)), 500)
      )
    }
    session.change({ title: 'Held', doc: doc('one') })
    await tick(DEVICE_SLOW_MS)
    // Unanswered, and the slot refuses: not saved, truly.
    expect(session.status).toEqual({ kind: 'not-saved' })
    session.change({ doc: doc('one two') })
    answer()
    await tick(0)
    // The store answers again: the newer words are on their way to it.
    expect(session.status.kind).not.toBe('not-saved')
    await tick(500)
    expect(session.status.kind).not.toBe('not-saved')
    expect(documentWords((await s.store.get(session.localId))!.doc)).toBe(
      'one two'
    )
  })

  it('a new draft opens without reading the store', async () => {
    const s = await setup()
    s.store.get = () => new Promise(() => {})
    s.store.findByServerId = () => new Promise(() => {})
    const session = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: newLocalId(),
      fresh: true,
    })
    expect(session.loading).toBe(false)
    expect(session.status.kind).toBe('new')
  })
})

describe('a forked draft’s words, kept in every order of what can happen', () => {
  type Step = 'recover' | 'fork' | 'edit' | 'delete' | 'recover again'
  const all: Step[] = ['recover', 'fork', 'edit', 'delete', 'recover again']
  const orders = (n: number): Step[][] =>
    n === 0
      ? [[]]
      : orders(n - 1).flatMap((head) =>
          all.filter((step) => !head.includes(step)).map((s) => [...head, s])
        )
  const COPY = 'Two tabs (this device)'

  for (const order of [...orders(2), ...orders(3)])
    it(order.join(', '), async () => {
      const s = await setup()
      const a = await newDraft(s)
      a.change({ title: 'Two tabs', doc: doc('base') })
      await tick(2_000)
      const stored = (await s.store.get(a.localId))!
      // Tab A types and is left (frozen); tab B stores its own revision.
      a.change({ doc: doc('tab A words') })
      expect(a.pageHidden()).toBe(true)
      await s.store.write({ ...stored, doc: doc('tab B words'), rev: 2 }, 1)

      // What the store must keep: the words of every kept copy.
      const expected: string[] = []
      let slotHeld = true
      let returned = false
      let edits = 0
      const keepTabA = () => {
        if (!expected.includes('tab A words')) expected.push('tab A words')
      }
      const firstCopy = async () =>
        (await s.store.list()).find((r) => r.title === COPY)

      for (const step of order) {
        if (step === 'recover' || step === 'recover again') {
          await recoverEmergency(s.store, s.storage)
          if (slotHeld) keepTabA()
          slotHeld = false
        } else if (step === 'fork') {
          // Tab A comes back: its late write meets tab B's revision.
          await tick(0)
          await tick(2_000)
          if (!returned) keepTabA()
          returned = true
          slotHeld = false
        } else {
          const copy = await firstCopy()
          if (!copy) continue
          const at = expected.indexOf(documentWords(copy.doc))
          if (step === 'edit') {
            const words = `edit ${++edits}`
            await s.store.write(
              { ...copy, doc: doc(words), rev: copy.rev + 1 },
              copy.rev
            )
            expected[at] = words
          } else {
            await s.store.remove(copy.localId)
            expected.splice(at, 1)
          }
        }
      }

      const records = await s.store.list()
      // No words lost, none brought back.
      expect(
        records
          .filter((r) => r.title === COPY)
          .map((r) => documentWords(r.doc))
          .sort()
      ).toEqual([...expected].sort())
      expect(documentWords((await s.store.get(stored.localId))!.doc)).toBe(
        'tab B words'
      )
      // No identical twins.
      const words = records.map((r) => `${r.title}|${documentWords(r.doc)}`)
      expect(new Set(words).size).toBe(words.length)
      // The slot is drained once its words are kept.
      if (order.some((step) => step !== 'edit' && step !== 'delete'))
        expect(readEmergency(s.storage)).toBeNull()
    })
})

describe('another tab’s version in the slot, and a kept copy the account has', () => {
  const COPY = 'Two tabs (this device)'
  const wordsOf = (r: { doc: JSONContent }) => documentWords(r.doc)
  /** Tab A types and is left; tab B stores its own revision 2. */
  async function forked(s: Setup) {
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const stored = (await s.store.get(a.localId))!
    a.change({ doc: doc('tab A words') })
    expect(a.pageHidden()).toBe(true)
    await s.store.write({ ...stored, doc: doc('tab B words'), rev: 2 }, 1)
    return { a, stored }
  }

  it('signed in: the desk sends the kept copy, then the tab comes back: one copy on the device and one in the account', async () => {
    const s = await setup()
    const { stored } = await forked(s)
    await recoverEmergency(s.store, s.storage)
    await sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: async (id) => s.account.row(id),
      open: new Set([stored.localId]),
      storage: s.storage,
    })
    const sent = (await s.store.list()).filter((r) => r.title === COPY)
    expect(sent.map((r) => r.serverId !== null)).toEqual([true])
    await tick(0)
    await tick(2_000)
    await tick(2_000)
    const copies = (await s.store.list()).filter((r) => r.title === COPY)
    expect(copies.map(wordsOf)).toEqual(['tab A words'])
    const rows = [...s.account.rows.values()].filter((r) => r.title === COPY)
    expect(rows).toHaveLength(1)
  })

  it('a kept copy the account has, changed on another device and pulled back, is not taken for the old words', async () => {
    const s = await setup()
    const { stored } = await forked(s)
    await recoverEmergency(s.store, s.storage)
    await sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: async (id) => s.account.row(id),
      open: new Set([stored.localId]),
      storage: s.storage,
    })
    const copy = (await s.store.list()).find((r) => r.title === COPY)!
    s.account.editElsewhere(copy.serverId!, COPY, doc('changed elsewhere'))
    const pulled = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: copy.localId,
    })
    await pulled.applyAccountRow(s.account.row(copy.serverId!))
    await pulled.close()
    await tick(0)
    await tick(2_000)
    await tick(2_000)
    const words = (await s.store.list())
      .filter((r) => r.title === COPY)
      .map(wordsOf)
      .sort()
    expect(words).toEqual(['changed elsewhere', 'tab A words'])
  })

  it('tab B stores two revisions before any page recovers: tab A’s words are kept beside them', async () => {
    const s = await setup()
    const { stored } = await forked(s)
    await s.store.write({ ...stored, doc: doc('tab B words more'), rev: 3 }, 2)
    await recoverEmergency(s.store, s.storage)
    const all = (await s.store.list())
      .map((r) => `${r.title}|${wordsOf(r)}`)
      .sort()
    expect(all).toEqual([`${COPY}|tab A words`, 'Two tabs|tab B words more'])
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('recovery clears the slot only while it holds the version read: a newer one written meanwhile stays', async () => {
    const s = await setup()
    const id = newLocalId()
    await s.store.write(draftRecord(id, 'base', 1), null)
    await s.store.write(draftRecord(id, 'tab B words', 2), 1)
    const held = draftRecord(id, 'tab A words', 2)
    emergencyWrite(held, s.storage)
    const keep = s.store.keep.bind(s.store)
    s.store.keep = async (copy, from) => {
      const kept = await keep(copy, from)
      // The tab that wrote the slot leaves now, with its next revision.
      expect(
        emergencyWrite(
          {
            ...draftRecord(id, 'tab A newer', 3),
            // Built on its own version in the slot (`revEntry`).
            lineage: [`2:${fingerprint(held.title, held.doc)}`],
          },
          s.storage
        )
      ).toBe('written')
      return kept
    }
    await recoverEmergency(s.store, s.storage)
    const slot = readEmergency(s.storage)!
    expect([wordsOf(slot), slot.rev]).toEqual(['tab A newer', 3])
  })

  it('recovery acts on the slot version it read only while the slot holds it: one cleared meanwhile does not make the record again', async () => {
    const s = await setup()
    const id = newLocalId()
    emergencyWrite(draftRecord(id, 'kept as a copy since', 1), s.storage)
    const get = s.store.get.bind(s.store)
    s.store.get = async (localId) => {
      const stored = await get(localId)
      // The page that put it there keeps these words and clears the slot.
      s.storage.removeItem(EMERGENCY_KEY)
      return stored
    }
    await recoverEmergency(s.store, s.storage)
    expect(await get(id)).toBeNull()
  })

  it('two tabs of one draft while the store is held: the second never writes over the first one’s words in the slot, and says so', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    s.store.write = () => new Promise(() => {})
    a.change({ doc: doc('A one') })
    await tick(DEVICE_SLOW_MS)
    b.change({ doc: doc('B one') })
    await tick(DEVICE_SLOW_MS)
    expect(wordsOf(readEmergency(s.storage)!)).toBe('A one')
    // The place is held by this draft from the other tab, not another draft.
    expect(b.status).toEqual({
      kind: 'not-saved',
      oneSlot: true,
      sameDraft: true,
    })
    expect(b.needsLeaveGuard).toBe(true)
    // Tab A's next words are built on its own: they replace them.
    a.change({ doc: doc('A one two') })
    await tick(DEVICE_SLOW_MS)
    expect(wordsOf(readEmergency(s.storage)!)).toBe('A one two')
  })

  it('two tabs of one draft, the place cleared by the first before the second writes again: the second names no holder', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    s.store.write = () => new Promise(() => {})
    a.change({ doc: doc('A one') })
    await tick(DEVICE_SLOW_MS)
    b.change({ doc: doc('B one') })
    await tick(DEVICE_SLOW_MS)
    expect(b.status).toEqual({
      kind: 'not-saved',
      oneSlot: true,
      sameDraft: true,
    })
    // Tab A clears the place before tab B writes again: B's words are
    // still not saved, and the place no longer shows who held it.
    s.storage.removeItem(EMERGENCY_KEY)
    const status = b.status
    expect(status).toEqual({ kind: 'not-saved', oneSlot: true })
    expect(b.needsLeaveGuard).toBe(true)
    expect(
      notSavedText(status.kind === 'not-saved' ? status.sameDraft : undefined)
    ).toBe(
      'These words are not saved on this device. Keep this page open until it says Saved, or copy your words before you leave.'
    )
    // Its next words take the empty place.
    b.change({ doc: doc('B one two') })
    await tick(DEVICE_SLOW_MS)
    expect(wordsOf(readEmergency(s.storage)!)).toBe('B one two')
  })

  it('the not-saved notice names this draft from another tab only when the read showed it, and never says the storage is full', () => {
    expect(notSavedText(true)).toContain(
      'this draft has unsaved words in another tab'
    )
    for (const said of [notSavedText(true), notSavedText(false)]) {
      expect(said).not.toMatch(/full|another draft holds/)
      expect(said).toMatch(/^These words are not saved on this device/)
    }
  })
})

describe('a device write sent but not answered when the page leaves', () => {
  // A name in a lineage says only that later words were built on that
  // version: it proves which version is older, never that a version was
  // stored. The slot is dropped only for a stored record that is its
  // version, has its words, or was built on it.
  const wordsOf = (r: { doc: JSONContent }) => documentWords(r.doc)
  const signedOut = { account: null, userId: null }
  const never = () => new Promise<never>(() => {})

  /** Revision 1 is stored; revision 2 is sent to the device, where `write`
   * decides what happens to it; revision 3 is typed; the page leaves and
   * is gone (it hears no answer). */
  async function leaveWithWriteSent(s: Setup, write: DeviceStore['write']) {
    const session = await newDraft(s, signedOut)
    session.change({ title: 'Sent', doc: doc('one') })
    await tick(0)
    const stored = (await s.store.get(session.localId))!
    expect(stored.rev).toBe(1)
    s.store.write = write
    session.change({ doc: doc('one two') })
    await tick(0)
    session.change({ doc: doc('one two three') })
    expect(session.pageHidden()).toBe(true)
    return { session, stored }
  }

  it('the write lands: recovery puts the slot’s words in the draft itself, no copy', async () => {
    const s = await setup()
    const base = s.store.write.bind(s.store)
    await leaveWithWriteSent(s, async (record, expected) => {
      await base(record, expected)
      return never()
    })
    expect((await s.store.list()).map(wordsOf)).toEqual(['one two'])
    // The next page loads.
    await recoverEmergency({ ...s.store, write: base }, s.storage)
    const records = await s.store.list()
    expect(records.map(wordsOf)).toEqual(['one two three'])
    expect(records[0]!.rev).toBe(3)
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('the write never lands, or lands after recovery: the slot’s words go in the draft, nothing is dropped', async () => {
    const s = await setup()
    const base = s.store.write.bind(s.store)
    let release!: () => void
    const late = new Promise<void>((done) => (release = done))
    let landed: Awaited<ReturnType<DeviceStore['write']>> | null = null
    await leaveWithWriteSent(s, async (record, expected) => {
      await late
      landed = await base(record, expected)
      return never()
    })
    await recoverEmergency({ ...s.store, write: base }, s.storage)
    expect((await s.store.list()).map(wordsOf)).toEqual(['one two three'])
    expect(readEmergency(s.storage)).toBeNull()
    // The left page's write lands now: it meets the newer revision.
    release()
    await tick(0)
    expect(landed).toMatchObject({ ok: false, reason: 'conflict' })
    const records = await s.store.list()
    expect(records.map(wordsOf)).toEqual(['one two three'])
    expect(records[0]!.rev).toBe(3)
  })

  it('the write is refused: the slot’s words go in the draft, nothing is dropped', async () => {
    const s = await setup()
    const base = s.store.write.bind(s.store)
    await leaveWithWriteSent(s, async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    }))
    await recoverEmergency({ ...s.store, write: base }, s.storage)
    expect((await s.store.list()).map(wordsOf)).toEqual(['one two three'])
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('another tab stores other words at the sent revision: the versions differ, so both are kept', async () => {
    const s = await setup()
    const base = s.store.write.bind(s.store)
    let release!: () => void
    const late = new Promise<void>((done) => (release = done))
    const { session, stored } = await leaveWithWriteSent(
      s,
      async (record, expected) => {
        await late
        await base(record, expected)
        return never()
      }
    )
    // Revision 2 of another tab: the same number, other words. The slot
    // names revision 2 with this page's words, which is not this version.
    await base({ ...stored, doc: doc('one other'), rev: 2 }, 1)
    release()
    await tick(0)
    await recoverEmergency({ ...s.store, write: base }, s.storage)
    const records = await s.store.list()
    expect(records.map(wordsOf).sort()).toEqual(['one other', 'one two three'])
    const draft = records.find((r) => r.localId === session.localId)!
    expect(wordsOf(draft)).toBe('one other')
    expect(readEmergency(s.storage)).toBeNull()
  })

  it('the stored version has fallen off the slot’s names: no proof, so a copy is kept and nothing is dropped', async () => {
    const s = await setup()
    const localId = newLocalId()
    const stored = draftRecord(localId, 'one', 1)
    expect((await s.store.write(stored, null)).ok).toBe(true)
    let lineage = [revEntry(stored)]
    for (let rev = 2; rev < 2 + MAX_LINEAGE; rev++)
      lineage = extendLineage(lineage, [
        revEntry(draftRecord(localId, `one ${rev}`, rev)),
      ])
    expect(lineage).toHaveLength(MAX_LINEAGE)
    expect(lineage).not.toContain(revEntry(stored))
    const slot = {
      ...draftRecord(localId, 'one two', 2 + MAX_LINEAGE),
      lineage,
    }
    expect(emergencyWrite(slot, s.storage)).toBe('written')
    await recoverEmergency(s.store, s.storage)
    const records = await s.store.list()
    expect(records.map(wordsOf).sort()).toEqual(['one', 'one two'])
    expect(readEmergency(s.storage)).toBeNull()
  })

  /** A draft an earlier page stored ("one", revision 1, naming nothing),
   * open in a tab: the version it opens is named by the tab alone. */
  async function openStored(s: Setup) {
    const localId = newLocalId()
    const stored = { ...draftRecord(localId, 'one', 1), ownerId: null }
    expect((await s.store.write(stored, null)).ok).toBe(true)
    const session = await DraftSession.open(s.options(signedOut), {
      kind: 'local',
      localId,
    })
    return { session, stored }
  }

  for (const write of ['lands', 'never lands', 'lands after recovery'])
    it(`one tab stalls and dies, its write ${write}: one record, the newest words, no copy`, async () => {
      const s = await setup()
      const base = s.store.write.bind(s.store)
      const { session, stored } = await openStored(s)
      let release!: () => void
      const late = new Promise<void>((done) => (release = done))
      s.store.write = async (record, expected) => {
        if (write !== 'lands') await late
        if (write !== 'never lands') await base(record, expected)
        return never()
      }
      session.change({ doc: doc('one two') })
      await tick(DEVICE_SLOW_MS)
      session.change({ doc: doc('one two three') })
      await tick(0)
      expect(wordsOf(readEmergency(s.storage)!)).toBe('one two three')
      // The page dies (no answer reaches it); the next page recovers.
      await recoverEmergency({ ...s.store, write: base }, s.storage)
      release()
      await tick(0)
      const records = await s.store.list()
      expect(
        records.map(
          (r) =>
            `${r.localId === stored.localId ? 'draft' : 'copy'}|${wordsOf(r)}`
        )
      ).toEqual(['draft|one two three'])
      expect(readEmergency(s.storage)).toBeNull()
    })

  it('a later slot version not built on the stored one is not opened over it: both are kept', async () => {
    const s = await setup()
    const localId = newLocalId()
    const first = { ...draftRecord(localId, 'one', 1), ownerId: null }
    expect((await s.store.write(first, null)).ok).toBe(true)
    // Another tab stores revision 2 with its own words.
    const other = { ...first, doc: doc('one other'), rev: 2 }
    expect((await s.store.write(other, 1)).ok).toBe(true)
    // This browser's slot: revision 3, built on revision 1 only.
    const slot = {
      ...first,
      doc: doc('one two three'),
      rev: 3,
      lineage: [revEntry(first)],
    }
    expect(emergencyWrite(slot, s.storage)).toBe('written')
    const session = await DraftSession.open(s.options(signedOut), {
      kind: 'local',
      localId,
    })
    expect(wordsOf(session.record)).toBe('one other')
    expect(wordsOf(readEmergency(s.storage)!)).toBe('one two three')
    await session.close()
    await recoverEmergency(s.store, s.storage)
    expect((await s.store.list()).map(wordsOf).sort()).toEqual([
      'one other',
      'one two three',
    ])
    expect(readEmergency(s.storage)).toBeNull()
  })

  for (const n of [MAX_LINEAGE, MAX_LINEAGE + 1, 200])
    it(`${n} slot writes in one stall keep the stored version named: one record, no copy`, async () => {
      const s = await setup()
      const base = s.store.write.bind(s.store)
      const { session, stored } = await openStored(s)
      s.store.write = never
      let words = 'one w1'
      session.change({ doc: doc(words) })
      await tick(DEVICE_SLOW_MS)
      // Each change goes to the slot as it is typed.
      for (let i = 2; i <= n; i++) {
        words += ` w${i}`
        session.change({ doc: doc(words) })
        await tick(0)
      }
      const slot = readEmergency(s.storage)!
      expect(slot.rev).toBe(n + 1)
      expect(wordsOf(slot)).toBe(words)
      expect(slot.lineage!.length).toBeLessThanOrEqual(MAX_LINEAGE)
      expect(slot.lineage).toContain(revEntry(stored))
      expect(session.pageHidden()).toBe(true)
      await recoverEmergency({ ...s.store, write: base }, s.storage)
      const records = await s.store.list()
      expect(
        records.map((r) => `${r.localId === stored.localId}|${wordsOf(r)}`)
      ).toEqual([`true|${words}`])
      expect(readEmergency(s.storage)).toBeNull()
    })

  it('200 refused device writes keep the stored version named: one record, no copy', async () => {
    const s = await setup()
    const base = s.store.write.bind(s.store)
    const { session, stored } = await openStored(s)
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    let words = 'one'
    for (let i = 1; i <= 200; i++) {
      words += ` w${i}`
      session.change({ doc: doc(words) })
      await tick(0)
    }
    const slot = readEmergency(s.storage)!
    expect(wordsOf(slot)).toBe(words)
    expect(slot.lineage).toContain(revEntry(stored))
    expect(session.pageHidden()).toBe(true)
    await recoverEmergency({ ...s.store, write: base }, s.storage)
    const records = await s.store.list()
    expect(
      records.map((r) => `${r.localId === stored.localId}|${wordsOf(r)}`)
    ).toEqual([`true|${words}`])
    expect(readEmergency(s.storage)).toBeNull()
  })
})
