// @vitest-environment happy-dom
// A press made while the bar is still hydrating: the store already knows
// the reader's session, but the bar's first render reads the server's
// snapshot (none). The press must not be dropped as another reader's.
import { createElement } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
const reading = vi.hoisted(() => ({
  value: { auth: 'signed-in', available: null, status: 'ready' } as {
    auth: string
    available: null
    status: string
  },
}))
vi.mock('@/shell/balance', () => ({ useBalanceReading: () => reading.value }))

import { TipBar, type SentTip } from '@/components/read/TipBar'
import { paymentsStore } from '@/lib/payments/store'
import { heldWays } from '@/components/read/heldWays'

const ARTICLE_ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345' as never
const ARTICLE = {
  id: ARTICLE_ID,
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
const KEY = '__convexAuthJWT_httpsxconvexcloud'
const token = (sub: string) =>
  `h.${btoa(JSON.stringify({ sub })).replace(/=+$/, '')}.s`

/** Until React has drawn and run its effects, and drawn what they changed.
 * Counted in turns of the event loop, not in time: each piece of that work
 * takes a turn, however long it runs. A timer can end before work that was
 * queued ahead of it, when a busy machine draws slowly. */
const settle = async () => {
  for (let turn = 0; turn < 30; turn++) {
    await new Promise((done) => setTimeout(done, 0))
    await new Promise((done) => setImmediate(done))
  }
}

let host: HTMLElement
const sent: SentTip[] = []
const props = () => ({
  article: ARTICLE,
  firstPaint: FIRST as never,
  live: null,
  passage: null,
  kept: false,
  keepPending: false,
  onKeepChange: () => {},
  onLockChange: () => {},
  onSent: (tip: SentTip) => void sent.push(tip),
})

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false
  process.env.NEXT_PUBLIC_CONVEX_URL = 'https://x.convex.cloud'
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  host.remove()
  localStorage.removeItem(KEY)
  paymentsStore.readSession()
  delete process.env.NEXT_PUBLIC_CONVEX_URL
})

describe("a press before the bar's first effects have run", () => {
  it("the press is the first to read the token: kept, not dropped as another reader's", async () => {
    // Nothing has read the token yet when the bar first draws.
    localStorage.setItem(KEY, token('u1|s1'))
    paymentsStore.setSession(null)
    const root = createRoot(host)
    // The tap lands after the bar is on the page and before its effects
    // run (a browser that paints first, as WebKit does).
    const tapped = new Promise<void>((done) => {
      const watch = new MutationObserver(() => {
        const button = host.querySelector<HTMLElement>(
          '[data-when="held"] .qt-tip__button'
        )
        if (!button) return
        watch.disconnect()
        button.click()
        done()
      })
      watch.observe(host, { childList: true, subtree: true })
    })
    root.render(createElement(TipBar, props()))
    await tapped
    await settle()
    const held = host.querySelector('[data-when="held"]')!.textContent
    expect(held).not.toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    root.unmount()
  })
})

