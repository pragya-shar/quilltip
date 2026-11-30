// @vitest-environment happy-dom
// The real tip bar with the first-tip path switched on: a signed-out press
// that a newcomer's first tip takes, the line kept while the account opens,
// the store's unsent end said in the bar, and the tip sent only from the
// account's own user.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
const router = vi.hoisted(() => ({ push: vi.fn() }))
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({
    push: router.push,
    replace() {},
    prefetch() {},
    back() {},
  }),
}))
// The hand-off is loaded with next/dynamic in the page: the real one here.
// The first tip's parts are loaded with next/dynamic in the page: the real
// ones here, by the module each loader names.
vi.mock('next/dynamic', async () => {
  const Handoff = (await import('@/components/read/FirstTipHandoff')).default
  const View = (await import('@/components/read/FirstTipView')).default
  return {
    default: (load: () => unknown) =>
      String(load).includes('FirstTipView') ? View : Handoff,
  }
})
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
const opened = vi.hoisted(() => ({ calls: 0 }))
vi.mock('@/shell/firstTipBar', async () => {
  const { useFirstTip } = await import('@/shell/firstTipState')
  const { firstTip } = await import('@/shell/firstTip')
  return {
    openFirstTip: () => {
      opened.calls += 1
      return true
    },
    useFirstTip,
    dropFirstTip: (id: string) => firstTip.dropped(id),
  }
})
const reading = vi.hoisted(() => ({
  value: { auth: 'signed-out', available: null, status: 'signed-out' } as {
    auth: string
    available: null
    status: string
  },
}))
vi.mock('@/shell/balance', () => ({ useBalanceReading: () => reading.value }))

import { TipBar } from '@/components/read/TipBar'
import { firstTipKit } from '@/components/read/firstTipKit'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { paymentsStore } from '@/lib/payments/store'
import { firstTip, firstTipWriter } from '@/shell/firstTip'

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
const money = (cents: number) => ({
  cents,
  display: formatMoney(cents),
  short: formatMoney(cents, { short: true }),
})
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
const LINE: ChosenLine = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine

function controller(over: Partial<TipController> = {}): TipController {
  return {
    state: { phase: 'idle' },
    amount: money(100),
    blocked: null,
    amounts: [100, 200, 300, 500].map(money),
    setAmount: vi.fn(),
    tip: vi.fn(async () => {}),
    reset: vi.fn(),
    ready: true,
    warming: false,
    queued: false,
    missed: false,
    unavailable: null,
    signedOut: { amount: money(100) } as never,
    ...over,
  }
}
const live = (tip: TipController): LiveTipValue => ({
  tip,
  balance: { status: 'ready', limits: null } as never,
  short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
  outcome: null,
  keyHold: 'unknown',
  keyCause: null,
})

const opening = {
  phase: 'opening' as const,
  id: 'first-tip-1',
  articleId: ARTICLE_ID as unknown as string,
  passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  detail: 'Opening your account',
}

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
const locks: boolean[] = []
const heldLines: (ChosenLine | null)[] = []

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const flush = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) {
      // The press loads its code with import(): let it arrive.
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(0)
    }
  })
const pressSignedOut = async () => {
  const link = host.querySelector<HTMLElement>(
    '[data-when="signed-out"] .qt-read__signin'
  )!
  act(() => link.click())
  await flush()
}
const dockText = () => host.textContent ?? ''

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  opened.calls = 0
  locks.length = 0
  heldLines.length = 0
  reading.value = { auth: 'signed-out', available: null, status: 'signed-out' }
  firstTipWriter.set({ phase: 'idle' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: live(controller()),
    passage: LINE,
    kept: false,
    keepPending: false,
    onKeepChange: () => {},
    onLockChange: (locked) => void locks.push(locked),
    onHoldLine: (line) => void heldLines.push(line),
    onSent: () => {},
    // As the article page passes it (components/read/ArticleIsland.tsx).
    newcomerKit: firstTipKit,
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  act(() => root.unmount())
  host.remove()
  firstTipWriter.set({ phase: 'idle' })
  vi.useRealTimers()
})

