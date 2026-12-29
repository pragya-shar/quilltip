/**
 * The two names a reader's unanswered tips are stored under
 * (`lib/payments/outbox.ts`). A tab of an earlier version sends every tip it
 * finds under the old name by itself, so this version writes none there. It
 * reads what is there, says in the words of that version that nobody sends
 * it, and takes it out when the server has answered.
 */
import { describe, expect, it } from 'vitest'
import {
  createOutbox,
  entryFor,
  idsOf,
  pressedOn,
  type OutboxEntry,
} from '../../lib/payments/outbox'
import { unansweredEntries } from '../../lib/payments/views'

const NEW = 'quilltip-balance-tips'
const OLD = 'quilltip-balance-outbox'
const NOW = 1_000_000

function storage(blocked: { write?: boolean } = {}) {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (blocked.write) throw new Error('quota')
      data.set(key, value)
    },
    at: (key: string) => JSON.parse(data.get(key) ?? '[]') as OutboxEntry[],
  }
}
const entry = (
  requestId: string,
  over: Partial<OutboxEntry> = {}
): OutboxEntry => ({
  requestId,
  userId: 'reader',
  articleId: 'article',
  passage: null,
  amountCents: 100,
  estimate: '0',
  createdAt: NOW - 1_000,
  meta: { articleTitle: 'A', writerName: 'W', href: null },
  ...over,
})
const signed = {
  prepareId: 'prep',
  receipt: {} as never,
  signature: 'sig',
  shareCode: 'code',
} as unknown as NonNullable<OutboxEntry['submit']>
/** What it was signed on: the payout address again, and what its end needs. */
const signBase = { keyId: 7, cumulative: '5', expiresAt: NOW + 1_000 }
const open = (store: ReturnType<typeof storage>) =>
  createOutbox(store, () => NOW)
const ids = (entries: OutboxEntry[]) => entries.map((e) => e.requestId)

describe('a tip an earlier version wrote', () => {
  it('is read beside the new ones, once', () => {
    const store = storage()
    store.setItem(OLD, JSON.stringify([entry('old'), entry('both')]))
    store.setItem(NEW, JSON.stringify([entry('new'), entry('both')]))
    expect(ids(open(store).list('reader'))).toEqual(['new', 'both', 'old'])
    expect(open(store).list('someone')).toEqual([])
  })

  it('is taken over where it stands, in the words that version reads', () => {
    const store = storage()
    store.setItem(
      OLD,
      JSON.stringify([entry('old'), entry('signed', { submit: signed })])
    )
    const outbox = open(store)
    expect(outbox.takeOver('old')).toBe(true)
    expect(outbox.takeOver('signed')).toBe(true)
    // `waiting`: an earlier version sends such a tip only on a press.
    expect(store.at(OLD).map((e) => e.waiting)).toEqual([true, true])
    expect(store.at(NEW)).toEqual([])
    // Twice is the same.
    expect(outbox.takeOver('old')).toBe(true)
  })

  it('keeps its signed voucher when it changes, and goes when it ends', () => {
    const store = storage()
    store.setItem(OLD, JSON.stringify([entry('old')]))
    const outbox = open(store)
    expect(outbox.update('old', { submit: signed })).toBe(true)
    expect(store.at(OLD)[0]!.submit).toMatchObject({ signature: 'sig' })
    expect(outbox.remove('old')).toBe(true)
    expect(outbox.list('reader')).toEqual([])
    expect(store.at(OLD)).toEqual([])
  })
})

