// @vitest-environment happy-dom
/**
 * What the writer's list of tipped words makes of its tips
 * (lib/pocket/tippedWords.ts): exact figures with no rounding, each state by
 * itself, no asset added to another, and an order that keeps its places.
 */
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WordsFigures } from '@/components/pocket/words/WordsFigures'
import { WordsGist } from '@/components/pocket/words/WordsGist'
import {
  figuresOf,
  inShownOrder,
  testAmount,
  wordsByArticle,
  type WordsEntry,
} from '@/lib/pocket/tippedWords'

let made = 0
/** One tip of `cents`, arrived unless `over` says otherwise. */
function tip(cents: number, over: Partial<WordsEntry> = {}): WordsEntry {
  const net = Math.round(cents * 9_750) / 10_000
  return {
    id: `tip-${++made}` as WordsEntry['id'],
    requestId: null,
    role: 'writer',
    counterparty: { name: 'A reader', username: null },
    article: {
      id: 'one' as WordsEntry['article']['id'],
      title: 'One',
      slug: 'one',
      authorUsername: null,
    },
    passage: 'A line.',
    amountCents: cents,
    netCents: net,
    paidCents: cents,
    paidNetCents: net,
    feeCents: cents - net,
    unpaidCents: 0,
    unpaidNetCents: 0,
    state: 'on-chain',
    notPaidReason: null,
    at: 1,
    txHash: null,
    baseUnits: { token: 'XLM', gross: '1000', net: '975' },
    line: 'line',
    start: 0,
    out: false,
    paidNetUnits: '975',
    ...over,
  }
}
const none = { paidCents: 0, paidNetCents: 0, paidNetUnits: '0' }

describe('the figures of a line', () => {
  it('sums whole parts of a cent, so many small shares lose nothing', () => {
    const tips = Array.from({ length: 1_000 }, () => tip(1))
    expect(figuresOf(tips)).toEqual([
      {
        kind: 'arrived',
        cents: 975,
        exact: [{ token: 'XLM', units: '975000' }],
      },
    ])
    // The same sum in floating point is not that number.
    expect(tips.reduce((sum, t) => sum + t.netCents / 100, 0)).not.toBe(9.75)
  })

  it('keeps every state apart, in one order, and leaves out the ones with nothing', () => {
    const kinds = figuresOf([
      tip(100, {
        ...none,
        unpaidCents: 100,
        unpaidNetCents: 97.5,
        state: 'not-paid',
        notPaidReason: 'shortfall',
      }),
      tip(100, { ...none, state: 'accepted' }),
      tip(100, { out: true }),
      tip(100, { out: null }),
      tip(100),
      tip(100, { ...none, state: 'not-paid', notPaidReason: 'expired' }),
    ]).map(({ kind, cents }) => [kind, cents])
    expect(kinds).toEqual([
      ['arrived', 97.5],
      ['either', 97.5],
      ['paid', 97.5],
      ['coming', 97.5],
      ['waiting', 97.5],
    ])
  })

  it('never adds one asset to another, nor to one with no known name', () => {
    const units = (token: WordsEntry['baseUnits']['token'], net: string) =>
      tip(10, { baseUnits: { token, gross: net, net }, paidNetUnits: net })
    expect(
      figuresOf([units('XLM', '5'), units('USDC', '7'), units(null, '9')])[0]!
        .exact
    ).toEqual([
      { token: 'XLM', units: '5' },
      { token: 'USDC', units: '7' },
      { token: null, units: '9' },
    ])
  })

  it('writes an exact amount as test money, whatever its size', () => {
    expect(testAmount({ token: 'XLM', units: '3900000' })).toBe('0.39 test XLM')
    expect(testAmount({ token: 'XLM', units: '1' })).toBe('0.0000001 test XLM')
    expect(testAmount({ token: 'USDC', units: '9750000' })).toBe(
      '0.975 test USDC'
    )
    expect(testAmount({ token: null, units: '5' })).not.toMatch(/XLM|USDC/)
  })
})

