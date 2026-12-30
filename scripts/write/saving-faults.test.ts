/**
 * The saving model under faults: each test drives one way words could be
 * lost or a change made elsewhere overwritten, and asserts the outcome
 * that keeps them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DraftSession,
  sendWaitingDrafts,
  statusSentence,
  statusWords,
  type AccountRow,
  type SessionOptions,
} from '../../lib/drafts/session'
import { documentWords } from '../../lib/drafts/documentText'
import {
  emergencyCopies,
  openDeviceStore,
  type DeviceStore,
} from '../../lib/drafts/deviceStore'
import { LEGACY_BACKUP_KEY, newLocalId } from '../../lib/drafts/record'
import { migrateLegacyBackup } from '../../lib/drafts/legacyBackup'
import {
  clearSyncedRecords,
  deviceRecords,
  pruneRecords,
  visibleRecords,
} from '../../lib/drafts/maintenance'
import { ConvexError } from 'convex/values'
import {
  accountRefusal,
  refusalCode,
  toAccountRow,
} from '../../hooks/write/accountPort'
import { publishWhenSaved, retryBase } from '../../lib/drafts/publishWhenSaved'
import { documentShapeProblem } from '../../convex/lib/write/document'
import { checkLimits, measureDocument } from '../../lib/drafts/limits'
import { FakeAccount, MemoryStorage, doc, freshStore, inSlot } from './helpers'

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
  options: (over?: Partial<SessionOptions>) => SessionOptions
}
async function setup(account = new FakeAccount('u1')): Promise<Setup> {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  return {
    store,
    storage,
    account,
    options: (over = {}) => ({
      store,
      storage,
      userId: 'u1',
      account,
      ...over,
    }),
  }
}
/** The account as the app builds it: plain functions, no `this`. */
const plain = (a: FakeAccount) => ({
  save: (r: Parameters<FakeAccount['save']>[0]) => a.save(r),
  readRow: a.readRow,
})
const newDraft = (s: Setup, over: Partial<SessionOptions> = {}) =>
  DraftSession.open(s.options(over), { kind: 'local', localId: newLocalId() })

async function accountDraft(s: Setup, text: string, title = 'River') {
  const { id } = await s.account.save({
    localId: newLocalId(),
    id: null,
    baseUpdatedAt: null,
    clientId: null,
    title,
    content: doc(text),
  })
  s.account.calls = []
  const session = await DraftSession.open(s.options(), {
    kind: 'account',
    serverId: id,
  })
  await session.applyAccountRow(s.account.row(id))
  await settle()
  return { id, session }
}
const accountTexts = (a: FakeAccount) =>
  [...a.rows.values()].map((r) => `${r.title}|${documentWords(r.content)}`)
const deviceTexts = async (store: DeviceStore) =>
  (await store.list()).map((r) => `${r.title}|${documentWords(r.doc)}`)

/** A lock manager for one browser: which drafts are marked open. */
function locks() {
  const open = new Set<string>()
  return {
    open,
    hold: (localId: string) => {
      open.add(localId)
      return () => open.delete(localId)
    },
  }
}

describe('the emergency slot', () => {
  it('with no IndexedDB, the slot is the store: a session never erases its own copy', async () => {
    const storage = new MemoryStorage()
    const store = await openDeviceStore({ indexedDB: null, storage })
    expect(store.kind).toBe('emergency')
    const options = { store, storage, userId: null, account: null }
    const x = await DraftSession.open(options, {
      kind: 'local',
      localId: newLocalId(),
    })
    x.change({ title: 'X', doc: doc('first draft words') })
    await tick(300)
    expect(x.status.kind).toBe('device')
    await x.close()
    // A reload.
    const again = await openDeviceStore({ indexedDB: null, storage })
    expect(await deviceTexts(again)).toEqual(['X|first draft words'])
    const reopened = await DraftSession.open(
      { ...options, store: again },
      { kind: 'local', localId: x.localId }
    )
    expect(documentWords(reopened.editorDoc)).toBe('first draft words')
  })

  it('when IndexedDB refuses writes, a second draft is kept beside the first', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    const out = { account: null, userId: null }
    const x = await newDraft(s, out)
    x.change({ title: 'X', doc: doc('first draft words') })
    await tick(300)
    expect(x.status.kind).toBe('device')
    await x.close()
    const y = await newDraft(s, out)
    y.change({ title: 'Y', doc: doc('second') })
    await tick(300)
    expect(y.status.kind).toBe('device')
    expect(y.needsLeaveGuard).toBe(false)
    // Both are listed, and each opens with its words.
    expect(
      (await deviceRecords(s.store, s.storage)).map((r) => r.title)
    ).toEqual(['X', 'Y'])
    for (const [draft, words] of [
      [x, 'first draft words'],
      [y, 'second'],
    ] as const) {
      const reopened = await DraftSession.open(s.options(out), {
        kind: 'local',
        localId: draft.localId,
      })
      expect(documentWords(reopened.editorDoc)).toBe(words)
    }
  })

  it('when neither storage takes the words, the writer is told, and leaving asks', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    const out = { account: null, userId: null }
    const x = await newDraft(s, out)
    x.change({ title: 'X', doc: doc('kept') })
    await tick(300)
    // Full from here on: the first draft's place stays as it is.
    s.storage.refuse = true
    const y = await newDraft(s, out)
    y.change({ title: 'Y', doc: doc('typed') })
    await tick(300)
    expect(y.status).toEqual({ kind: 'not-saved' })
    expect(statusWords(y.status)).toBe('Not saved')
    expect(statusSentence(y.status)).toBe(
      'Not saved. Keep this page open and try again.'
    )
    expect(y.pageHidden()).toBe(false)
    expect(y.needsLeaveGuard).toBe(true)
    expect(emergencyCopies(s.storage).map((r) => r.title)).toEqual(['X'])
  })

  it('a hidden page never writes over another draft in the slot', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    const out = { account: null, userId: null }
    const x = await newDraft(s, out)
    x.change({ title: 'X', doc: doc('kept') })
    expect(x.pageHidden()).toBe(true)
    const y = await newDraft(s, out)
    y.change({ title: 'Y', doc: doc('typed') })
    expect(y.pageHidden()).toBe(true)
    expect(emergencyCopies(s.storage).map((r) => r.title)).toEqual(['X', 'Y'])
  })

  it('stays until IndexedDB holds the revision it holds', async () => {
    const s = await setup()
    const write = s.store.write.bind(s.store)
    let open!: () => void
    const gate = new Promise<void>((resolve) => (open = resolve))
    let writes = 0
    s.store.write = async (record, expected) => {
      writes++
      // The first write is slow; the second never finishes (the page dies).
      if (writes === 1) {
        await gate
        return write(record, expected)
      }
      return new Promise(() => {})
    }
    const session = await newDraft(s, { account: null, userId: null })
    session.change({ title: 'Slot', doc: doc('one') })
    await tick(300)
    session.change({ doc: doc('one two') })
    // Hidden: the slot takes revision 2 at once.
    expect(session.pageHidden()).toBe(true)
    expect(inSlot(s.storage)?.rev).toBe(2)
    open()
    await tick(0)
    // Revision 1 reached IndexedDB; the slot keeps revision 2.
    expect((await s.store.get(session.localId))?.rev).toBe(1)
    expect(documentWords(inSlot(s.storage)!.doc)).toBe('one two')
  })
})