describe('the tip bar with the first tip on', () => {
  it('a signed-out press opens the first tip; the line stays locked while the account opens', async () => {
    render()
    await pressSignedOut()
    expect(opened.calls).toBe(1)
    await act(async () => firstTipWriter.set(opening))
    await flush()
    expect(locks.at(-1)).toBe(true)
    expect(dockText()).toContain('Opening your account')
  })

  it('the press is drawn as pressed from the tap until the sheet answers', async () => {
    render()
    const link = host.querySelector<HTMLElement>(
      '[data-when="signed-out"] .qt-read__signin'
    )!
    act(() => link.click())
    expect(link.hasAttribute('data-opening')).toBe(true)
    await flush()
    expect(opened.calls).toBe(1)
    expect(link.hasAttribute('data-opening')).toBe(false)
  })

  it('a redraw that clears the line while the account opens: the tip still goes for the line', async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    // The page draws again and the line is no longer chosen.
    render({ passage: null })
    await flush()
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const signedIn = controller({
      signedOut: null,
      target: {
        kind: 'passage',
        articleId: ARTICLE_ID,
        passage: LINE,
      } as never,
    })
    render({ live: live(signedIn) })
    await act(async () =>
      firstTipWriter.set({ ...opening, phase: 'ready', account: 'user-new' })
    )
    await flush()
    render({ live: live(signedIn) })
    await flush()
    expect(signedIn.tip).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).toBe('handed')
    paymentsStore.setSession(null)
  })

  it('without the kit (every page but the article), a press opens sign-in, never a first tip', async () => {
    render({ newcomerKit: undefined })
    await pressSignedOut()
    expect(opened.calls).toBe(0)
  })

  it('the bar away from the article never starts a first tip', async () => {
    render({ away: true })
    await pressSignedOut()
    expect(opened.calls).toBe(0)
  })

  it("signed out while the account opens: the line is held as the bar's target (its band stays)", async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    expect(heldLines.at(-1)).toEqual(LINE)
  })

  it('the ready tip waits for the balance up to 30 s: still waiting at 10 s and 29 s, then said unsent', async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    reading.value = { auth: 'signed-in', available: null, status: 'loading' }
    render({ live: live(controller({ signedOut: null, ready: false })) })
    await act(async () => firstTipWriter.set({ ...opening, phase: 'ready' }))
    await flush()
    const at = async (ms: number) => {
      await act(async () => vi.advanceTimersByTime(ms))
      await flush()
      return dockText().includes('Opening your account')
    }
    expect({ at10: await at(10_000), at29: await at(19_000) }).toEqual({
      at10: true,
      at29: true,
    })
    await at(1_500)
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
  })

  it('while the ready tip waits for the balance, the bar keeps its words', async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    reading.value = { auth: 'signed-in', available: null, status: 'loading' }
    // Signed in, the controller not ready yet (no balance): it waits.
    render({ live: live(controller({ signedOut: null, ready: false })) })
    await act(async () => firstTipWriter.set({ ...opening, phase: 'ready' }))
    await flush()
    expect(dockText()).toContain('Sending')
    expect(dockText()).toContain('Opening your account')
  })

  it('the store ends it unsent: the bar says the account is ready and the tip was not sent, under the usual button', async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    await act(async () =>
      firstTipWriter.set({
        phase: 'refused',
        id: opening.id,
        articleId: opening.articleId,
        notSent: true,
      })
    )
    await flush()
    expect(dockText()).toContain('Your account is ready. The tip was not sent.')
    expect(
      host.querySelector('[data-when="signed-out"] .qt-read__signin')
    ).not.toBeNull()
    expect(locks.at(-1)).toBe(false)
  })

  it('ready, but this bar is signed in as another user: not sent from it, and said so', async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    // Another tab signed in: this page's session is someone else's.
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-other|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const signedIn = controller({ signedOut: null })
    render({ live: live(signedIn) })
    await act(async () =>
      firstTipWriter.set({ ...opening, phase: 'ready', account: 'user-new' })
    )
    await flush()
    expect(signedIn.tip).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(dockText()).toContain('Your account is ready. The tip was not sent.')
    paymentsStore.setSession(null)
  })
})

describe('a first-tip part whose code does not load', () => {
  it('falls back to plain words, never to the route error page', async () => {
    const { fallbackTo } = await import('@/components/read/firstTipKit')
    const Fallback = () => null
    const loaded = await Promise.reject(new Error('[test] chunk')).catch(
      fallbackTo(Fallback)
    )
    expect(loaded.default).toBe(Fallback)
  })

  it('the stand-in says where the tip stands, and a ready tip ends as not sent', async () => {
    render()
    // The press loads the first tip's bar code, which the stand-in reads.
    await pressSignedOut()
    const { FirstTipStandIn } = await import('@/components/read/firstTipKit')
    const draw = async (part?: 'opening' | 'note', onState?: () => void) => {
      await act(async () =>
        root.render(
          createElement(FirstTipStandIn, {
            part,
            articleId: ARTICLE_ID,
            onState,
          })
        )
      )
      await flush()
      return host.textContent
    }
    await act(async () => firstTipWriter.set(opening))
    const words = [await draw('opening')]
    const onState = vi.fn()
    await act(async () =>
      firstTipWriter.set({ ...opening, phase: 'ready', account: 'user-new' })
    )
    words.push(await draw(undefined, onState))
    words.push(await draw('note'))
    expect({
      words,
      store: firstTip.get(),
      told: onState.mock.calls.length > 0,
    }).toMatchObject({
      words: ['Opening your account', '', 'The tip was not sent.'],
      store: { phase: 'refused', notSent: true },
      told: true,
    })
  })
})

describe('the unsent note says only what is known', () => {
  it('at the opening limit: the tip was not sent, and nothing about the account', async () => {
    const View = (await import('@/components/read/FirstTipView')).default
    const said: string[] = []
    act(() =>
      root.render(
        createElement(View, {
          part: 'note',
          newcomer: {
            phase: 'refused',
            id: 'x',
            articleId: 'a1',
            notSent: true,
            unconfirmed: true,
          },
          article: {
            id: 'a1',
            writer: { name: 'Tomás Reyes', firstName: 'Tomás' },
          } as never,
          passage: null,
          phase: 'idle',
          onSaid: (w: string) => void said.push(w),
        })
      )
    )
    await flush()
    expect({ text: host.textContent, said }).toEqual({
      text: 'The tip was not sent. You were not charged.',
      said: ['The tip was not sent. You were not charged.'],
    })
  })
})
