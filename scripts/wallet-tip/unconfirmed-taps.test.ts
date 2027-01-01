// @vitest-environment happy-dom
// "Keep reading" under a wallet tip that was never confirmed, in the real tip
// bar: the button that offers the next wallet tip comes back in its place, so
// quick taps on the one must never press the other. The wallet and the
// server are the test's.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_WALLET_TIP = 'on'
  return { load: vi.fn(), wallet: vi.fn() }
})
vi.mock('@/components/read/walletTipLoader', () => ({
  loadWalletTipServices: h.load,
}))
vi.mock('convex/react', () => ({
  useConvex: () => null,
  useMutation: () => async () => null,
  useQuery: () => undefined,
}))
// The page has been in front of the reader a while.
vi.mock('@/components/read/pageShown', () => ({
  cameWithPage: () => false,
  showingArticle: () => {},
}))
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
      createElement('div', { className: 'qt-read__dock' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: { cents: 1840, display: '$18.40' },
    status: 'ready',
  }),
}))

import '@/components/read/WalletTipAction'
import { TipBar } from '@/components/read/TipBar'
import { walletTip } from '@/components/read/walletTipStore'
import { paymentsStore } from '@/lib/payments/store'
import { PENDING_KEY } from '@/lib/walletTip/pending'
import { WORDS } from '@/lib/walletTip/words'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { lineActsFirst, noKeep } from '../read/lineActsFirst'

lineActsFirst()

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: false,
  walletTippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
}
const OFFER = 'Tip Tomás $1 from wallet'

let root: Root
let host: HTMLElement
const row = () => host.querySelector('.qt-read__wallet')!
const button = () => row().querySelector<HTMLButtonElement>('button')!
const says = () => button().textContent!.trim()
const note = () => row().querySelector('.qt-tip__note')?.textContent ?? null
const wait = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

const made = (event: Event) => {
  const at = performance.now()
  Object.defineProperty(event, 'timeStamp', { get: () => at })
  return event
}
/** A finger on whatever stands in the wallet's place now. */
const tap = () =>
  act(async () => {
    const at = button()
    for (const type of ['pointerdown', 'pointerup'])
      at.dispatchEvent(
        made(new PointerEvent(type, { bubbles: true, isPrimary: true }))
      )
    at.dispatchEvent(
      made(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
    )
  })
/** Enter, on the button that has focus. */
const enter = () =>
  act(async () => {
    const at = button()
    at.dispatchEvent(
      made(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }))
    )
    at.dispatchEvent(
      made(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 0 })
      )
    )
    at.dispatchEvent(
      made(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' }))
    )
  })

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  // The store knows of nobody signed in, as the kept tip says.
  paymentsStore.setAuth('signed-out')
  sessionStorage.setItem(
    PENDING_KEY,
    JSON.stringify({
      requestId: 'req-kept',
      observerKey: 'd'.repeat(64),
      articleId: ARTICLE.id,
      submissionId: 'sub-1',
      txHash: null,
      maxTime: Math.floor(Date.now() / 1000) - 600,
      clockOffsetMs: 0,
      line: null,
      amountCents: 100,
      startedAt: Date.now() - 900_000,
      reader: null,
    })
  )
  h.wallet.mockReset()
  h.load.mockReset().mockResolvedValue({
    connection: async () => 'GREADER',
    wallets: async () => [],
    connect: async () => 'GREADER',
    // The wallet's prompt stays open.
    pay: (input: unknown) => {
      h.wallet(input)
      return new Promise(() => {})
    },
    record: async () => {},
    watch: () => () => {},
    newObserverKey: () => 'e'.repeat(64),
    newRequestId: () => 'req-new',
    now: () => Date.now(),
    store: () => sessionStorage,
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root.render(
      createElement(TipBar, {
        article: ARTICLE,
        firstPaint: { control: true, known: true, offer: null },
        live: null,
        passage: null,
        keep: noKeep,
        onLockChange: () => {},
        onSent: () => {},
      } as never)
    )
  )
  // The wallet's part of the bar, and its draw.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  vi.useFakeTimers()
  await wait(5_000)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  walletTip.stop()
  sessionStorage.clear()
  paymentsStore.setAuth('loading')
  vi.useRealTimers()
})

const nothingAsked = () => {
  expect(h.load).not.toHaveBeenCalled()
  expect(h.wallet).not.toHaveBeenCalled()
}

describe('"Keep reading" under a wallet tip that was never confirmed', () => {
  it('stands where the next wallet tip is offered', () => {
    expect(note()).toBe(WORDS.unconfirmedLast)
    expect(says()).toBe('Keep reading')
  })

  for (const [how, press] of [
    ['tap', tap],
    ['Enter', enter],
  ] as const)
    it.each([0, 120, 300, 500])(
      `a second ${how} %i ms after the first asks no wallet and starts no tip`,
      async (after) => {
        await press()
        expect(note()).toBeNull()
        expect(says()).toBe(OFFER)
        await wait(after)
        await press()
        await wait(SELF_CLOSE_HOLD_MS)
        nothingAsked()
        expect(says()).toBe(OFFER)
        expect(sessionStorage.getItem(PENDING_KEY)).toBeNull()
        // One of its own, later, is a tip.
        await wait(SELF_CLOSE_HOLD_MS)
        await press()
        expect(h.wallet).toHaveBeenCalledTimes(1)
      }
    )

  it('nor do four taps in half a second', async () => {
    await tap()
    for (const more of [0, 120, 180, 200]) {
      await wait(more)
      await tap()
    }
    await wait(SELF_CLOSE_HOLD_MS)
    nothingAsked()
    expect(says()).toBe(OFFER)
  })
})