describe('saves that wait', () => {
  it('a copy of the account older than a save already answered arrives late: the words stay', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'Before the train.')
    // The account's copy as it was, kept by a late delivery.
    const before = s.account.row(id)!
    session.change({ doc: doc('Before the train. In the tunnel.') })
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    expect(s.account.row(id)!.updatedAt).toBeGreaterThan(before.updatedAt)
    // The older copy now: never taken for a change made elsewhere.
    await session.applyAccountRow(before)
    await tick(2_000)
    expect(documentWords(session.editorDoc)).toBe(
      'Before the train. In the tunnel.'
    )
    expect(session.notice).toBeNull()
    expect(accountTexts(s.account)).toEqual([
      'River|Before the train. In the tunnel.',
    ])
  })

  it('a save queued offline past its timeout cannot overwrite what another device saved since', async () => {
    const s = await setup()
    const { id, session: d1 } = await accountDraft(s, 'start')
    const s2 = await setup(s.account)
    const d2 = await DraftSession.open(s2.options(), {
      kind: 'account',
      serverId: id,
    })
    await d2.applyAccountRow(s.account.row(id))
    // Device 1 goes offline: its save waits in the queue past the timeout.
    s.account.mode = 'hang'
    d1.change({ doc: doc('start plus device one') })
    await tick(2_000)
    await tick(30_000)
    expect(d1.status).toMatchObject({ kind: 'device-only', reason: 'offline' })
    // Device 2 saves an hour of work.
    s.account.mode = 'ok'
    d2.change({ doc: doc('start plus an hour on device two') })
    await tick(2_000)
    expect(d2.status.kind).toBe('saved')
    // Device 1 reconnects: the queued save runs as sent, and is refused.
    s.account.release()
    await tick(0)
    await d2.applyAccountRow(s.account.row(id))
    await d1.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(documentWords(s.account.row(id)!.content)).toBe(
      'start plus an hour on device two'
    )
    expect(accountTexts(s.account).sort()).toEqual([
      'River (this device)|start plus device one',
      'River|start plus an hour on device two',
    ])
    expect(d1.notice?.kind).toBe('kept-both')
    expect(d2.notice).toBeNull()
  })

  it('typing while the account’s newer text arrives goes on top of it: the other device’s words stay', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'mine')
    let shown: string | null = null
    session.setReplaceHandler((d) => (shown = documentWords(d)))
    s.account.editElsewhere(id, 'River', doc('a long passage from the phone'))
    // A slow device write while the newer text is taken in.
    const write = s.store.write.bind(s.store)
    let open!: () => void
    const gate = new Promise<void>((resolve) => (open = resolve))
    s.store.write = async (record, expected) => {
      await gate
      return write(record, expected)
    }
    const applying = session.applyAccountRow(s.account.row(id))
    await settle()
    // The editor shows the phone's text before the writer can type.
    expect(shown).toBe('a long passage from the phone')
    session.change({ doc: doc('a long passage from the phone!') })
    open()
    s.store.write = write
    await applying
    await tick(2_000)
    expect(accountTexts(s.account)).toEqual([
      'River|a long passage from the phone!',
    ])
    expect(session.notice).toBeNull()
  })

  it('reload with an update unanswered and more typed: the account’s copy of that update is known as this device’s own', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'v1')
    // The update reaches the account; its answer never reaches this page.
    s.account.mode = 'drop'
    session.change({ doc: doc('v1 v2') })
    await tick(2_000)
    expect(documentWords(s.account.row(id)!.content)).toBe('v1 v2')
    session.change({ doc: doc('v1 v2 v3') })
    await tick(300)
    s.account.mode = 'ok'
    // Reload.
    const after = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await after.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(after.notice).toBeNull()
    expect(accountTexts(s.account)).toEqual(['River|v1 v2 v3'])
    expect(after.status.kind).toBe('saved')
  })

  it('the account’s copy showing a save answers it, when the answer itself is slow', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'v1')
    s.account.mode = 'drop'
    session.change({ doc: doc('v1 v2') })
    await tick(2_000)
    s.account.mode = 'ok'
    await session.applyAccountRow(s.account.row(id))
    await tick(0)
    expect(session.status.kind).toBe('saved')
    session.change({ doc: doc('v1 v2 v3') })
    await tick(2_000)
    expect(accountTexts(s.account)).toEqual(['River|v1 v2 v3'])
    expect(session.notice).toBeNull()
  })
})

describe('creates', () => {
  it('never take another draft with the same title and body (no lookup by text)', async () => {
    const s = await setup()
    const existing = await s.account.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'Ideas',
      content: { type: 'doc', content: [] },
    })
    s.account.setKept(existing.id, { writerNotes: 'my plan', tags: ['x'] })
    s.account.calls = []
    // A new draft with the same title; its first create fails once.
    s.account.mode = 'refuse'
    const session = await newDraft(s, { account: plain(s.account) })
    session.change({ title: 'Ideas' })
    await tick(2_000)
    s.account.mode = 'ok'
    session.change({ title: 'Ideas', doc: doc('for spring') })
    await tick(4_000)
    expect(session.serverId).not.toBe(existing.id)
    expect(s.account.rows.size).toBe(2)
    expect(s.account.row(existing.id)!.kept).toEqual({
      writerNotes: 'my plan',
      tags: ['x'],
    })
    expect(documentWords(s.account.row(existing.id)!.content)).toBe('')
  })
})

describe('leaving the editor inside the app', () => {
  it('the draft stays marked open until its last save has settled: the desk does not send it again', async () => {
    const s = await setup()
    const lock = locks()
    s.account.mode = 'hang'
    const session = await newDraft(s, {
      account: plain(s.account),
      hold: lock.hold,
    })
    session.change({ title: 'Fresh', doc: doc('typed a second ago') })
    await tick(300)
    // Back, or a link: the editor unmounts and closes the session.
    void session.close()
    await settle()
    expect(s.account.calls).toHaveLength(1)
    expect(lock.open.has(session.localId)).toBe(true)
    // The desk mounts and sends what is waiting and not open.
    const desk = sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: plain(s.account),
      readRow: async (id) => s.account.row(id) as AccountRow | null,
      open: new Set(lock.open),
      storage: s.storage,
    })
    await settle()
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    expect(await desk).toBe(0)
    expect(s.account.creates).toBe(1)
    expect(s.account.rows.size).toBe(1)
    await settle()
    expect(lock.open.has(session.localId)).toBe(false)
  })
})

describe('one draft in two tabs, one typing', () => {
  it('the idle tab shows the typing tab’s words and makes no copy', async () => {
    const s = await setup()
    const { id, session: a } = await accountDraft(s, 'start')
    let shownInA: string | null = null
    a.setReplaceHandler((d) => (shownInA = documentWords(d)))
    const b = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await b.applyAccountRow(s.account.row(id))
    b.change({ doc: doc('start and more from tab b') })
    await tick(2_000)
    expect(b.status.kind).toBe('saved')
    // The idle tab hears the account's new row.
    await a.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(a.notice).toBeNull()
    expect(shownInA).toBe('start and more from tab b')
    expect(accountTexts(s.account)).toEqual(['River|start and more from tab b'])
    expect(await deviceTexts(s.store)).toEqual([
      'River|start and more from tab b',
    ])
    // The idle tab can type on: its save starts from the latest.
    a.change({ doc: doc('start and more from tab b, and from a') })
    await tick(2_000)
    expect(a.notice).toBeNull()
    expect(accountTexts(s.account)).toEqual([
      'River|start and more from tab b, and from a',
    ])
  })

  it('the idle tab hearing a save before its answer reaches the typing tab still makes no copy', async () => {
    const s = await setup()
    const { id, session: a } = await accountDraft(s, 'start')
    const b = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await b.applyAccountRow(s.account.row(id))
    s.account.mode = 'drop'
    b.change({ doc: doc('from b') })
    await tick(2_000)
    // The row reaches tab a; tab b's answer has not arrived.
    await a.applyAccountRow(s.account.row(id))
    await tick(0)
    expect(a.notice).toBeNull()
    s.account.mode = 'ok'
    a.change({ doc: doc('from b, then a') })
    await tick(2_000)
    expect(a.notice).toBeNull()
    expect(accountTexts(s.account)).toEqual(['River|from b, then a'])
  })

  it('two tabs opening one article at once share one copy', async () => {
    const s = await setup()
    const { id } = await s.account.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'River',
      content: doc('start'),
    })
    const a = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    const b = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await Promise.all([
      a.applyAccountRow(s.account.row(id)),
      b.applyAccountRow(s.account.row(id)),
    ])
    await tick(2_000)
    expect(a.notice).toBeNull()
    expect(b.notice).toBeNull()
    expect(s.account.rows.size).toBe(1)
    expect(await s.store.list()).toHaveLength(1)
  })
})

