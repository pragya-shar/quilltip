import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JSONContent } from '@tiptap/core'
import { DraftSession, type SessionOptions } from '../../lib/drafts/session'
import { draftStoredNow } from '../../lib/drafts/storedNow'
import { newLocalId } from '../../lib/drafts/record'
import { draftSaved, watchDraftSafety } from '../../shell/draftSafety'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

// "Your draft is saved." on a notice that asks for a reload
// (SheetLoadBoundary) is said only when this check answers true: the draft's
// latest words are stored now, on this device or in the account.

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

async function setup() {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  const account = new FakeAccount('u1')
  const options = (over: Partial<SessionOptions> = {}): SessionOptions => ({
    store,
    storage,
    userId: 'u1',
    account,
    ...over,
  })
  return { store, storage, account, options }
}

/** What the notice is told: the check, raced against its 2 s wait. */
async function noticeHears(session: DraftSession): Promise<boolean | null> {
  const unwatch = watchDraftSafety(() => draftStoredNow(session))
  const answer = draftSaved()
  await tick(2_100)
  unwatch()
  return answer
}

describe('the check behind "Your draft is saved."', () => {
  it('words stored on the device: true', async () => {
    const s = await setup()
    const session = await DraftSession.open(
      s.options({ account: null, userId: null }),
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Kettle', doc: doc('typed just now') })
    expect(await noticeHears(session)).toBe(true)
  })

  it('a device write that does not answer: false, after the wait', async () => {
    const s = await setup()
    const session = await DraftSession.open(
      s.options({ account: null, userId: null }),
      { kind: 'local', localId: newLocalId() }
    )
    s.store.write = () => new Promise(() => {})
    session.change({ title: 'Held', doc: doc('held store') })
    expect(await noticeHears(session)).toBe(false)
  })

  it('a refused device write with the words in the slot: true', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    const session = await DraftSession.open(
      s.options({ account: null, userId: null }),
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'Q', doc: doc('in the slot') })
    expect(await noticeHears(session)).toBe(true)
  })

  it('a refused device write and a slot that refuses too: false', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    s.storage.refuse = true
    s.account.mode = 'refuse'
    const session = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: newLocalId(),
    })
    session.change({ title: 'Q', doc: doc('nowhere yet') })
    expect(await noticeHears(session)).toBe(false)
  })

  it('two tabs of one draft and refused device writes: true for the tab whose words the slot holds, false for the other', async () => {
    const s = await setup()
    const options = s.options({ account: null, userId: null })
    const a = await DraftSession.open(options, {
      kind: 'local',
      localId: newLocalId(),
    })
    a.change({ title: 'Two tabs', doc: doc('base') })
    await tick(2_000)
    const b = await DraftSession.open(options, {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    a.change({ doc: doc('tab A') })
    expect(await noticeHears(a)).toBe(true)
    // The slot keeps tab A's words: tab B's are not built on them.
    b.change({ doc: doc('tab B') })
    expect(await noticeHears(b)).toBe(false)
  })

  it('a held draft (one the editor would cut short): false', async () => {
    const s = await setup()
    const withFootnote: JSONContent = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Before.' }] },
        { type: 'footnote', content: [{ type: 'text', text: 'A note.' }] },
      ],
    }
    const { id } = await s.account.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'River',
      content: withFootnote,
    })
    const session = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await session.applyAccountRow(s.account.row(id))
    await settle()
    expect(session.held).toBe(true)
    session.change({ doc: doc('typed while held') })
    expect(await noticeHears(session)).toBe(false)
  })

  it('a new draft with nothing typed: false (there are no words to promise)', async () => {
    const s = await setup()
    const session = await DraftSession.open(
      s.options({ account: null, userId: null }),
      { kind: 'local', localId: newLocalId() }
    )
    expect(await noticeHears(session)).toBe(false)
  })

  it('no draft open: nothing is claimed', async () => {
    expect(await draftSaved()).toBeNull()
  })
})
