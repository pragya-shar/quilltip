// @vitest-environment happy-dom
/**
 * Two things in the balance reading end by the clock alone, on a page left
 * open: the price behind the amounts, once it is too old to convert
 * anything, and the word that money is accepted, once the Tab's state was
 * read too long ago. Each goes at its time, also when the timer that waits
 * for it fires early or the time passes before that timer is set.
 */
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { act, createElement, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The wallet kit reaches the browser's wallets; the test stands in for it.
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({ wallet: {} }))
const answers = vi.hoisted(() => new Map<string, unknown>())
vi.mock('@/lib/convex/useSteadyQuery', () => ({
  useSteadyQuery: (query: Parameters<typeof getFunctionName>[0]) =>
    answers.get(getFunctionName(query)),
}))

import { createLiveServices, type LiveDeps } from '@/lib/addMoney/live/services'

const NOW = Date.UTC(2026, 11, 22, 8, 0)
const MAX_AGE = 600_000
/** The time each figure has left when the page opens. */
const LEFT = 5_000

let root: Root
let host: HTMLElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(NOW)
  answers.set('tabs:getMyTab', null)
  answers.set('sponsorStore:passkeyTipAvailable', false)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  answers.clear()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** The server's answer: the price at `priceAt`, the Tab's state read at
 * `readAt`; each left out when null. */
function answer(priceAt: number | null, readAt: number | null) {
  answers.set('balance:session', {
    userId: 'reader',
    status: 'none',
    tokens: [],
    prices:
      priceAt === null ? [] : [{ token: 'xlm', usd: '0.10', at: priceAt }],
    priceMaxAgeMs: MAX_AGE,
    settlement: {
      enabled: true,
      ...(readAt !== null && {
        tabStateReadAt: readAt,
        tabStateMaxSilenceMs: MAX_AGE,
      }),
    },
    wallet: { address: 'GREADER' },
    ledger: null,
  })
}

/** Draws the reading; the returned function draws the page once more, as
 * anything else on it may. `drawn` runs after the first draw, before the
 * timers are set. */
function open(drawn: () => void = () => {}, deps = {} as LiveDeps) {
  const services = createLiveServices({} as unknown as ConvexReactClient, deps)
  function Page() {
    const reading = services.useReading()
    useLayoutEffect(() => void drawn(), [])
    return createElement(
      'p',
      null,
      `${reading?.priceUsd ?? 'no price'}, ${reading?.accepting ? 'open' : 'closed'}`
    )
  }
  const draw = () => act(() => root.render(createElement(Page)))
  draw()
  return draw
}
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const said = () => host.textContent

const AT = NOW - MAX_AGE
describe.each([
  {
    what: 'the price',
    set: (left: number) => answer(AT + left, null),
    gone: 'no price, open',
  },
  {
    what: 'the word that money is accepted',
    set: (left: number) => answer(null, AT + left),
    gone: 'no price, closed',
  },
])('$what', ({ set, gone }) => {
  const stands = gone === 'no price, open' ? '0.10, open' : 'no price, open'

  it.each([0, 1, 250])(
    'goes 1 ms past its full age, with a timer %i ms early',
    async (early) => {
      const timer = globalThis.setTimeout
      let waits = 0
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
        run: () => void,
        ms = 0
      ) => {
        if (ms !== LEFT + 1) return timer(run, ms)
        waits++
        return timer(run, ms - early)
      }) as typeof setTimeout)
      set(LEFT)
      open()
      expect(said()).toBe(stands)
      await pass(LEFT)
      expect(waits).toBe(1)
      expect(said()).toBe(stands)
      await pass(1)
      expect(said()).toBe(gone)
    }
  )

  it('goes on a page opened in its last millisecond', async () => {
    set(0)
    open()
    expect(said()).toBe(stands)
    await pass(1)
    expect(said()).toBe(gone)
  })

  it('goes when its time passes between the draw and the timer', async () => {
    set(0)
    open(() => vi.setSystemTime(NOW + 1))
    await pass(0)
    expect(said()).toBe(gone)
  })

  it('goes when the page is drawn again after its time, before a late timer', async () => {
    set(LEFT)
    // This browser's keys are read first. After that a draw changes nothing
    // in the reading, so only the time read again does.
    const draw = open(undefined, { config: () => ({}) } as LiveDeps)
    await pass(0)
    // The clock moves on, as over a sleep, and no timer has run yet.
    vi.setSystemTime(NOW + LEFT + 10)
    draw()
    await pass(LEFT + 1)
    expect(said()).toBe(gone)
  })
})

it('each goes at its own time', async () => {
  answer(AT + LEFT, AT + 2 * LEFT)
  open()
  await pass(LEFT + 1)
  expect(said()).toBe('no price, open')
  await pass(LEFT - 1)
  expect(said()).toBe('no price, open')
  await pass(1)
  expect(said()).toBe('no price, closed')
})

it.each([
  ['nobody is signed in', () => answers.set('balance:session', null)],
  ['nothing has an end', () => answer(null, null)],
  ['both have ended', () => answer(AT - 1, AT - 1)],
])('sets no timer when %s', (_, set) => {
  set()
  open()
  expect(vi.getTimerCount()).toBe(0)
})