describe('the earlier editor’s backup', () => {
  const backup = (over: Record<string, unknown>) =>
    JSON.stringify({ savedAt: 500, ...over })

  it('writer B never sees writer A’s backup, signed in or out, and nothing of it is sent or changed', async () => {
    // Writer A's draft on the account; A wrote the backup in the earlier
    // editor and signed out (the old key stays).
    const a = new FakeAccount('uA')
    const { id } = await a.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'Private',
      content: doc('saved words of writer A'),
    })
    const s = await setup(new FakeAccount('uB'))
    s.storage.setItem(
      LEGACY_BACKUP_KEY,
      backup({
        title: 'Private',
        content: doc('unsaved words of writer A'),
        articleId: id,
      })
    )
    await migrateLegacyBackup(s.store, s.storage)
    const before = await s.store.list()
    // Writer B signs in: nothing waits to be sent.
    const sent = await sendWaitingDrafts({
      store: s.store,
      userId: 'uB',
      account: s.account,
      readRow: async (row) => s.account.row(row),
      open: new Set(),
      storage: s.storage,
    })
    expect(sent).toBe(0)
    // B opens A's article address: the account says it is A's.
    const asB = await DraftSession.open(
      s.options({ userId: 'uB', account: s.account }),
      { kind: 'account', serverId: id }
    )
    expect(documentWords(asB.editorDoc)).not.toContain('writer A')
    await asB.applyAccountRow(a.row(id))
    await tick(2_000)
    expect(asB.foreign).toBe(true)
    expect(documentWords(asB.editorDoc)).not.toContain('writer A')
    await asB.close()
    // Signed out, the same address: nothing shown.
    const out = await DraftSession.open(
      s.options({ userId: null, account: null }),
      {
        kind: 'account',
        serverId: id,
      }
    )
    out.accountUnknown()
    expect(out.foreign || out.status.kind === 'gone').toBe(true)
    expect(documentWords(out.editorDoc)).not.toContain('writer A')
    out.pageHidden()
    await out.close()
    // Nothing sent anywhere; the backup is as it was, still waiting.
    expect(s.account.calls).toEqual([])
    expect(a.calls).toHaveLength(1)
    expect(await s.store.list()).toEqual(before)
    expect(inSlot(s.storage)).toBeNull()
  })

  it('writer A sees their backup once their account copy arrives', async () => {
    const s = await setup(new FakeAccount('uA'))
    const { id } = await s.account.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'Kettle',
      content: doc('saved words'),
    })
    s.storage.setItem(
      LEGACY_BACKUP_KEY,
      backup({
        title: 'Kettle',
        content: doc('saved words and the unsaved end'),
        articleId: id,
        savedAt: 9_999_999,
      })
    )
    await migrateLegacyBackup(s.store, s.storage)
    const session = await DraftSession.open(
      s.options({ userId: 'uA', account: s.account }),
      { kind: 'account', serverId: id }
    )
    // Not shown before the account says whose article it is.
    expect(documentWords(session.editorDoc)).not.toContain('unsaved end')
    await session.applyAccountRow(s.account.row(id))
    await tick(0)
    expect(session.foreign).toBe(false)
    expect(session.record.ownerId).toBe('uA')
    expect(session.record.awaitsOwner).toBeUndefined()
    expect(documentWords(session.editorDoc)).toContain('unsaved end')
  })

  it.each([
    ['waits for another article', { awaitsOwner: 'a00099', ownerId: null }],
    [
      'is another account’s',
      { serverId: 'a00099', awaitsOwner: undefined, ownerId: 'uB' },
    ],
  ])(
    'a stored record that %s by now is not claimed or marked for the writer',
    async (_, now) => {
      const s = await setup(new FakeAccount('uA'))
      const { id } = await s.account.save({
        localId: newLocalId(),
        id: null,
        baseUpdatedAt: null,
        clientId: null,
        title: 'Kettle',
        content: doc('the same words'),
      })
      s.storage.setItem(
        LEGACY_BACKUP_KEY,
        backup({
          title: 'Kettle',
          content: doc('the same words'),
          articleId: id,
          savedAt: 1,
        })
      )
      const moved = await migrateLegacyBackup(s.store, s.storage)
      const session = await DraftSession.open(
        s.options({ userId: 'uA', account: s.account }),
        { kind: 'account', serverId: id }
      )
      await s.store.update(moved!.localId, (r) => ({ ...r, ...now }))
      const stored = await s.store.get(moved!.localId)
      expect(stored).toMatchObject({ ownerId: now.ownerId })
      await session.applyAccountRow(s.account.row(id))
      await tick(60_000)
      expect(session.foreign).toBe(false)
      expect(await s.store.get(moved!.localId)).toEqual(stored)
    }
  )

  it('joins the writer’s account when its article is theirs and holds every word', async () => {
    const s = await setup()
    const { id } = await s.account.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'Kettle',
      content: doc('same words'),
    })
    s.storage.setItem(
      LEGACY_BACKUP_KEY,
      backup({ title: 'Kettle', content: doc('same words'), articleId: id })
    )
    await migrateLegacyBackup(s.store, s.storage)
    const session = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await session.applyAccountRow(s.account.row(id))
    await tick(0)
    expect(session.record.ownerId).toBe('u1')
    expect(session.status.kind).toBe('saved')
    expect((await s.store.findByServerId(id))?.ownerId).toBe('u1')
  })

  it('keeps its notes on this device when the account’s copy has other notes', async () => {
    const s = await setup()
    const { id } = await s.account.save({
      localId: newLocalId(),
      id: null,
      baseUpdatedAt: null,
      clientId: null,
      title: 'Kettle',
      content: doc('same words'),
    })
    s.account.setKept(id, { writerNotes: 'old note' })
    s.storage.setItem(
      LEGACY_BACKUP_KEY,
      backup({
        title: 'Kettle',
        content: doc('same words'),
        writerNotes: 'NEW unsaved note',
        articleId: id,
        savedAt: 9_999_999,
      })
    )
    await migrateLegacyBackup(s.store, s.storage)
    const session = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await session.applyAccountRow(s.account.row(id))
    await tick(2_000)
    await session.close()
    await session.settled()
    expect(await pruneRecords(s.store, 'u1', new Set())).toBe(0)
    await clearSyncedRecords(s.store, s.storage)
    const [record] = await s.store.list()
    expect(record?.kept).toEqual({ writerNotes: 'NEW unsaved note' })
    expect(s.account.row(id)!.kept).toEqual({ writerNotes: 'old note' })
  })
})

