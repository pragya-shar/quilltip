/**
 * A tip that this page put aside for its reader's own press, in a browser whose
 * storage refuses to keep that (`lib/payments/outbox.ts`). What storage holds is
 * read before what the page knows, so without a stop of its own the tip would
 * go out by itself once storage takes writes again.
 */
import { describe, expect, it } from 'vitest'
import { createOutbox, type OutboxEntry } from '../../lib/payments/outbox'
import { OUTBOX_KEY } from '../../lib/payments/storedTips'

const NOW = 1_000_000

/** `full`: writes are refused. `closed`: reads are too. */
function storage() {
  const data = new Map<string, string>()
  const store = {
    full: false,
    closed: false,
    getItem: (key: string) => {
      if (store.closed) throw new Error('closed')
      return data.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (store.full || store.closed) throw new Error('full')
      data.set(key, value)
    },
    at: () => JSON.parse(data.get(OUTBOX_KEY) ?? '[]') as OutboxEntry[],
  }
  return store
}
const pressed = (id: string): OutboxEntry['press'] => ({
  ...{ id, seen: null, waited: false, names: [] },
  ...{ down: { steady: 1, wall: NOW }, madeAt: { steady: 1, wall: NOW } },
})
const tip = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  ...{ requestId: 'tip', userId: 'reader', articleId: 'article' },
  ...{ passage: null, amountCents: 100, estimate: '0', createdAt: NOW },
  meta: { articleTitle: 'A', writerName: 'W', href: null },
  press: pressed('first press'),
  ...over,
})
const submit = { prepareId: 'p', receipt: {}, signature: 's' } as never

/** The page with one tip, which it puts aside while storage is full. */
function putAside(entry = tip()) {
  const store = storage()
  const outbox = createOutbox(store, () => NOW)
  outbox.put(entry, true)
  store.full = true
  expect(outbox.update('tip', { waiting: true })).toBe(false)
  store.full = false
  const now = () => outbox.list('reader').find((e) => e.requestId === 'tip')!
  return { store, outbox, now }
}

describe('a tip put aside while storage refuses the write', () => {
  it('stays aside on this page, and storage has it with the next write', () => {
    const { store, outbox, now } = putAside()
    expect(now()).toMatchObject({ waiting: true })
    expect(store.at().map((e) => !!e.waiting)).toEqual([false])
    outbox.put(tip({ requestId: 'another', press: pressed('another') }), true)
    expect(store.at().map((e) => !!e.waiting)).toEqual([true, false])
  })

  it('stays so when another tab writes what it read before', () => {
    const store = storage()
    const outbox = createOutbox(store, () => NOW)
    outbox.put(tip(), true)
    const before = store.getItem(OUTBOX_KEY)!
    expect(outbox.update('tip', { waiting: true })).toBe(true)
    store.setItem(OUTBOX_KEY, before)
    expect(outbox.list('reader')).toMatchObject([{ waiting: true }])
  })

  it('stays so when storage could not be read either, and can again', () => {
    const store = storage()
    const outbox = createOutbox(store, () => NOW)
    outbox.put(tip(), true)
    store.closed = true
    outbox.update('tip', { waiting: true })
    store.closed = false
    expect(outbox.list('reader')).toMatchObject([{ waiting: true }])
  })

  it.each([
    ['', tip(), { press: pressed('second press') }],
    [
      ', of a version that names no press',
      tip({ press: undefined }),
      { press: undefined, pressedAt: NOW + 1 },
    ],
  ])('its next press is free%s', (_version, entry, next) => {
    const { store, outbox, now } = putAside(entry)
    expect(outbox.put({ ...entry, ...next }, true)).toBe(true)
    expect(now().waiting).toBeUndefined()
    outbox.update('tip', { freshUntil: NOW })
    expect(store.at().map((e) => !!e.waiting)).toEqual([false])
  })

  it('a next press that storage refuses leaves it aside', () => {
    const { store, outbox, now } = putAside()
    store.full = true
    expect(outbox.put(tip({ press: pressed('second press') }), true)).toBe(
      false
    )
    expect(now()).toMatchObject({ waiting: true })
  })

  it('one that has a voucher since is not held: only the server ends it', () => {
    const { store, outbox, now } = putAside()
    expect(outbox.update('tip', { submit })).toBe(true)
    expect(now().waiting).toBeUndefined()
    expect(store.at()).toMatchObject([{ submit }])
    expect(store.at().map((e) => !!e.waiting)).toEqual([false])
  })

  it('one whose voucher never left is held with it', () => {
    const { outbox, now } = putAside(tip({ submit }))
    expect(now()).toMatchObject({ waiting: true, submit })
    outbox.update('tip', { freshUntil: NOW })
    expect(now()).toMatchObject({ waiting: true, submit })
  })

  it('no other tip is held', () => {
    const { outbox } = putAside()
    outbox.put(tip({ requestId: 'another', press: pressed('another') }), true)
    outbox.put(
      tip({ requestId: 'theirs', userId: 'someone', press: pressed('x') }),
      true
    )
    expect(outbox.list('reader').map((e) => !!e.waiting)).toEqual([true, false])
    expect(outbox.list('someone').map((e) => !!e.waiting)).toEqual([false])
  })
})