describe('a change of reader drops a waiting press at once', () => {
  const tapAfterInsert = (after?: () => void, before?: () => void) =>
    new Promise<void>((done) => {
      const watch = new MutationObserver(() => {
        const button = host.querySelector<HTMLElement>(
          '[data-when="held"] .qt-tip__button'
        )
        if (!button) return
        watch.disconnect()
        before?.()
        button.click()
        after?.()
        done()
      })
      watch.observe(host, { childList: true, subtree: true })
    })
  const held = () => host.querySelector('[data-when="held"]')!.textContent

  it('another reader in the same moment, before the first effects: dropped, with Nothing sent', async () => {
    localStorage.setItem(KEY, token('u1|s1'))
    paymentsStore.setSession(null)
    const root = createRoot(host)
    const tapped = tapAfterInsert(() => {
      // Another reader's token, read right after the tap.
      localStorage.setItem(KEY, token('u2|s2'))
      paymentsStore.readSession()
    })
    root.render(createElement(TipBar, props()))
    await tapped
    await settle()
    expect(held()).toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).toBeNull()
    root.unmount()
  })

  it("the bar first drew for another reader, and the press is this one's for a moment: dropped", async () => {
    // The store holds the other reader when the bar first draws, so its
    // session never changes between the bar's renders.
    localStorage.setItem(KEY, token('u2|s2'))
    paymentsStore.readSession()
    const root = createRoot(host)
    // The tap reads this tab's token, then the other reader's is back.
    const tapped = tapAfterInsert(
      () => {
        localStorage.setItem(KEY, token('u2|s2'))
        paymentsStore.readSession()
      },
      () => localStorage.setItem(KEY, token('u1|s1'))
    )
    root.render(createElement(TipBar, props()))
    await tapped
    await settle()
    expect(held()).toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).toBeNull()
    root.unmount()
  })

  it('another reader while the press waits: dropped before any hand-over or limit', async () => {
    localStorage.setItem(KEY, token('u1|s1'))
    paymentsStore.readSession()
    const root = createRoot(host)
    root.render(createElement(TipBar, props()))
    await settle()
    host
      .querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')!
      .click()
    await settle()
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    localStorage.setItem(KEY, token('u2|s2'))
    paymentsStore.readSession()
    await settle()
    expect(held()).toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).toBeNull()
    root.unmount()
  })

  it('the same reader read again while the press waits: kept', async () => {
    localStorage.setItem(KEY, token('u1|s1'))
    paymentsStore.readSession()
    const root = createRoot(host)
    root.render(createElement(TipBar, props()))
    await settle()
    host
      .querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')!
      .click()
    await settle()
    paymentsStore.setSession(null)
    paymentsStore.readSession()
    await settle()
    expect(held()).not.toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    root.unmount()
  })
})

describe('a press while the bar hydrates', () => {
  it('the store knew the session before hydration: the press is kept', async () => {
    // The server render: no session.
    paymentsStore.setSession(null)
    host.innerHTML = renderToString(createElement(TipBar, props()))
    // In the browser the shell has read the token before the bar hydrates.
    localStorage.setItem(KEY, token('u1|s1'))
    paymentsStore.readSession()
    expect(paymentsStore.get().session).not.toBeNull()
    const root = hydrateRoot(host, createElement(TipBar, props()))
    // A tap on the server's button at once: it hydrates the bar
    // synchronously and is then handled.
    host
      .querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')!
      .click()
    await settle()
    const held = host.querySelector('[data-when="held"]')!.textContent
    expect(held).not.toContain('Nothing sent')
    expect(host.querySelector('[data-taken]')).not.toBeNull()
    root.unmount()
  })
})

describe('a press on the set-up before the first effects, while the key check runs', () => {
  const deviceLive = (keyHold: 'checking' | 'no') =>
    ({
      tip: {
        state: { phase: 'idle' },
        amount: { cents: 100, display: '$1.00', short: '$1' },
        blocked: null,
        amounts: [],
        setAmount: () => {},
        tip: async () => {},
        reset: () => {},
        ready: true,
        warming: false,
        queued: false,
        missed: false,
        unavailable: 'device',
        signedOut: null,
      },
      balance: {
        status: 'ready',
        limits: null,
        available: { cents: 500, display: '$5.00' },
      },
      short: (m: unknown) => m,
      outcome: null,
      keyHold,
      keyCause: null,
      ways: heldWays,
    }) as never

  it("waits for the check as this reader's press, and opens the choices on its answer", async () => {
    const { sheetStack } = await import('@/shell/sheetStack')
    const opened: string[] = []
    const spy = vi.spyOn(sheetStack, 'open').mockImplementation(((
      id: string
    ) => {
      opened.push(id)
      return true
    }) as never)
    // A token nothing has read yet when the bar first draws.
    localStorage.setItem(KEY, token('u1|s1'))
    paymentsStore.setSession(null)
    const root = createRoot(host)
    const tapped = new Promise<void>((done) => {
      const watch = new MutationObserver(() => {
        const button = host.querySelector<HTMLElement>(
          '[data-when="held"] button'
        )
        if (!button) return
        watch.disconnect()
        button.click()
        done()
      })
      watch.observe(host, { childList: true, subtree: true })
    })
    root.render(
      createElement(TipBar, { ...props(), live: deviceLive('checking') })
    )
    await tapped
    await settle()
    root.render(createElement(TipBar, { ...props(), live: deviceLive('no') }))
    await settle()
    expect(opened).toEqual(['read-no-key-tip'])
    root.unmount()
    spy.mockRestore()
  })
})
