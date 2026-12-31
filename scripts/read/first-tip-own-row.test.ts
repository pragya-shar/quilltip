// @vitest-environment happy-dom
// A first tip whose row the server already made: inside the gift's call it
// prepares the tip, and the page's read of its recent tips can bring that row
// before the gift's reply. The real bar, its live code and the hand-off, as
// the reader island wires them; the backend's answers are the test's.
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/dockReceipt.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('@/components/read/firstTipNote.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { 'data-dock': '' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))
vi.mock('@/hooks/profile/useProfile', () => {
  const profile = {
    status: 'ready',
    saved: { username: 'reader' },
    passkeyAccount: true,
  }
  return { useProfile: () => profile }
})
const backend = vi.hoisted(() => ({
  recent: undefined as
    | { userId: string; outcomes: unknown[]; more: boolean }
    | undefined,
  /** The bar's own controller, and each tip it was asked to send. */
  phase: { phase: 'idle' } as Record<string, unknown>,
  sends: [] as unknown[],
}))
vi.mock('convex/react', async () => {
  const { answeredBy } = await import('../write/query-answers')
  const useQuery = (ref: never, args: unknown) => {
    if (args === 'skip') return undefined
    const name = getFunctionName(ref)
    if (name === 'users:getCurrentUser') return ME
    return name === 'tabs:recentTipOutcomes' ? backend.recent : undefined
  }
  return {
    useMutation: () => vi.fn(),
    useAction: () => vi.fn(),
    useConvex: () => ({}),
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
    useQuery,
    useQuery_experimental: answeredBy(useQuery),
  }
})
vi.mock('@/hooks/read/payments', async (original) => {
  const { useMemo } = await import('react')
  const money = (cents: number) => ({
    cents,
    display: `$${cents / 100}.00`,
    short: `$${cents / 100}`,
  })
  return {
    ...(await original<object>()),
    useBalance: () => BALANCE,
    useTip: (target: unknown) =>
      useMemo(
        () => ({
          state: backend.phase,
          amount: money(100),
          amounts: [100, 200, 500].map(money),
          blocked: null,
          setAmount: () => {},
          reset: () => {},
          ready: true,
          warming: false,
          queued: false,
          missed: false,
          unavailable: null,
          signedOut: null,
          target,
          tip: async (options: unknown) => {
            backend.sends.push(options)
          },
        }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [target, backend.phase]
      ),
  }
})
vi.mock('@/hooks/payments/usePracticeAsk', () => ({
  usePracticeAsk: () => ({}),
}))
vi.mock('@/lib/pocket/usePracticeRefill', () => {
  const none = { view: null, press: () => {} }
  return { usePracticeRefill: () => none }
})
vi.mock('@/hooks/passages/usePassageActions', () => ({
  usePassageActions: () => ({
    keep: async () => null,
    remove: async () => false,
  }),
}))

import { TipBar } from '@/components/read/TipBar'
import { LiveTip, type LiveTipValue } from '@/components/read/LiveTip'
import { firstTipKit } from '@/components/read/firstTipKit'
import type { ChosenLine } from '@/components/read/LineEngine'
import { paymentsStore } from '@/lib/payments/store'
import { leftTips } from '@/lib/payments/leftTips'
import { tipNumber } from '@/lib/payments/tipNumber'
import { FIRST_TIP_NOT_SENT } from '@/components/read/FirstTipView'
import { firstTip, firstTipWriter, READY_WAIT_MS } from '@/shell/firstTip'
import { noKeep } from './lineActsFirst'

const ME = { _id: 'user-new' }
const BALANCE = {
  status: 'ready',
  limits: null,
  deviceReady: true,
  deviceKind: 'ready',
  device: 'ready',
}
const ARTICLE_ID = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345'
const ARTICLE = {
  id: ARTICLE_ID,
  slug: 'ledger',
  title: 'The Ledger',
  href: '/tomas/ledger',
  tippable: true,
  version: {},
  writer: { name: 'Tomás Reyes', firstName: 'Tomás', username: 'tomas' },
} as never
const PASSAGE = { text: 'A line.', startOffset: 10, endOffset: 17 }
const LINE = {
  ...PASSAGE,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine
const FIRST = {
  control: true,
  known: true,
  offer: {
    amount: { cents: 100, display: '$1.00' },
    short: { cents: 100, display: '$1' },
  },
}
const OPENING = {
  phase: 'opening' as const,
  id: 'first-tip-1',
  articleId: ARTICLE_ID,
  passage: PASSAGE,
  amount: { cents: 100, display: '$1.00', short: '$1' },
  detail: 'Opening your account',
}
/** The gift's reply: the same tip, ready, under the ask's own request. */
const READY = {
  ...OPENING,
  phase: 'ready' as const,
  // Pressed just now, whenever a case hands it over.
  get pressedAt() {
    return Date.now()
  },
  account: ME._id,
  priceUsd: 0.12,
  first: {
    requestId: 'this-press',
    articleId: ARTICLE_ID,
    amountCents: 100,
    highlight: LINE,
    madeAt: { steady: 0, wall: 0 },
  } as never,
}
/** What the bar's send gets: the price and the time of the press, and the
 * gift ask's request. This one has no time on the page's clock; the sheet's
 * press never names a number of the reader's tips, and always waited. */
const SENT = {
  pressPriceUsd: 0.12,
  first: READY.first,
  at: expect.any(Number),
  steady: null,
  seenRevision: null,
  waited: true,
}
/** A tip for the same line and amount, with no outcome yet. */
const open = (requestId: string, blocksForMs = 360_000) => ({
  requestId,
  articleId: ARTICLE_ID,
  amountCents: 100,
  state: 'pending',
  blocksForMs,
  passage: PASSAGE,
})

let root: Root
let host: HTMLElement
/** Each tip the bar reported as sent. */
const reported = vi.fn()

function Island() {
  const [live, setLive] = useState<LiveTipValue | null>(null)
  return createElement(
    'div',
    null,
    createElement(LiveTip, {
      article: ARTICLE,
      passage: LINE,
      onLive: setLive,
    }),
    createElement(TipBar, {
      article: ARTICLE,
      firstPaint: FIRST,
      live,
      passage: LINE,
      keep: noKeep,
      onLockChange: () => {},
      onHoldLine: () => {},
      onSent: reported,
      newcomerKit: firstTipKit,
    } as never)
  )
}
const draw = () =>
  act(async () => {
    root.render(createElement(Island))
    for (let i = 0; i < 4; i++) {
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(0)
    }
  })
/** The live read answers with these tips. */
const read = (...outcomes: unknown[]) => {
  backend.recent = { userId: ME._id, outcomes, more: false }
  return draw()
}
const write = async (state: Parameters<typeof firstTipWriter.set>[0]) => {
  await act(async () => firstTipWriter.set(state))
  await draw()
}
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const text = () => host.textContent ?? ''
const button = () =>
  host.querySelector<HTMLElement>(
    '[data-when="held"] .qt-tip button, [data-when="held"] button'
  )

beforeEach(async () => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  backend.recent = undefined
  backend.phase = { phase: 'idle' }
  backend.sends = []
  reported.mockClear()
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(`${ME._id}|s1`)
  const parts = await import('@/components/read/firstTipParts')
  parts.pressedOn(LINE)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await write(OPENING)
  await read()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  firstTipWriter.set({ phase: 'idle' })
  leftTips.clear()
  paymentsStore.set({ pending: {} })
  paymentsStore.setSession(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a first tip whose row the server made with the gift', () => {
  it("the row before the gift's reply: sent once, under the press's own request", async () => {
    await read(open('this-press'))
    expect(backend.sends).toEqual([])
    await write(READY)
    expect(backend.sends).toEqual([SENT])
    await wait(READY_WAIT_MS)
    expect(backend.sends).toHaveLength(1)
    expect(text()).not.toContain(FIRST_TIP_NOT_SENT)
  })

  it('between the hand-over and "Sending": the button never reads as an earlier tip', async () => {
    // A request of its own: this page counts as its user from here on.
    const requestId = 'the-handed-press'
    await read(open(requestId))
    const drawn: string[] = []
    const watch = new MutationObserver(() => drawn.push(text()))
    watch.observe(host, {
      childList: true,
      characterData: true,
      attributes: true,
      subtree: true,
    })
    await write({
      ...READY,
      first: { ...(READY.first as object), requestId } as never,
    })
    expect(backend.sends).toHaveLength(1)
    expect(firstTip.get().phase).toBe('handed')
    // The controller has the request and says so one task later.
    expect(backend.phase).toEqual({ phase: 'idle' })
    await draw()
    drawn.push(text())
    backend.phase = {
      phase: 'sending',
      requestId,
      amount: { cents: 100, display: '$1.00', short: '$1' },
    }
    await draw()
    drawn.push(text())
    watch.disconnect()
    expect(drawn.filter((words) => /earlier tip|Checking/.test(words))).toEqual(
      []
    )
    expect(text()).toContain('Sending $1')
  })

  it('its own row is never counted as an earlier tip, whatever the bar draws; another open tip is', async () => {
    // What the bar holds, also where its styles leave it out.
    const counted = () =>
      host.querySelector('.qt-read__note-line[data-row="earlier"]')
        ?.textContent ?? null
    const requestId = 'the-counted-press'
    const list = (...ids: string[]) =>
      act(async () =>
        paymentsStore.set({ pending: { [ARTICLE_ID]: ids.map((id) => [id]) } })
      )
    const amount = { cents: 100, display: '$1.00', short: '$1' }
    /** The count, once a listed tip has stood long enough to be said. */
    const stood = async () => {
      await wait(1_000)
      return [firstTip.get().phase, backend.phase.phase, counted()]
    }
    // Listed while the gift is asked for, before its reply.
    await write({ ...OPENING, requestId })
    await list(requestId)
    expect(await stood()).toEqual(['opening', 'idle', null])
    await list(requestId, 'an-older-tip')
    expect(await stood()).toEqual(['opening', 'idle', 'Checking 1 earlier tip'])
    // Taken by the bar, whose controller says so late.
    await list(requestId)
    await write({
      ...READY,
      first: { ...(READY.first as object), requestId } as never,
    })
    expect(backend.sends).toHaveLength(1)
    expect(await stood()).toEqual(['handed', 'idle', null])
    backend.phase = { phase: 'sending', requestId, amount }
    await draw()
    expect(await stood()).toEqual(['handed', 'sending', null])
    await list(requestId, 'an-older-tip')
    expect(await stood()).toEqual([
      'handed',
      'sending',
      'Checking 1 earlier tip',
    ])
  })

  it('ready and not yet taken: its own row is not counted either', async () => {
    // Another open tip for this line keeps the bar from taking it.
    await read(open('an-older-tip'))
    await write(READY)
    await act(async () =>
      paymentsStore.set({ pending: { [ARTICLE_ID]: [['this-press']] } })
    )
    await wait(1_000)
    expect(firstTip.get().phase).toBe('ready')
    expect(host.querySelector('[data-row="earlier"]')).toBeNull()
  })

  it("the gift's reply before the row: the same", async () => {
    await write(READY)
    await read(open('this-press'))
    await wait(READY_WAIT_MS)
    expect(backend.sends).toEqual([SENT])
    expect(text()).not.toContain(FIRST_TIP_NOT_SENT)
  })

  it('another open tip for this line, beside its own row: it still holds the button, and nothing is sent', async () => {
    await read(open('this-press'), open('an-older-tip'))
    await write(READY)
    await wait(READY_WAIT_MS)
    expect(backend.sends).toEqual([])
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(text()).toContain(FIRST_TIP_NOT_SENT)
  })

  it('a row of this tip whose request the reply does not name: it holds the button', async () => {
    await read(open('this-press'))
    await write({ ...READY, first: undefined })
    await wait(READY_WAIT_MS)
    expect(backend.sends).toEqual([])
    expect(text()).toContain(FIRST_TIP_NOT_SENT)
  })

  it('the page stopped waiting for it, here or in another tab: the button is free, and takes the press', async () => {
    await write({ phase: 'idle' })
    await read(open('this-press', 90_000))
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
    const session = `${ME._id}|s1`
    const request = {
      requestId: 'this-press',
      articleId: ARTICLE_ID as never,
      amountCents: 100,
      highlight: LINE,
      madeAt: { steady: 0, wall: Date.now() },
    }
    // Nothing else is drawn again: the list alone tells the bar.
    await act(async () => leftTips.leave(session, request))
    expect(text()).not.toContain('Checking your earlier tip for this.')
    expect(button()?.getAttribute('aria-disabled')).not.toBe('true')
    // Another tab took it: from here on this page only sees its row.
    const list = localStorage.getItem('qt:first-tip:left')!
    localStorage.removeItem('qt:first-tip:left')
    await act(async () =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'qt:first-tip:left' })
      )
    )
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
    localStorage.setItem('qt:first-tip:left', list)
    await act(async () =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'qt:first-tip:left' })
      )
    )
    expect(button()?.getAttribute('aria-disabled')).not.toBe('true')
    // Any other open tip for this line still holds it.
    await read(open('this-press', 90_000), open('an-older-tip', 90_000))
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
  })

  it('in another tab, and after a reload: the row holds the button until its time is over, then a press may go', async () => {
    // Neither page has the press: only the row says that a tip is open.
    await write({ phase: 'idle' })
    await read(open('this-press', 90_000))
    expect(text()).toContain('Checking your earlier tip for this.')
    expect(button()?.getAttribute('aria-disabled')).toBe('true')
    await wait(90_000)
    await draw()
    expect(text()).not.toContain('Checking your earlier tip for this.')
    expect(button()?.getAttribute('aria-disabled')).not.toBe('true')
    expect(backend.sends).toEqual([])
  })
})