describe('a tip of this version', () => {
  it('is written under the new name only', () => {
    const store = storage()
    const outbox = open(store)
    expect(outbox.put(entry('new', { load: 'mark' }), true)).toBe(true)
    outbox.update('new', { submit: signed })
    expect(store.data.has(OLD)).toBe(false)
    expect(ids(store.at(NEW))).toEqual(['new'])
  })

  it('is sent by the load it was pressed on until another one takes it over', () => {
    const store = storage()
    const outbox = open(store)
    outbox.put(entry('new', { load: 'mark' }), true)
    const now = () => outbox.list('reader')[0]!
    expect([pressedOn(now(), 'mark'), pressedOn(now(), 'other')]).toEqual([
      true,
      false,
    ])
    expect(outbox.takeOver('new')).toBe(true)
    expect(pressedOn(now(), 'mark')).toBe(false)
  })

  it('is not taken over when that cannot be written', () => {
    const blocked = { write: false }
    const store = storage(blocked)
    const outbox = open(store)
    outbox.put(entry('new', { load: 'mark' }), true)
    store.setItem(OLD, JSON.stringify([entry('old')]))
    blocked.write = true
    expect([outbox.takeOver('new'), outbox.takeOver('old')]).toEqual([
      false,
      false,
    ])
    expect(outbox.takeOver('gone')).toBe(false)
    expect(pressedOn(outbox.list('reader')[0]!, 'mark')).toBe(true)
  })

  it('is not taken over in a browser that stores nothing: this page alone knows it', () => {
    const outbox = createOutbox(null, () => NOW)
    outbox.put(entry('new', { load: 'mark' }))
    expect(outbox.takeOver('new')).toBe(false)
    expect(pressedOn(outbox.list('reader')[0]!, 'mark')).toBe(true)
  })
})

describe('a sign-out', () => {
  it('leaves nothing private under either name, and no tip that a load sends', () => {
    const store = storage()
    const full = (id: string) =>
      entry(id, {
        submit: signed,
        signBase: { ...signBase, writer: 'GWRITER' },
        load: 'mark',
        payTo: 'GWRITER',
        shareCode: 'code',
        passage: { text: 'the words', startOffset: 1, endOffset: 9 },
      })
    store.setItem(OLD, JSON.stringify([full('old'), entry('old-unsigned')]))
    store.setItem(NEW, JSON.stringify([full('new'), entry('new-unsigned')]))
    const outbox = open(store)
    outbox.leaveAtSignOut()
    for (const [name, id] of [
      [OLD, 'old'],
      [NEW, 'new'],
    ] as const) {
      expect(ids(store.at(name))).toEqual([id])
      const raw = store.getItem(name)!
      for (const secret of ['the words', 'GWRITER', 'code', '"A"', 'mark'])
        expect(raw).not.toContain(secret)
      expect(store.at(name)[0]!.signBase).toEqual({ ...signBase, writer: '' })
    }
    expect(
      outbox.list('reader').map((kept) => entryFor(kept, 'reader|s', 'mark'))
    ).toMatchObject([{ leftover: true }, { leftover: true }])
  })
})