describe('small ones', () => {
  it('leaving asks nothing when the account holds the words, even with both device stores refusing', async () => {
    const s = await setup()
    s.store.write = async () => ({
      ok: false,
      reason: 'failed',
      error: new Error('quota'),
    })
    s.storage.refuse = true
    const session = await newDraft(s)
    session.change({ title: 'Q', doc: doc('on the account') })
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    expect(session.needsLeaveGuard).toBe(false)
    // useDraft asks before unload when this is false.
    expect(session.pageHidden()).toBe(true)
  })

  it('a list longer than the account stores is kept on this device, the reason said, and never sent', async () => {
    const s = await setup()
    const session = await newDraft(s)
    const many = Array.from({ length: 8_193 }, (_, i) => `p${i}`)
    session.change({ title: 'Many', doc: doc(...many) })
    await tick(2_000)
    await tick(30_000)
    expect(s.account.calls).toHaveLength(0)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'too-large',
      limit: 'list',
    })
    expect((await s.store.get(session.localId))?.rev).toBe(1)
  })

  it('a refusal the account repeats stops the retries after a few, and the next change tries again', async () => {
    const s = await setup()
    s.account.mode = 'refuse'
    const session = await newDraft(s)
    session.change({ title: 'Refused', doc: doc('kept here') })
    for (let i = 0; i < 12; i++) await tick(30_000)
    const tries = s.account.calls.length
    expect(tries).toBe(6)
    await tick(120_000)
    expect(s.account.calls).toHaveLength(tries)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'failed',
    })
    s.account.mode = 'ok'
    session.change({ doc: doc('kept here, and more') })
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
  })

  it('the account refusing the size keeps the draft here, says why, and does not retry', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, 'small')
    // Under this editor's measure, over the account's (a stand-in for any
    // rule the account adds first).
    s.account.save = async () => {
      s.account.calls.push({} as never)
      const { DraftRefusedError } = await import('../../lib/drafts/session')
      throw new DraftRefusedError('size')
    }
    session.change({ doc: doc('small, then more') })
    await tick(2_000)
    await tick(60_000)
    expect(s.account.calls).toHaveLength(1)
    expect(session.status).toMatchObject({ reason: 'too-large', limit: 'size' })
  })

  it('a failed read of the account’s copy is not an absence: nothing is forked or hidden', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'mine')
    session.change({ doc: doc('mine and more') })
    await tick(300)
    session.accountUnreadable()
    expect(session.rowTrouble).toBe(true)
    expect(session.notice).toBeNull()
    expect(session.serverId).toBe(id)
    expect(session.status.kind).not.toBe('gone')
    await session.applyAccountRow(s.account.row(id))
    expect(session.rowTrouble).toBe(false)
    await tick(2_000)
    expect(accountTexts(s.account)).toEqual(['River|mine and more'])
  })

  it('signed out, an account draft is not here, with or without an earlier editor’s backup of it', async () => {
    const s = await setup()
    const out = { account: null, userId: null }
    const none = await DraftSession.open(s.options(out), {
      kind: 'account',
      serverId: 'a00099',
    })
    none.accountUnknown()
    expect(none.status.kind).toBe('gone')
    s.storage.setItem(
      LEGACY_BACKUP_KEY,
      JSON.stringify({
        title: 'Kept',
        content: doc('from the old editor'),
        articleId: 'a00042',
        savedAt: 1,
      })
    )
    await migrateLegacyBackup(s.store, s.storage)
    // The earlier editor's backup: whose it is cannot be known signed out.
    const kept = await DraftSession.open(s.options(out), {
      kind: 'account',
      serverId: 'a00042',
    })
    kept.accountUnknown()
    expect(kept.foreign || kept.status.kind === 'gone').toBe(true)
    expect(documentWords(kept.editorDoc)).toBe('')
    expect(await s.store.list()).toHaveLength(1)
  })
})

