// @vitest-environment happy-dom
/**
 * The price behind the amounts goes by itself once it is too old to convert
 * anything, on a page left open, also when the timer that waits for that
 * fires a moment early.
 */
import { getFunctionName } from 'convex/server'
import type { ConvexReactClient } from 'convex/react'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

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
/** The time the price has left when the page opens. */
const LEFT = 5_000

let root: Root
let host: HTMLElement

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(NOW)
  answers.set('balance:session', {
    userId: 'reader',
    status: 'none',
    tokens: [],
    prices: [{ token: 'xlm', usd: '0.10', at: NOW - MAX_AGE + LEFT }],
    priceMaxAgeMs: MAX_AGE,
    settlement: { enabled: true },
    wallet: null,
    ledger: null,
  })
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

it.each([
  ['on time', 0],
  ['a moment early', 1],
])(
  'the price goes once it is too old, with a timer that fires %s',
  async (_, early) => {
    const set = globalThis.setTimeout
    let waits = 0
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms = 0
    ) => {
      if (ms !== LEFT + 1) return set(run, ms)
      waits++
      return set(run, ms - early)
    }) as typeof setTimeout)
    const services = createLiveServices(
      {} as unknown as ConvexReactClient,
      {} as LiveDeps
    )
    function Price() {
      return createElement('p', null, services.useReading()?.priceUsd ?? 'none')
    }
    act(() => root.render(createElement(Price)))
    expect(host.textContent).toBe('0.10')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LEFT)
    })
    expect(waits).toBe(1)
    expect(host.textContent).toBe('0.10')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(host.textContent).toBe('none')
  }
)
