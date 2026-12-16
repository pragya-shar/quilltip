// @vitest-environment happy-dom
/**
 * Where the caret was: kept in the device record (never sent, no new
 * revision) and put back when the draft opens; when the words changed
 * elsewhere, at the end of the nearest block still there.
 */
import { Editor, type JSONContent } from '@tiptap/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writingExtensions } from '@/lib/editor/writingExtensions'
import { caretOf, placeCaret } from '@/lib/editor/caretPlace'
import { DraftSession } from '@/lib/drafts/session'
import { newLocalId, parseRecord } from '@/lib/drafts/record'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

const sources = { storageOrigin: 'https://quiet-river-123.convex.cloud' }
const editors: Editor[] = []
afterEach(() => {
  while (editors.length) editors.pop()!.destroy()
})
function editor(content: JSONContent): Editor {
  const element = document.createElement('div')
  document.body.appendChild(element)
  const made = new Editor({
    element,
    extensions: writingExtensions({ sources }),
    content,
  })
  editors.push(made)
  return made
}
const paragraphs = (...texts: string[]): JSONContent => ({
  type: 'doc',
  content: texts.map((text) => ({
    type: 'paragraph',
    content: [{ type: 'text', text }],
  })),
})

describe('the caret place', () => {
  it('comes back to the very place in the same words', () => {
    const e = editor(paragraphs('One fish.', 'Two fish.', 'Red fish.'))
    const at = 15 // inside "Two fish."
    const caret = caretOf(e.state.doc, at, 7)
    expect(caret.block).toBe(1)
    const back = editor(paragraphs('One fish.', 'Two fish.', 'Red fish.'))
    expect(placeCaret(back.state.doc, caret, 7)!.head).toBe(at)
  })

  it('words changed elsewhere: the end of the nearest block still there', () => {
    const e = editor(paragraphs('One fish.', 'Two fish.', 'Red fish.'))
    const caret = caretOf(e.state.doc, 25, 7) // in the third block
    // Another device cut the last block and changed the second.
    const changed = editor(paragraphs('One fish.', 'Two fish, blue.'))
    const place = placeCaret(changed.state.doc, caret, 8)!
    const end =
      changed.state.doc.child(0).nodeSize +
      changed.state.doc.child(1).nodeSize -
      1
    expect(place.head).toBe(end)
    // Same revision, other size: the words are not the ones it was
    // measured in either.
    const middle = caretOf(e.state.doc, 15, 7)
    const shifted = placeCaret(changed.state.doc, middle, 7)!
    expect(shifted.head).toBe(end)
  })

  it('an empty document has no place to go back to', () => {
    const e = editor({ type: 'doc', content: [] })
    expect(
      placeCaret(e.state.doc, { rev: 1, pos: 4, block: 0, size: 9 }, 1)
    ).toBeNull()
  })

  it('the record keeps a well-formed place and drops any other', () => {
    const base = {
      localId: newLocalId(),
      serverId: null,
      ownerId: 'u1',
      title: 'T',
      doc: doc('words'),
      rev: 2,
      baseUpdatedAt: null,
      baseFingerprint: null,
      shareLine: null,
      savedAt: 1,
      syncedRev: 1,
    }
    expect(
      parseRecord({ ...base, caret: { rev: 2, pos: 3, block: 0, size: 7 } })!
        .caret
    ).toEqual({ rev: 2, pos: 3, block: 0, size: 7 })
    const bad = parseRecord({ ...base, caret: { rev: 2, pos: -1 } })
    expect(bad).not.toBeNull()
    expect(bad!.caret).toBeUndefined()
  })
})

describe('the session keeps the caret on this device', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })
  afterEach(() => vi.useRealTimers())
  const tick = async (ms: number) => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(ms)
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
  }

  it('written within a second of resting, with no new revision and nothing sent', async () => {
    const storage = new MemoryStorage()
    const { store } = await freshStore(storage)
    const account = new FakeAccount('u1')
    const session = await DraftSession.open(
      { store, storage, userId: 'u1', account },
      { kind: 'local', localId: newLocalId() }
    )
    session.change({ title: 'River', doc: doc('first words') })
    await tick(3_000)
    const saves = account.calls.length
    const rev = (await store.get(session.localId))!.rev
    session.setCaret({ rev, pos: 4, block: 0, size: 13 })
    await tick(1_000)
    const stored = (await store.get(session.localId))!
    expect(stored.caret).toEqual({ rev, pos: 4, block: 0, size: 13 })
    expect(stored.rev).toBe(rev)
    await tick(5_000)
    expect(account.calls.length).toBe(saves)
    expect(JSON.stringify(account.calls)).not.toContain('caret')
    // Closing writes the latest place at once.
    session.setCaret({ rev, pos: 9, block: 0, size: 13 })
    await session.close()
    expect((await store.get(session.localId))!.caret!.pos).toBe(9)
  })
})