describe('lost answers, several tabs and desks, other devices', () => {
  it('two create answers lost with typing between, then a create that finds the draft: the later words are saved, never replaced', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    expect(accountTexts(s.account)).toEqual(['Trip|first words'])
    a.change({ doc: doc('first words and an hour more') })
    await tick(300)
    // A reload: a second create goes with the same id; its answer is lost.
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    b.setAccount('u1', s.account)
    await tick(0)
    // Another reload: the account answers now.
    s.account.mode = 'ok'
    let shown: string | null = null
    const c = await DraftSession.open(
      s.options({ onReplace: (d) => (shown = documentWords(d)) }),
      { kind: 'local', localId: a.localId }
    )
    c.setAccount('u1', s.account)
    await tick(0)
    await tick(0)
    expect(accountTexts(s.account)).toEqual([
      'Trip|first words and an hour more',
    ])
    expect(c.status.kind).toBe('saved')
    // The editor follows the account's copy.
    await c.applyAccountRow(s.account.row(c.serverId!))
    await tick(2_000)
    expect(shown).toBeNull()
    expect(documentWords(c.editorDoc)).toBe('first words and an hour more')
    expect(c.notice).toBeNull()
    expect(s.account.rows.size).toBe(1)
  })

  it('the same from the desk: the later words reach the account before housekeeping removes the copy here', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    a.change({ doc: doc('first words and an hour more') })
    await tick(300)
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    b.setAccount('u1', s.account)
    await tick(0)
    s.account.mode = 'ok'
    const open = new Set<string>()
    const sent = await sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: s.account.readRow,
      open,
      storage: s.storage,
    })
    await pruneRecords(s.store, 'u1', open)
    expect(sent).toBe(1)
    expect(accountTexts(s.account)).toEqual([
      'Trip|first words and an hour more',
    ])
  })

  it('one create answer lost and the draft changed on another device: both are kept, and this page stays on its words', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    const id = [...s.account.rows.keys()][0]!
    s.account.editElsewhere(
      id,
      'Trip',
      doc('first words and the phone wrote a page')
    )
    s.account.mode = 'ok'
    let shown: string | null = null
    const b = await DraftSession.open(
      s.options({ onReplace: (d) => (shown = documentWords(d)) }),
      { kind: 'local', localId: a.localId }
    )
    b.setAccount('u1', s.account)
    await tick(0)
    await tick(0)
    expect(shown).toBeNull()
    expect(b.notice).toMatchObject({ kind: 'kept-both' })
    // Typing now goes on in this device's own draft.
    b.change({ doc: doc('first words!') })
    await b.saveNow()
    await tick(0)
    expect(accountTexts(s.account)).toEqual([
      'Trip|first words and the phone wrote a page',
      'Trip (this device)|first words!',
    ])
  })

  it('the same, with typing while the account’s copy is read: both are kept', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    const id = [...s.account.rows.keys()][0]!
    s.account.editElsewhere(
      id,
      'Trip',
      doc('first words and the phone wrote a page')
    )
    s.account.mode = 'ok'
    const readRow = s.account.readRow
    let open!: () => void
    const gate = new Promise<void>((resolve) => (open = resolve))
    s.account.readRow = async (rowId) => {
      await gate
      return readRow(rowId)
    }
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    b.setAccount('u1', s.account)
    await tick(0)
    b.change({ doc: doc('first words!') })
    open()
    s.account.readRow = readRow
    await tick(0)
    await tick(2_000)
    expect(accountTexts(s.account).sort()).toEqual([
      'Trip (this device)|first words!',
      'Trip|first words and the phone wrote a page',
    ])
    expect(b.notice?.kind).toBe('kept-both')
  })

  it('two desks sending one waiting update at once: one is saved, no copy', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, 'start')
    session.setAccount('u1', null)
    session.change({ doc: doc('start and a closed tab') })
    await tick(300)
    await session.close()
    const run = () =>
      sendWaitingDrafts({
        store: s.store,
        userId: 'u1',
        account: s.account,
        readRow: s.account.readRow,
        open: new Set(),
        storage: s.storage,
      })
    await Promise.all([run(), run()])
    await tick(5_000)
    expect(accountTexts(s.account)).toEqual(['River|start and a closed tab'])
    expect(await deviceTexts(s.store)).toEqual(['River|start and a closed tab'])
    const [record] = await s.store.list()
    expect(record?.syncedRev).toBe(record?.rev)
  })

  it('the desk sending a waiting new draft while the editor opens it and types: one article with every word', async () => {
    const s = await setup()
    const first = await newDraft(s, { account: null })
    first.record.ownerId = 'u1'
    first.change({ title: 'Note', doc: doc('left by a closed tab') })
    await tick(300)
    await first.close()
    s.account.mode = 'offline'
    const desk = sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: s.account.readRow,
      open: new Set(),
      storage: s.storage,
    })
    await settle()
    const editor = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: first.localId,
    })
    editor.setAccount('u1', s.account)
    editor.change({ doc: doc('left by a closed tab, and more') })
    await tick(2_000)
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    await desk
    await tick(2_000)
    if (editor.serverId)
      await editor.applyAccountRow(s.account.row(editor.serverId))
    await tick(5_000)
    expect(accountTexts(s.account)).toEqual([
      'Note|left by a closed tab, and more',
    ])
    expect(editor.notice).toBeNull()
  })

  it('another device putting back an earlier text: the editor shows it, and the next save starts from it', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'one')
    session.change({ doc: doc('one two') })
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    s.account.editElsewhere(id, 'River', doc('one'))
    await session.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(documentWords(session.editorDoc)).toBe('one')
    expect(session.status.kind).toBe('saved')
    session.change({ doc: doc('one three') })
    await tick(2_000)
    expect(accountTexts(s.account)).toEqual(['River|one three'])
    expect(session.notice).toBeNull()
  })

  it('after a reload with an update landed but unanswered, nothing is sent until the account’s copy is heard: one article', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'v1')
    s.account.mode = 'drop'
    session.change({ doc: doc('v1 v2') })
    await tick(2_000)
    expect(documentWords(s.account.row(id)!.content)).toBe('v1 v2')
    s.account.mode = 'ok'
    s.account.calls = []
    // Reload; the writer types before the account's copy arrives.
    const after = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    after.change({ doc: doc('v1 v2 v3') })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(0)
    await after.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(accountTexts(s.account)).toEqual(['River|v1 v2 v3'])
    expect(after.notice).toBeNull()
  })

  it('typing while this device is read, before the account’s newer text is shown: both are kept', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'mine')
    s.account.editElsewhere(
      id,
      'River',
      doc('a long passage written on the phone')
    )
    const get = s.store.get.bind(s.store)
    let open!: () => void
    const gate = new Promise<void>((resolve) => (open = resolve))
    s.store.get = async (localId) => {
      await gate
      return get(localId)
    }
    const applying = session.applyAccountRow(s.account.row(id))
    await settle()
    session.change({ doc: doc('mine!') })
    open()
    s.store.get = get
    await applying
    await tick(5_000)
    expect(accountTexts(s.account).sort()).toEqual([
      'River (this device)|mine!',
      'River|a long passage written on the phone',
    ])
    expect(session.notice?.kind).toBe('kept-both')
  })

  it('another tab’s unsent words, when a change from elsewhere arrives in an idle tab: never written over', async () => {
    const s = await setup()
    const { id, session: a } = await accountDraft(s, 'start')
    const b = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await b.applyAccountRow(s.account.row(id))
    // Tab b types; its words reach this device, then the tab closes
    // before they are sent.
    b.setAccount('u1', null)
    b.change({ doc: doc('start and words from tab b') })
    await tick(300)
    s.account.editElsewhere(id, 'River', doc('phone words'))
    await a.applyAccountRow(s.account.row(id))
    await tick(0)
    expect(await deviceTexts(s.store)).toEqual([
      'River|start and words from tab b',
    ])
    // The desk sends what this device holds: both are kept.
    await sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: s.account.readRow,
      open: new Set(),
      storage: s.storage,
    })
    await tick(2_000)
    expect(accountTexts(s.account).sort()).toEqual([
      'River (this device)|start and words from tab b',
      'River|phone words',
    ])
  })

  it('a list nested three deep with a link: the editor says why before the account is asked, and nothing is sent', async () => {
    const s = await setup()
    const session = await newDraft(s)
    const linked = {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'deep',
          marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
        },
      ],
    }
    const nest = (depth: number): Record<string, unknown> =>
      depth === 0
        ? linked
        : {
            type: 'bulletList',
            content: [{ type: 'listItem', content: [nest(depth - 1)] }],
          }
    const three = { type: 'doc', content: [nest(3)] }
    // Counted as the account counts: the doc 1, then two per node level, and
    // the text's marks, mark and attrs: 20, past its 15.
    expect(measureDocument('Nested', three as never).valueDepth).toBe(20)
    expect(documentShapeProblem(three)).toEqual({
      code: 'document-too-nested',
      maxValueDepth: 15,
    })
    session.change({ title: 'Nested', doc: three as never })
    await tick(2_000)
    for (let i = 0; i < 3; i++) await tick(30_000)
    expect(s.account.calls).toHaveLength(0)
    expect(session.status).toMatchObject({
      kind: 'device-only',
      reason: 'too-large',
      limit: 'depth',
    })
    // A list nested twice with a link is past it too (16); once is not (12).
    const two = { type: 'doc', content: [nest(2)] }
    const one = { type: 'doc', content: [nest(1)] }
    expect(measureDocument('', two as never).valueDepth).toBe(16)
    expect(checkLimits('T', two as never, { storageOrigin: null }).over).toBe(
      'depth'
    )
    expect(measureDocument('', one as never).valueDepth).toBe(12)
    expect(
      checkLimits('T', one as never, { storageOrigin: null }).over
    ).toBeNull()
  })

  it('the account refusing a document it will not store, for any reason: the reason is said, and it is not tried again', async () => {
    const s = await setup()
    // Through the app's own mapping of the account's typed refusals.
    let refusal: unknown = new ConvexError({
      code: 'document-too-nested',
      maxValueDepth: 15,
    })
    const session = await newDraft(s, {
      account: {
        save: async () => {
          s.account.calls.push({} as never)
          throw accountRefusal(refusal)
        },
        readRow: s.account.readRow,
      },
    })
    session.change({ title: 'Refused', doc: doc('words') })
    await tick(2_000)
    for (let i = 0; i < 6; i++) await tick(30_000)
    expect(s.account.calls).toHaveLength(1)
    expect(session.status).toMatchObject({
      reason: 'too-large',
      limit: 'depth',
    })
    for (const [data, limit] of [
      [
        { code: 'document-invalid', reason: 'array-too-long', maxItems: 8192 },
        'list',
      ],
      [{ code: 'document-invalid', reason: 'key' }, 'shape'],
      [{ code: 'draft-too-large' }, 'size'],
      [{ code: 'title-too-long', max: 200 }, 'title'],
    ] as const) {
      refusal = new ConvexError(data)
      session.change({ doc: doc(`words ${limit}`) })
      await tick(2_000)
      expect(session.status, limit).toMatchObject({ limit })
    }
  })
})