/** The bar has no first tip: a press on its button is an ordinary one. */
describe('the bar beside its own tips', () => {
  const PAIR = `${ME._id}|s1`
  const AMOUNT = { cents: 100, display: '$1.00', short: '$1' }
  const listed = (...tips: string[][]) =>
    act(async () => paymentsStore.set({ pending: { [ARTICLE_ID]: tips } }))
  const is = (phase: string, requestId?: string) => {
    backend.phase = { phase, ...(requestId && { requestId, amount: AMOUNT }) }
    return draw()
  }
  const held = () => button()?.getAttribute('aria-disabled') === 'true'
  const counted = () =>
    host.querySelector('.qt-read__note-line[data-row="earlier"]')
      ?.textContent ?? null
  const down = () =>
    act(
      async () =>
        void button()!.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
        )
    )
  const up = () =>
    act(async () => {
      const init = { bubbles: true, cancelable: true }
      button()!.dispatchEvent(
        new PointerEvent('pointerup', { ...init, isPrimary: true })
      )
      button()!.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 }))
    })
  beforeEach(async () => {
    await write({ phase: 'idle' })
    // The button came by itself: it takes a press a second later.
    await wait(1_500)
    await draw()
  })
  afterEach(() => tipNumber.keepOnly(null))

  it.each([
    ['1 ms before the finger', 1, 'the-number'],
    ['in the same millisecond', 0, null],
  ] as const)(
    'a press goes with the number that this page knew: learned %s',
    async (_, ms, seenRevision) => {
      tipNumber.took(PAIR, 'the-number')
      await wait(ms)
      const began = { at: Date.now(), steady: performance.now() }
      await down()
      await wait(60)
      tipNumber.took(PAIR, 'a-later-number')
      await wait(60)
      await up()
      expect(backend.sends).toEqual([{ ...began, seenRevision, waited: false }])
    }
  )

  it('a number of another reader is none', async () => {
    tipNumber.took('user-else|s1', 'the-number')
    await wait(10)
    await down()
    await up()
    expect(backend.sends).toMatchObject([{ seenRevision: null }])
  })

  it('a tip of this page that went on under a new id is this page’s own under both, never an earlier one', async () => {
    await is('sending', 'the-first-id')
    await listed(['the-first-id'])
    await listed(['the-first-id', 'the-second-id'])
    await wait(1_000)
    expect(counted()).toBeNull()
    // The reader moves on, and the server names the tip by its new id.
    await is('idle')
    await read(open('the-second-id'))
    expect(held()).toBe(true)
    expect(text()).toContain('Checking your tip for this.')
    expect(text()).not.toContain('Checking your earlier tip for this.')
  })

  it('a tip on its way holds the button, also where an older press left the same id for the next one', async () => {
    const requestId = 'the-left-id'
    const request = {
      ...{ requestId, articleId: ARTICLE_ID as never, amountCents: 100 },
      ...{ highlight: LINE, madeAt: { steady: 0, wall: Date.now() } },
    }
    await act(async () => leftTips.leave(PAIR, request))
    await read(open(requestId))
    expect(held()).toBe(false)
    // Another tab's press goes on with it.
    await listed([requestId])
    expect(held()).toBe(true)
    await listed()
    expect(held()).toBe(false)
  })

  it.each([
    [999, 0],
    [1_000, 1],
  ])(
    'told that its tip went out in another tab: reported for the line that stands here, and a press %i ms after Sent ends is %i tips',
    async (ms, tips) => {
      await is('sent', 'sent-elsewhere')
      expect(text()).toContain('Sent')
      await wait(3_000)
      expect(reported.mock.calls).toEqual([
        [
          expect.objectContaining({
            ...{ requestId: 'sent-elsewhere', passage: LINE },
          }),
        ],
      ])
      await is('idle')
      await wait(ms)
      await down()
      await up()
      expect(backend.sends).toHaveLength(tips)
    }
  )
})