describe('a closed line', () => {
  const units = (token: WordsEntry['baseUnits']['token'], net: string) => ({
    baseUnits: { token, gross: net, net },
    paidNetUnits: net,
  })
  /** Its short row, and the figures it opens to. */
  function drawn(tips: WordsEntry[], newest: number | null = null) {
    const figures = figuresOf(tips)
    const gist = document.createElement('div')
    gist.innerHTML = renderToStaticMarkup(
      h(WordsGist, { figures, tips: tips.length, newest, open: false })
    )
    const text = (selector: string) =>
      gist.querySelector(selector)?.textContent ?? null
    const all = document.createElement('div')
    all.innerHTML = renderToStaticMarkup(h(WordsFigures, { figures }))
    return {
      count: text('.qt-words__count'),
      dollars: text('.qt-words__came .qt-money__digits'),
      exact: text('.qt-words__came .qt-words__exact'),
      states: text('.qt-words__came > :last-child'),
      open: all.textContent,
    }
  }

  it('has one figure for one state, and only the names for several', () => {
    expect(drawn([tip(100), tip(10)])).toMatchObject({
      count: '2 tips',
      dollars: '$1.0725',
      exact: null,
      states: 'Arrived',
    })
    const mixed = drawn([tip(100), tip(10, { out: true })], 25)
    expect(mixed).toMatchObject({
      count: '2 of your newest 25 tips',
      dollars: null,
      exact: null,
      states: 'Arrived, paid to you',
    })
    expect(mixed.open).toContain('$0.975')
    expect(mixed.open).toContain('$0.0975')
  })

  it('never shows money that may not come as if it were earned', () => {
    const short = tip(100, {
      ...none,
      unpaidCents: 100,
      unpaidNetCents: 97.5,
      state: 'not-paid',
      notPaidReason: 'shortfall',
    })
    expect(drawn([short])).toMatchObject({
      dollars: null,
      exact: null,
      states: 'Waiting for balance',
    })
  })

  it('has the exact amount of a share too small for dollars, and never adds two assets', () => {
    const small = { netCents: 0, paidNetCents: 0 }
    const one = tip(0, { ...small, ...units('XLM', '3') })
    expect(drawn([one])).toMatchObject({
      dollars: null,
      exact: '0.0000003 test XLM',
      states: 'Arrived',
    })
    const both = drawn([one, tip(0, { ...small, ...units('USDC', '4') })])
    expect(both).toMatchObject({ dollars: null, exact: null })
    expect(both.open).toContain('0.0000003 test XLM')
    expect(both.open).toContain('0.0000004 test USDC')
  })
})

describe('the lines of an article', () => {
  it('tells the same words in two sentences apart, and two choices in one', () => {
    const [article] = wordsByArticle(
      [
        tip(1, { line: 'b', start: 90 }),
        tip(1, { line: 'a', start: 10 }),
        tip(1, { line: 'a', start: 10 }),
        tip(1, { line: 'a', start: 12, passage: 'line' }),
        tip(1, { line: null, start: null, passage: null }),
      ],
      { inOrder: true }
    )
    expect(
      article!.lines.map((l) => [l.words, l.again, l.tips.length])
    ).toEqual([
      ['A line.', true, 2],
      ['line', false, 1],
      ['A line.', true, 1],
      [null, false, 1],
    ])
  })

  it('keeps the places lines were first shown at', () => {
    expect(inShownOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual([
      'a',
      'b',
      'c',
    ])
    // New since: first. From an older page: last.
    expect(inShownOrder(['a', 'b'], ['new', 'b', 'a', 'old'])).toEqual([
      'new',
      'a',
      'b',
      'old',
    ])
    expect(inShownOrder(['a', 'b'], ['b'])).toEqual(['b'])
    expect(inShownOrder([], ['a', 'b'])).toEqual(['a', 'b'])
    expect(inShownOrder(['a'], ['x', 'y'])).toEqual(['x', 'y'])
  })
})