describe('closing, hiding and reopening while saves are on their way', () => {
  it('the desk sending a closed tab’s words while the editor opens the draft and types: one article, no copy', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'start')
    session.setAccount('u1', null)
    session.change({ doc: doc('start and a closed tab') })
    await tick(300)
    await session.close()
    s.account.mode = 'offline'
    const desk = sendWaitingDrafts({
      store: s.store,
      userId: 'u1',
      account: s.account,
      readRow: s.account.readRow,
      open: new Set(),
      storage: s.storage,
    })
    await settle()
    const editor = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await editor.applyAccountRow(s.account.row(id))
    editor.change({ doc: doc('start and a closed tab, and more') })
    await tick(2_000)
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    await desk
    await tick(2_000)
    await editor.applyAccountRow(s.account.row(id))
    await tick(5_000)
    expect(accountTexts(s.account)).toEqual([
      'River|start and a closed tab, and more',
    ])
    expect(editor.notice).toBeNull()
    expect(editor.status.kind).toBe('saved')
  })

  it('closing while a save is on its way sends the words typed after it', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, 'start')
    s.account.mode = 'offline'
    session.change({ doc: doc('start one') })
    await tick(2_000)
    session.change({ doc: doc('start one two') })
    await tick(300)
    await session.close()
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    await tick(60_000)
    expect(accountTexts(s.account)).toEqual(['River|start one two'])
    const [record] = await s.store.list()
    expect(record?.syncedRev).toBe(record?.rev)
  })

  it('closing with a quick save on its way: the same', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, 'start')
    const save = s.account.save.bind(s.account)
    s.account.save = async (request) => {
      await new Promise((resolve) => setTimeout(resolve, 200))
      return save(request)
    }
    session.change({ doc: doc('start one') })
    await tick(2_000)
    session.change({ doc: doc('start one two') })
    await session.close()
    await tick(200)
    await tick(60_000)
    expect(accountTexts(s.account)).toEqual(['River|start one two'])
  })

  it('hiding the page while a save is on its way: the words typed after it follow once it is answered', async () => {
    const s = await setup()
    const { session } = await accountDraft(s, 'start')
    s.account.mode = 'offline'
    session.change({ doc: doc('start one') })
    await tick(2_000)
    session.change({ doc: doc('start one two') })
    expect(session.pageHidden()).toBe(true)
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    await tick(5_000)
    expect(accountTexts(s.account)).toEqual(['River|start one two'])
    expect(session.status.kind).toBe('saved')
  })

  it('an update landed unanswered, the earlier text put back on another device, a reload: both are kept, and said', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'one')
    s.account.mode = 'drop'
    session.change({ doc: doc('one two') })
    await tick(2_000)
    s.account.mode = 'ok'
    s.account.editElsewhere(id, 'River', doc('one'))
    const after = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await after.applyAccountRow(s.account.row(id))
    await tick(5_000)
    expect(accountTexts(s.account).sort()).toEqual([
      'River (this device)|one two',
      'River|one',
    ])
    expect(after.notice?.kind).toBe('kept-both')
  })

  it('a later confirmed text, then an earlier one put back elsewhere: never “Saved” over words the account does not hold', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'one')
    session.change({ doc: doc('one two') })
    await tick(2_000)
    session.change({ doc: doc('one two three') })
    await tick(2_000)
    s.account.editElsewhere(id, 'River', doc('one two'))
    await session.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    expect(documentWords(session.editorDoc)).toBe(
      documentWords(s.account.row(id)!.content)
    )
  })

  it('a copy made when both are kept carries none of the first draft’s sent texts', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'start')
    s.account.editElsewhere(id, 'River', doc('elsewhere'))
    // The update is refused as stale, and its answer is lost.
    s.account.mode = 'drop'
    session.change({ doc: doc('here') })
    await tick(2_000)
    // The copy's create waits in the queue.
    s.account.mode = 'offline'
    await session.applyAccountRow(s.account.row(id))
    // The lost answer's wait ends; then the copy's create goes.
    await tick(32_000)
    expect(session.notice?.kind).toBe('kept-both')
    expect(s.account.calls.at(-1)?.id).toBeNull()
    const copy = await s.store.get(session.localId)
    expect(documentWords(copy!.doc)).toBe('here')
    // Only the text the copy itself sent (its create).
    expect(copy!.sentFingerprints).toHaveLength(1)
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    expect(
      (await s.store.get(session.localId))!.sentFingerprints ?? []
    ).toEqual([])
  })

  it('an idle tab hearing another tab’s save says Saved, not Saving…, once the account holds its words', async () => {
    const s = await setup()
    const { id, session: a } = await accountDraft(s, 'start')
    const b = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    await b.applyAccountRow(s.account.row(id))
    a.change({ doc: doc('start typed in a') })
    await tick(300)
    const save = s.account.save.bind(s.account)
    let finish!: () => void
    const gate = new Promise<void>((resolve) => (finish = resolve))
    s.account.save = async (request) => {
      const out = await save(request)
      await gate
      return out
    }
    await tick(2_000)
    await b.applyAccountRow(s.account.row(id))
    await settle()
    finish()
    await tick(0)
    await b.applyAccountRow(s.account.row(id))
    await tick(60_000)
    expect(documentWords(b.editorDoc)).toBe('start typed in a')
    expect(b.status.kind).toBe('saved')
  })

  it('reopened offline, before the account is heard: says the words are on this device, never “Saving…” without end', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'v1')
    session.change({ doc: doc('v1 v2') })
    await tick(300)
    const after = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    after.change({ doc: doc('v1 v2 v3') })
    await tick(60_000)
    expect(after.status).toMatchObject({ kind: 'device-only' })
  })

  it('keeps at most fifty sent texts', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const session = await newDraft(s)
    let localId = session.localId
    for (let i = 0; i < 60; i++) {
      const reopened = await DraftSession.open(s.options(), {
        kind: 'local',
        localId,
      })
      reopened.change({ title: 'Many', doc: doc(`words ${i}`) })
      await tick(2_000)
      localId = reopened.localId
    }
    const record = await s.store.get(localId)
    expect(record?.sentFingerprints?.length).toBe(50)
  })
})

describe('the account says no, for reasons that are not the words', () => {
  const refusing = (s: Setup, code: string) => ({
    save: async () => {
      s.account.calls.push({} as never)
      throw accountRefusal(new ConvexError({ code }))
    },
    readRow: s.account.readRow,
  })

  it('not signed in: said, the words stay here, and nothing is tried again until a sign-in', async () => {
    const s = await setup()
    const session = await newDraft(s, { account: refusing(s, 'not-signed-in') })
    session.change({ title: 'Late', doc: doc('words after the session ended') })
    await tick(2_000)
    expect(session.status).toEqual({
      kind: 'device-only',
      reason: 'signed-out',
    })
    for (let i = 0; i < 6; i++) await tick(30_000)
    session.change({ doc: doc('words after the session ended, and more') })
    await tick(2_000)
    expect(s.account.calls).toHaveLength(1)
    expect((await s.store.get(session.localId))?.doc).toEqual(
      doc('words after the session ended, and more')
    )
    // Signed in again: the words go.
    session.setAccount('u1', s.account)
    await tick(2_000)
    expect(session.status.kind).toBe('saved')
    expect(accountTexts(s.account)).toEqual([
      'Late|words after the session ended, and more',
    ])
  })

  for (const code of ['base-required', 'invalid-client-id'])
    it(`${code}: stopped at once, the words stay here, said, and one console line with the code and no words`, async () => {
      const s = await setup()
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const session = await newDraft(s, { account: refusing(s, code) })
      session.change({ title: 'Secret title', doc: doc('secret words') })
      await tick(2_000)
      for (let i = 0; i < 6; i++) await tick(30_000)
      session.change({ doc: doc('secret words, more') })
      await tick(2_000)
      for (let i = 0; i < 6; i++) await tick(30_000)
      expect(s.account.calls).toHaveLength(1)
      expect(session.status).toEqual({ kind: 'device-only', reason: 'fault' })
      expect((await s.store.get(session.localId))?.doc).toEqual(
        doc('secret words, more')
      )
      expect(logged).toHaveBeenCalledTimes(1)
      const line = String(logged.mock.calls[0]?.[0])
      expect(line).toContain(code)
      expect(line).not.toMatch(/secret/i)
      logged.mockRestore()
    })

  it('the session ends while the editor is open: the draft says whose it is, and that no one is signed in', async () => {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'Mine', doc: doc('my words') })
    await tick(2_000)
    session.setAccount(null, null)
    expect(session.ownerSignedOut).toBe(true)
    expect(session.foreign).toBe(true)
    session.setAccount('u1', s.account)
    expect(session.ownerSignedOut).toBe(false)
    expect(session.foreign).toBe(false)
  })
})

