import { describe, expect, it } from 'vitest'
import {
  KEEP_BATCH,
  mergeKeptLines,
  mergeNotice,
  type KeepMergeItem,
  type KeptLine,
  type KeptLinesSource,
} from '@/lib/auth/afterSignIn'
import { parseIntent } from '@/lib/auth/intent'

const line = (n: number, over: Partial<KeptLine> = {}): KeptLine => ({
  articleId: `a${n % 3}`,
  href: `/w/a${n % 3}`,
  title: 'A',
  writerName: 'W',
  quote: `Line ${n}.`,
  startOffset: n * 10,
  endOffset: n * 10 + 7,
  contentVersion: 1,
  keptAt: 1_000 - n,
  ...over,
})

function store(
  lines: KeptLine[],
  fail: (call: number) => boolean = () => false
) {
  const calls: KeepMergeItem[][] = []
  let cleared = false
  const source: KeptLinesSource = {
    read: () => lines,
    merge: async (items) => {
      calls.push(items)
      if (fail(calls.length)) throw new Error('offline')
      return { added: items.length, already: 0, skipped: 0 }
    },
    clear: () => {
      cleared = true
    },
  }
  return { source, calls, cleared: () => cleared }
}

describe('the kept lines move into the account once, at sign-in', () => {
  it('does nothing while no store is wired, or the store is empty', async () => {
    expect(await mergeKeptLines(null)).toEqual({ status: 'nothing' })
    const empty = store([])
    expect(await mergeKeptLines(empty.source)).toEqual({ status: 'nothing' })
    expect(empty.cleared()).toBe(false)
  })

  it('sends batches of at most 20, oldest first, then clears the store', async () => {
    const lines = Array.from({ length: 45 }, (_, n) => line(n))
    const s = store(lines)
    const outcome = await mergeKeptLines(s.source)
    expect(s.calls.map((c) => c.length)).toEqual([KEEP_BATCH, KEEP_BATCH, 5])
    const sent = s.calls.flat()
    expect(sent.map((i) => i.keptAt)).toEqual(
      [...sent.map((i) => i.keptAt)].sort((a, b) => a - b)
    )
    // Only the fields the merge takes.
    expect(Object.keys(sent[0]!).sort()).toEqual(
      ['articleId', 'endOffset', 'keptAt', 'quote', 'startOffset'].sort()
    )
    expect(outcome).toEqual({
      status: 'merged',
      added: 45,
      already: 0,
      skipped: 0,
    })
    expect(s.cleared()).toBe(true)
  })

  it('keeps the store when a batch fails, for the next sign-in', async () => {
    const s = store(
      Array.from({ length: 30 }, (_, n) => line(n)),
      (call) => call === 2
    )
    expect(await mergeKeptLines(s.source)).toEqual({ status: 'failed' })
    expect(s.cleared()).toBe(false)
  })

  it('leaves out a quote that is empty or too long', async () => {
    const s = store([
      line(1, { quote: '' }),
      line(2, { quote: 'x'.repeat(1001) }),
      line(3),
    ])
    await mergeKeptLines(s.source)
    expect(s.calls.flat().map((i) => i.quote)).toEqual(['Line 3.'])
  })

  it('tells the person only when lines were added', () => {
    expect(
      mergeNotice({ status: 'merged', added: 1, already: 0, skipped: 0 })
    ).toBe(
      'Your shelf came with you · 1 line you kept in this browser is now on your account.'
    )
    expect(
      mergeNotice({ status: 'merged', added: 3, already: 1, skipped: 0 })
    ).toBe(
      'Your shelf came with you · 3 lines you kept in this browser are now on your account.'
    )
    expect(
      mergeNotice({ status: 'merged', added: 0, already: 2, skipped: 0 })
    ).toBeNull()
    expect(mergeNotice({ status: 'failed' })).toBeNull()
  })
})

describe('a follow intent', () => {
  it('is kept with the writer, and refused without one', () => {
    expect(
      parseIntent({
        kind: 'follow',
        path: '/theo',
        writerId: 'u1',
        writer: 'Theo Marsh',
      })
    ).toEqual({
      kind: 'follow',
      path: '/theo',
      writerId: 'u1',
      writer: 'Theo Marsh',
    })
    expect(
      parseIntent({ kind: 'follow', path: '/theo', writerId: 'u1' })
    ).toBeNull()
  })
})