describe('other people’s tips', () => {
  const full = (id: string, userId: string) =>
    entry(id, {
      userId,
      submit: signed,
      signBase: { ...signBase, writer: 'GWRITER' },
      load: 'mark',
      payTo: 'GWRITER',
      shareCode: 'code',
      passage: { text: 'the words', startOffset: 1, endOffset: 9 },
    })
  const SECRETS = ['the words', 'GWRITER', 'code', '"A"', '"W"']

  it.each([
    ['nobody', null],
    ['another reader', 'here'],
  ])(
    'keep no words under either name when %s is here, and stay',
    (_n, here) => {
      const store = storage()
      // The earlier version wrote no load of the page.
      const tips = (name: string, load?: string) => [
        { ...full(`${name}-signed`, 'reader'), load },
        entry(`${name}-unsigned`, { load }),
      ]
      store.setItem(OLD, JSON.stringify(tips('old')))
      store.setItem(NEW, JSON.stringify(tips('new', 'mark')))
      const outbox = open(store)
      outbox.clearOthers(here)
      for (const name of [OLD, NEW])
        for (const secret of SECRETS)
          expect(store.getItem(name)).not.toContain(secret)
      expect(ids(outbox.list('reader'))).toEqual([
        'new-signed',
        'new-unsigned',
        'old-signed',
        'old-unsigned',
      ])
      expect(store.at(NEW)[0]).toMatchObject({
        amountCents: 100,
        articleId: 'article',
        load: 'mark',
        submit: { prepareId: 'prep', signature: 'sig' },
        signBase: { ...signBase, writer: '' },
        passage: { text: '', startOffset: 1, endOffset: 9 },
      })
      // No page sends them, not even the one they were pressed on. An
      // earlier version sends a waiting tip only on a press.
      expect(
        outbox.list('reader').filter((kept) => pressedOn(kept, 'mark'))
      ).toEqual([])
      expect(store.at(OLD).map((e) => e.waiting)).toEqual([true, true])
      for (const kept of outbox.list('reader'))
        expect(entryFor(kept, 'reader|s', 'mark')).toMatchObject({
          leftover: true,
        })
    }
  )

  it('leave the tips of the reader who is here as they are', () => {
    const store = storage()
    const mine = full('mine', 'here')
    store.setItem(NEW, JSON.stringify([mine, full('other', 'reader')]))
    store.setItem(OLD, JSON.stringify([mine]))
    open(store).clearOthers('here')
    expect(store.at(NEW)[0]).toEqual(mine)
    expect(store.at(OLD)).toEqual([mine])
  })

  it('are written once: the next look finds nothing to change', () => {
    const store = storage()
    store.setItem(NEW, JSON.stringify([full('new', 'reader')]))
    store.setItem(OLD, JSON.stringify([full('old', 'reader')]))
    open(store).clearOthers(null)
    let writes = 0
    const setItem = store.setItem
    store.setItem = (key, value) => {
      writes += 1
      setItem(key, value)
    }
    const outbox = open(store)
    const before = outbox.version()
    outbox.clearOthers(null)
    outbox.clearOthers('here')
    expect([writes, outbox.version()]).toEqual([0, before])
  })

  it('with nothing left but the payout address it was signed on: that goes too', () => {
    const store = storage()
    const bare = { ...entry('new'), meta: { articleTitle: '', writerName: '' } }
    store.setItem(
      NEW,
      JSON.stringify([
        { ...bare, taken: true, signBase: { ...signBase, writer: 'GWRITER' } },
      ])
    )
    open(store).clearOthers(null)
    expect(store.getItem(NEW)).not.toContain('GWRITER')
  })

  it('that a sign-out left are not sent either', () => {
    const store = storage()
    store.setItem(NEW, JSON.stringify([full('new', 'reader')]))
    const outbox = open(store)
    outbox.leaveAtSignOut()
    outbox.clearOthers(null)
    expect(store.at(NEW)[0]).toMatchObject({ taken: true })
    expect(store.at(NEW)[0]!.load).toBeUndefined()
  })
})

describe('an entry as a page shows it', () => {
  const pair = 'reader|session'
  const mine = entry('mine', { load: 'mark', pressedFor: pair })
  it.each<[string, OutboxEntry, Partial<OutboxEntry>]>([
    ['pressed here', mine, { leftover: undefined, waiting: undefined }],
    [
      'pressed here for another session, unsigned',
      { ...mine, pressedFor: 'reader|before' },
      { waiting: true, leftover: undefined },
    ],
    ['pressed on another load', { ...mine, load: 'x' }, { leftover: true }],
    ['with no load at all', { ...mine, load: undefined }, { leftover: true }],
    ['taken over since', { ...mine, taken: true }, { leftover: true }],
    [
      'waiting in an earlier version: asked about, not offered to send',
      { ...mine, load: undefined, waiting: true },
      { leftover: true, waiting: undefined },
    ],
  ])('%s', (_name, kept, shown) => {
    const got = entryFor(kept, pair, 'mark')
    expect({ leftover: got.leftover, waiting: got.waiting }).toEqual({
      leftover: undefined,
      waiting: undefined,
      ...shown,
    })
  })

  it('names every id the tip has had', () => {
    expect(
      idsOf(entry('now', { originId: 'first', pastIds: ['first', 'second'] }))
    ).toEqual(['first', 'second', 'now'])
  })

  it.each(['first', 'second', 'now'])(
    'counts as accepted, and holds no money back, once the session lists it under "%s"',
    (accepted) => {
      const tip = entry('now', { originId: 'first', pastIds: ['second'] })
      const session = (recentRequestIds: string[]) =>
        ({ recentRequestIds }) as never
      expect(unansweredEntries([tip], session(['another']))).toEqual([tip])
      expect(unansweredEntries([tip], session([accepted]))).toEqual([])
    }
  )
})
