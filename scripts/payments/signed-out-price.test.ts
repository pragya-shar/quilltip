// @vitest-environment happy-dom
/**
 * A signed-out page and the money layer's engine, with the page's own parts:
 * the bar's live part (`LiveTip`) and the payments shell, whose code comes in
 * either order. The price on the page is the server's. A page that came with
 * none asks the engine for one at once, not when a sentence is chosen; a page
 * that has one asks for nothing more than before.
 */
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  engineCode,
  PaymentsShell,
} from '../../components/payments/PaymentsShell'
import { LiveTip, type LiveTipValue } from '../../components/read/LiveTip'
import { paymentsStore } from '../../lib/payments/store'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const auth = vi.hoisted(() => ({
  now: { isAuthenticated: false, isLoading: false },
}))
vi.mock('convex/react', async () =>
  (await import('../write/query-answers')).withSteadyReads({
    useConvexAuth: () => auth.now,
    useQuery: () => undefined,
    useMutation: () => async () => undefined,
  })
)
vi.mock('next/navigation', () => ({ usePathname: () => '/tomas/ledger' }))
vi.mock('@/hooks/payments/usePracticeAsk', () => {
  const ask = Object.assign(async () => ({ ok: false, code: null }), {
    warm: () => () => {},
  })
  return { usePracticeAsk: () => ask }
})
vi.mock('@/hooks/profile/useProfile', () => ({
  useProfile: () => ({ status: 'loading' }),
}))

const article = (tippable: boolean | null = true) =>
  ({
    id: 'jh7777s11fpgcd26ntb8fzy45s8k1jkb',
    title: 'The ledger',
    href: '/tomas/ledger',
    tippable,
    writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
  }) as never
const LINE = { text: 'Line A', startOffset: 4, endOffset: 10 } as never

let root: Root
let live: LiveTipValue | null
let loads: number
type Page = {
  bar?: boolean
  shell?: boolean
  unpriced?: boolean
  line?: boolean
  tippable?: boolean | null
}
/** Drawn first, then the clock moves twice: the engine's code is asked for
 * by a timer of the draw that the wish for it makes. */
const draw = async (page: Page) => {
  await act(async () => {
    root.render([
      page.shell ? h(PaymentsShell, { key: 'shell' }) : null,
      page.bar
        ? h(LiveTip, {
            key: 'bar',
            article: article(page.tippable),
            passage: page.line ? LINE : null,
            unpriced: page.unpriced,
            onLive: (value) => void (live = value),
          })
        : null,
    ])
  })
  for (let step = 0; step < 2; step += 1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(50)))
}

beforeEach(() => {
  vi.useFakeTimers()
  auth.now = { isAuthenticated: false, isLoading: false }
  live = null
  loads = 0
  vi.spyOn(engineCode, 'load').mockImplementation(() => {
    loads += 1
    return new Promise(() => {})
  })
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  paymentsStore.setAuth('loading')
  paymentsStore.set({ engine: 'idle' })
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a signed-out page that came with no price', () => {
  it.each<[string, Page[]]>([
    ['the bar’s code first', [{ bar: true }, { bar: true, shell: true }]],
    ['the shell’s code first', [{ shell: true }, { bar: true, shell: true }]],
    ['both at once', [{ bar: true, shell: true }]],
  ])(
    '%s: the engine is asked, once, with no sentence chosen',
    async (_, pages) => {
      for (const page of pages) await draw({ ...page, unpriced: true })
      expect(loads).toBe(1)
      await draw({ bar: true, shell: true, unpriced: true, line: true })
      expect(loads).toBe(1)
    }
  )

  it('signed out only known later: asked then', async () => {
    auth.now = { isAuthenticated: false, isLoading: true }
    await draw({ bar: true, shell: true, unpriced: true })
    expect(loads).toBe(0)
    auth.now = { isAuthenticated: false, isLoading: false }
    await draw({ bar: true, shell: true, unpriced: true })
    expect(loads).toBe(1)
  })

  it('an article that takes no tips asks for nothing', async () => {
    await draw({ bar: true, unpriced: true, tippable: false })
    await draw({ bar: true, shell: true, unpriced: true, tippable: false })
    expect(loads).toBe(0)
  })
})

describe('a signed-out page that came with its price', () => {
  it('asks for nothing before a sentence is chosen, and its price is not called away', async () => {
    await draw({ bar: true })
    await draw({ bar: true, shell: true })
    expect(loads).toBe(0)
    // No word from the engine: the bar keeps the price it has.
    expect(live!.tip).toMatchObject({
      ready: false,
      unavailable: 'signed-out',
      signedOut: null,
    })
    await draw({ bar: true, shell: true, line: true })
    expect(loads).toBe(1)
  })
})