describe('published or deleted elsewhere', () => {
  it('a create whose id made a draft that is published now: the words are kept as a new draft, the writer is told, nothing loops', async () => {
    const s = await setup()
    // The create lands; its answer is lost. The draft is then published
    // (from another tab or device), without the words typed here since.
    s.account.mode = 'drop'
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    const [id] = [...s.account.rows.keys()]
    s.account.publish(id!)
    s.account.mode = 'ok'
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    b.change({ doc: doc('first words and more from here') })
    await tick(2_000)
    await tick(0)
    expect(b.notice).toEqual({
      kind: 'published-elsewhere',
      title: 'Trip (this device)',
    })
    expect(accountTexts(s.account).sort()).toEqual([
      'Trip (this device)|first words and more from here',
      'Trip|first words',
    ])
    expect(s.account.row(id!)!.published).toBe(true)
    const calls = s.account.calls.length
    for (let i = 0; i < 4; i++) await tick(30_000)
    expect(s.account.calls).toHaveLength(calls)
    expect(b.status.kind).toBe('saved')
  })

  it('an update to a draft published elsewhere, with words here it lacks: the same', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'start')
    s.account.publish(id)
    session.change({ doc: doc('start and words from here') })
    await tick(2_000)
    await tick(0)
    expect(session.notice?.kind).toBe('published-elsewhere')
    expect(accountTexts(s.account).sort()).toEqual([
      'River (this device)|start and words from here',
      'River|start',
    ])
  })

  it('published elsewhere with nothing new here: shown as published, nothing sent', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'start')
    s.account.publish(id)
    await session.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(session.status.kind).toBe('locked')
    expect(session.notice).toBeNull()
    expect(s.account.calls).toHaveLength(0)
  })

  it('published elsewhere, a tab that typed nothing shows words another tab had the account confirm since: shown as published, no copy', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    await tick(0)
    const id = a.serverId!
    // The device stores the next words before they are sent.
    a.change({ doc: doc('first words and more') })
    await tick(600)
    // A second tab opens the draft from the device: as far as it knows,
    // the account lacks these words.
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    // The first tab sends them, and the account confirms them.
    await tick(2_000)
    await tick(0)
    const stored = (await s.store.get(a.localId))!
    expect(stored.syncedRev).toBe(stored.rev)
    s.account.publish(id)
    await b.applyAccountRow(s.account.row(id))
    await tick(2_000)
    expect(b.status.kind).toBe('locked')
    expect(b.notice).toBeNull()
    expect(accountTexts(s.account)).toEqual(['Trip|first words and more'])
    expect((await s.store.list()).map((r) => r.title)).toEqual(['Trip'])
  })

  it('published elsewhere, a tab that typed nothing shows words the account never confirmed: kept as a new draft, the writer is told', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    await tick(0)
    const id = a.serverId!
    // The device stores the next words; their save goes out and never
    // lands.
    s.account.mode = 'hang'
    a.change({ doc: doc('first words and more') })
    await tick(2_000)
    await tick(0)
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    s.account.mode = 'ok'
    s.account.publish(id)
    await b.applyAccountRow(s.account.row(id))
    await tick(2_000)
    await tick(0)
    expect(b.notice).toEqual({
      kind: 'published-elsewhere',
      title: 'Trip (this device)',
    })
    expect(accountTexts(s.account).sort()).toEqual([
      'Trip (this device)|first words and more',
      'Trip|first words',
    ])
  })

  it('published elsewhere, the writer types in a tab that typed nothing while its device record is read: kept as a new draft with those words, the writer is told', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    await tick(0)
    const id = a.serverId!
    a.change({ doc: doc('first words and more') })
    await tick(600)
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    // The first tab sends the words, and the account confirms them: read
    // now, the device record would let the second tab lock.
    await tick(2_000)
    await tick(0)
    // The writer types in the second tab while it reads that record.
    const get = s.store.get.bind(s.store)
    let typed = false
    s.store.get = async (localId) => {
      const stored = await get(localId)
      if (!typed) {
        typed = true
        b.change({ doc: doc('first words and more, typed here') })
      }
      return stored
    }
    s.account.publish(id)
    await b.applyAccountRow(s.account.row(id))
    await tick(2_000)
    await tick(0)
    expect(typed).toBe(true)
    expect(b.status.kind).not.toBe('locked')
    expect(b.notice).toEqual({
      kind: 'published-elsewhere',
      title: 'Trip (this device)',
    })
    expect(accountTexts(s.account).sort()).toEqual([
      'Trip (this device)|first words and more, typed here',
      'Trip|first words and more',
    ])
  })

  it('published elsewhere, a tab that typed nothing cannot read its device record: kept as a new draft, the writer is told, never locked on a guess', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    await tick(0)
    const id = a.serverId!
    a.change({ doc: doc('first words and more') })
    await tick(600)
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    await tick(0)
    // The first tab sends the words, and the account confirms them: read
    // now, the device record would let the second tab lock.
    await tick(2_000)
    await tick(0)
    // The read of that record fails once.
    const get = s.store.get.bind(s.store)
    let failed = false
    s.store.get = async (localId) => {
      if (failed) return get(localId)
      failed = true
      throw new Error('the store did not answer')
    }
    s.account.publish(id)
    await b.applyAccountRow(s.account.row(id))
    await tick(2_000)
    await tick(0)
    expect(failed).toBe(true)
    expect(b.status.kind).not.toBe('locked')
    expect(b.notice).toEqual({
      kind: 'published-elsewhere',
      title: 'Trip (this device)',
    })
    expect(accountTexts(s.account).sort()).toEqual([
      'Trip (this device)|first words and more',
      'Trip|first words and more',
    ])
  })

  it('a published article opened from the account alone (after publishing, a reload): shown as published, never copied, nothing stored or sent', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'start')
    s.account.publish(id)
    await session.applyAccountRow(s.account.row(id))
    await session.forget()
    const calls = s.account.calls.length
    const opened = await DraftSession.open(s.options(), {
      kind: 'account',
      serverId: id,
    })
    // The first answer, then the same row again (the live query).
    await opened.applyAccountRow(s.account.row(id))
    await opened.applyAccountRow(s.account.row(id))
    await tick(2_000)
    await tick(30_000)
    expect(opened.status.kind).toBe('locked')
    expect(opened.notice).toBeNull()
    expect(opened.serverId).toBe(id)
    expect(await s.store.list()).toEqual([])
    expect(s.account.calls).toHaveLength(calls)
    expect(accountTexts(s.account)).toEqual(['River|start'])
  })

  it('after publishing from a device address, opening that address again shows the article published, never a new empty draft', async () => {
    const s = await setup()
    const a = await newDraft(s)
    a.change({ title: 'Shelf', doc: doc('words') })
    await tick(2_000)
    const id = a.serverId!
    s.account.publish(id)
    await a.forget()
    expect(await s.store.list()).toEqual([])
    // Back, or a reload, at /write/l-…
    const again = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    expect(again.serverId).toBe(id)
    expect(again.status.kind).toBe('loading')
    again.change({ doc: doc('typed into nothing') })
    await again.applyAccountRow(s.account.row(id))
    expect(again.status.kind).toBe('locked')
    expect(again.notice).toBeNull()
    await tick(30_000)
    expect(await s.store.list()).toEqual([])
    expect(accountTexts(s.account)).toEqual(['Shelf|words'])
    // Signed out, the same address: not here, never an empty draft.
    const out = await DraftSession.open(
      s.options({ userId: null, account: null }),
      {
        kind: 'local',
        localId: a.localId,
      }
    )
    out.accountUnknown()
    expect(out.status.kind).toBe('gone')
    expect(await s.store.list()).toEqual([])
  })

  it('a draft deleted elsewhere, then a create with its id: a new draft with the latest words', async () => {
    const s = await setup()
    s.account.mode = 'drop'
    const a = await newDraft(s)
    a.change({ title: 'Trip', doc: doc('first words') })
    await tick(2_000)
    const [id] = [...s.account.rows.keys()]
    s.account.deleteRow(id!)
    s.account.mode = 'ok'
    const b = await DraftSession.open(s.options(), {
      kind: 'local',
      localId: a.localId,
    })
    b.change({ doc: doc('first words, then more') })
    await tick(2_000)
    await tick(0)
    expect(accountTexts(s.account)).toEqual(['Trip|first words, then more'])
    expect(b.serverId).not.toBe(id)
    expect(b.status.kind).toBe('saved')
    expect(b.notice).toBeNull()
  })
})

