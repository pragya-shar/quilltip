// @vitest-environment happy-dom
/**
 * An open receipt belongs to one account. When the page no longer shows that
 * account (its session is being checked, it signed out, another one signed
 * in), nothing of the tip stands on the screen: not the article, the writer,
 * the passage, the amount or the public record. A new session of the same
 * account changes nothing.
 *
 * Drawn by the shell's own sheet stack and host, on the store the live page
 * reads, under the two contexts that say whose page it is.
 */
import { act, createElement as h, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '@/lib/payments/outbox'
import type { ActivityItem } from '@/lib/payments/types'
import type { Visibility } from '@/lib/auth/privateView'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('convex/react', () => ({}))
vi.mock('next/navigation', () => ({ usePathname: () => '/pocket' }))
vi.mock('@/components/pocket/pocket.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/lib/pocket/liveSource', () => ({ liveSource: {} }))

const NOW = 1_800_000_000_000
const TITLE = 'Leave It Overnight'
const WRITER = 'Theo Park'
const LINE = 'It came with the house.'
const TX = 'ab'.repeat(32)
const PRIVATE = [TITLE, WRITER, LINE, '$1', TX]

let host: HTMLElement
let root: Root

async function opened(kind: 'waiting' | 'arrived') {
  vi.resetModules()
  const { SheetHost } = await import('@/shell/SheetHost')
  const { sheetStack } = await import('@/shell/sheetStack')
  const { PocketSourceContext, unwiredSource } =
    await import('@/lib/pocket/source')
  const { useActivity } = await import('@/hooks/payments/useActivity')
  const { useBalance } = await import('@/hooks/payments/useBalance')
  const { paymentsStore } = await import('@/lib/payments/store')
  const { sendingItemOf } = await import('@/lib/payments/views')
  const { formatMoney, formatTokenAmount } =
    await import('@/lib/payments/money')
  const waiting = sendingItemOf(
    {
      requestId: 'r1',
      articleId: 'article-1',
      passage: { text: LINE },
      amountCents: 100,
      createdAt: NOW - 2_000,
      meta: { articleTitle: TITLE, writerName: WRITER, href: '/theo/l' },
      waiting: true,
    } as unknown as OutboxEntry,
    NOW
  )
  const item =
    kind === 'waiting'
      ? waiting
      : ({
          ...waiting,
          waiting: undefined,
          status: 'on-chain',
          paid: waiting.amount,
          txHash: TX,
        } as unknown as ActivityItem)
  const source = {
    ...unwiredSource,
    useWired: () => true,
    format: {
      money: (cents: number) => formatMoney(cents),
      token: (base: string) => formatTokenAmount(base),
    },
    // The live page's own two reads.
    useActivity,
    useBalance,
  }
  const list = {
    status: 'ready' as const,
    items: [item],
    canLoadMore: false,
    loadMore: () => {},
  }
  const { PrivateView, VisiblePair } = await import('@/lib/auth/privateView')
  let become!: (next: { view: Visibility; pair: string | null }) => void
  /** The page's sign-in, as the provider of it says. */
  function Page() {
    const [now, setNow] = useState<{ view: Visibility; pair: string | null }>({
      view: 'current',
      pair: 'reader-a|session-1',
    })
    become = setNow
    return h(
      VisiblePair.Provider,
      { value: now.pair },
      h(PrivateView.Provider, { value: now.view }, h(SheetHost))
    )
  }
  const signedIn = (pair: string) =>
    paymentsStore.set({
      auth: 'signed-in',
      session: pair,
      owner: pair,
      readerActivity: list as never,
    })
  signedIn('reader-a|session-1')
  await act(async () =>
    root.render(h(PocketSourceContext.Provider, { value: source }, h(Page)))
  )
  await act(async () => void sheetStack.open('pocket-receipt', { item }))
  await vi.waitFor(
    async () => {
      await act(async () => {})
      expect(document.body.textContent).toContain(TITLE)
    },
    { timeout: 10_000 }
  )
  /** One commit and nothing after it: what the browser draws next. */
  const atOnce = (view: Visibility, pair: string | null) => {
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    env.IS_REACT_ACT_ENVIRONMENT = false
    flushSync(() => become({ view, pair }))
    env.IS_REACT_ACT_ENVIRONMENT = true
  }
  return { store: paymentsStore, sheetStack, signedIn, atOnce }
}

/** Every word and link on the page, hidden ones too. */
const page = () => document.body.innerHTML
const stands = () => PRIVATE.filter((word) => page().includes(word))
/** Longer than any closing or fading of a sheet. */
const later = () =>
  act(async () => void (await new Promise((r) => setTimeout(r, 600))))

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

describe.each(['waiting', 'arrived'] as const)(
  'the receipt of a tip: %s',
  (kind) => {
    it('goes while the page checks whether the session has ended', async () => {
      const { store, sheetStack, signedIn, atOnce } = await opened(kind)
      expect(stands()).toContain(TITLE)
      atOnce('checking', 'reader-a|session-1')
      expect(stands()).toEqual([])
      await act(async () => store.setAuth('loading'))
      await later()
      expect(stands()).toEqual([])
      expect(sheetStack.isOpen('pocket-receipt')).toBe(true)
      // The same reader finds it again.
      await act(async () => signedIn('reader-a|session-1'))
      await act(async () => atOnce('current', 'reader-a|session-1'))
      expect(stands()).toContain(TITLE)
    })

    it('goes at a sign-out, also one from another tab', async () => {
      const { store, sheetStack, atOnce } = await opened(kind)
      atOnce('signed-out', null)
      expect(stands()).toEqual([])
      await act(async () => {
        store.setSession(null)
        store.setAuth('signed-out')
      })
      expect(stands()).toEqual([])
      await later()
      expect(stands()).toEqual([])
      expect(sheetStack.get()).toEqual([])
    })

    it('goes when this browser holds the session of another account', async () => {
      const { store, sheetStack, atOnce } = await opened(kind)
      atOnce('current', 'reader-b|session-2')
      expect(stands()).toEqual([])
      await act(async () => store.setSession('reader-b|session-2'))
      await later()
      expect(stands()).toEqual([])
      expect(sheetStack.get()).toEqual([])
    })

    it('stays over a new session of the same account', async () => {
      const { store, signedIn, atOnce } = await opened(kind)
      await act(async () => atOnce('current', 'reader-a|session-3'))
      expect(stands()).toContain(TITLE)
      await act(async () => store.setSession('reader-a|session-3'))
      await act(async () => signedIn('reader-a|session-3'))
      await later()
      expect(stands()).toContain(TITLE)
    })
  }
)