describe('the bar while a save is on its way', () => {
  /** Typed, on the device, and the account sent the words (unanswered). */
  async function sent(s: Setup, onChange: () => void) {
    const session = await newDraft(s, { onChange })
    session.change({ title: 'River', doc: doc('first words') })
    await tick(300)
    expect(session.status.kind).toBe('unsent')
    s.account.mode = 'hang'
    await tick(2_000)
    expect(s.account.calls).toHaveLength(1)
    return session
  }
  const kinds = async (session: DraftSession, ms: number) => {
    const seen = new Set<string>()
    for (let t = 0; t < ms; t += 50) {
      seen.add(session.status.kind)
      await tick(50)
    }
    return seen
  }

  it('a save answered in 300 ms never says Saving…, and Saved only once the account confirmed', async () => {
    const s = await setup()
    const session = await sent(s, () => {})
    expect(await kinds(session, 300)).toEqual(new Set(['unsent']))
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    expect(session.status.kind).toBe('saved')
    // A key after that: not Saved for a moment, before the account has it.
    session.change({ doc: doc('first words, more') })
    expect(session.status.kind).toBe('unsent')
  })

  it('a save answered in 2 s says Saving… from its second second, never Saved before the answer', async () => {
    const s = await setup()
    let changes = 0
    const session = await sent(s, () => (changes += 1))
    expect(await kinds(session, 950)).toEqual(new Set(['unsent']))
    const before = changes
    await tick(100)
    // The screen is told when the save turns slow, with no keystroke.
    expect(changes).toBeGreaterThan(before)
    expect(session.status.kind).toBe('saving')
    expect(await kinds(session, 900)).toEqual(new Set(['saving']))
    s.account.mode = 'ok'
    s.account.release()
    await tick(0)
    expect(session.status.kind).toBe('saved')
  })
})

describe('another writer on the same device', () => {
  /** A writes a draft, the last words do not reach A's account, A signs
   * out: the device keeps A's draft. */
  async function leftByA() {
    const s = await setup(new FakeAccount('uA'))
    const a = await DraftSession.open(s.options({ userId: 'uA' }), {
      kind: 'local',
      localId: newLocalId(),
    })
    a.change({ title: 'River', doc: doc('A wrote this.') })
    await tick(2_500)
    expect(a.status.kind).toBe('saved')
    s.account.mode = 'hang'
    a.change({ doc: doc('A wrote this. Not yet saved.') })
    await tick(2_500)
    await a.close()
    await clearSyncedRecords(s.store, s.storage)
    const [record] = await s.store.list()
    return { s, record: record!, serverId: a.serverId! }
  }

  it('B signed in: the desk sends none of A’s drafts and housekeeping removes none', async () => {
    const { s, record } = await leftByA()
    const accountB = new FakeAccount('uB')
    const sent = await sendWaitingDrafts({
      store: s.store,
      userId: 'uB',
      account: accountB,
      readRow: accountB.readRow,
      open: new Set(),
      storage: s.storage,
    })
    expect(sent).toBe(0)
    expect(accountB.calls).toEqual([])
    expect(await pruneRecords(s.store, 'uB', new Set())).toBe(0)
    expect(visibleRecords(await s.store.list(), 'uB')).toEqual([])
    expect((await s.store.get(record.localId))?.rev).toBe(record.rev)
  })

  it('B signed in opens A’s draft address: A’s device copy stays exactly as it was, and A finds one article', async () => {
    const { s, record, serverId } = await leftByA()
    const accountB = new FakeAccount('uB')
    const b = await DraftSession.open(
      s.options({ userId: 'uB', account: accountB }),
      { kind: 'account', serverId }
    )
    expect(b.foreign).toBe(true)
    // The account gives B no copy of A's draft.
    await b.applyAccountRow(toAccountRow(null, 'uB'))
    await settle()
    expect(b.notice).toBeNull()
    const after = await s.store.list()
    expect(after.map((r) => [r.localId, r.serverId, r.title])).toEqual([
      [record.localId, serverId, record.title],
    ])
    // A comes back: the words go to A's one article.
    s.account.mode = 'ok'
    const again = await DraftSession.open(s.options({ userId: 'uA' }), {
      kind: 'account',
      serverId,
    })
    await again.applyAccountRow(s.account.row(serverId))
    await tick(2_500)
    expect(s.account.creates).toBe(1)
    expect(accountTexts(s.account)).toEqual([
      'River|A wrote this. Not yet saved.',
    ])
  })
})

describe('the publish retry', () => {
  /** Publish as the sheet does: refused as changed, asked again only with
   * the words the writer saw (`retryBase`). */
  async function publishWithRetry(
    s: Setup,
    session: DraftSession,
    id: string,
    deliver: () => void
  ) {
    let published: string | null = null
    const serverPublish = async (at: number) => {
      const row = s.account.rows.get(id)!
      if (at !== row.updatedAt)
        throw new ConvexError({
          code: 'draft-changed',
          updatedAt: row.updatedAt,
        })
      published = documentWords(row.content)
      return { slug: 'river' }
    }
    const outcome = publishWhenSaved({
      session,
      stillOpen: () => true,
      publish: async (_id, base) => {
        const seen = session.record.baseFingerprint
        try {
          return await serverPublish(base)
        } catch (error) {
          const refusal = refusalCode(error)
          if (refusal?.code !== 'draft-changed') throw error
          setTimeout(deliver, 50)
          const moved = await retryBase(session, refusal.updatedAt, seen)
          if (moved === null) throw error
          return serverPublish(moved)
        }
      },
    }).catch(() => ({ kind: 'refused' as const }))
    await tick(500)
    await tick(4_000)
    return { ended: await outcome, published: () => published }
  }

  it('another device changes the words as Publish is sent: nothing is published, and the change is said', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'What I saw.')
    s.account.editElsewhere(id, 'River', doc('Another device wrote this.'))
    const { ended, published } = await publishWithRetry(
      s,
      session,
      id,
      () => void session.applyAccountRow(s.account.row(id))
    )
    expect(ended.kind).toBe('refused')
    expect(published()).toBeNull()
  })

  it('only the account’s time moved (a mint, a tip): the words the writer saw are published', async () => {
    const s = await setup()
    const { id, session } = await accountDraft(s, 'What I saw.')
    s.account.touch(id)
    const { ended, published } = await publishWithRetry(
      s,
      session,
      id,
      () => void session.applyAccountRow(s.account.row(id))
    )
    expect(ended.kind).toBe('published')
    expect(published()).toBe('What I saw.')
  })
})

describe('late copies of a new draft', () => {
  /** A draft made here and saved once: the account has not delivered a
   * copy of it yet (the editor follows it once the create is answered). */
  async function madeHere(text: string) {
    const s = await setup()
    const session = await newDraft(s)
    session.change({ title: 'River', doc: doc(text) })
    await tick(2_500)
    expect(session.status.kind).toBe('saved')
    return { s, session, id: session.serverId! }
  }

  it('its first copy arrives after a later save was answered, nothing pending: the words stay', async () => {
    const { s, session, id } = await madeHere('First words.')
    const first = s.account.row(id)!
    session.change({ doc: doc('First words. Second words.') })
    await tick(2_500)
    expect(session.status.kind).toBe('saved')
    await session.applyAccountRow(first)
    await settle()
    expect(documentWords(session.editorDoc)).toBe('First words. Second words.')
    expect(session.notice).toBeNull()
  })

  for (const heardFirst of [true, false])
    it(`a copy older than the base arrives while a later save is on its way (${heardFirst ? 'a copy heard before' : 'the first copy'}): no fork, no replace`, async () => {
      const { s, session, id } = await madeHere('One.')
      const old = s.account.row(id)!
      if (heardFirst) await session.applyAccountRow(s.account.row(id))
      session.change({ doc: doc('One. Two.') })
      await tick(2_500)
      expect(session.status.kind).toBe('saved')
      s.account.mode = 'hang'
      session.change({ doc: doc('One. Two. Three.') })
      await tick(2_500)
      await session.applyAccountRow(old)
      await settle()
      expect(documentWords(session.editorDoc)).toBe('One. Two. Three.')
      expect(session.notice).toBeNull()
      s.account.release()
      await tick(2_500)
      expect(session.status.kind).toBe('saved')
      expect(accountTexts(s.account)).toEqual(['River|One. Two. Three.'])
    })
})
