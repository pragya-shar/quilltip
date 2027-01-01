// @vitest-environment happy-dom
// The real tip bar with the first-tip path switched on: a signed-out press
// that a newcomer's first tip takes, the line kept while the account opens,
// the store's unsent end said in the bar, and the tip sent only from the
// account's own user.
import { act, createElement, type SetStateAction } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
/** Each commit React makes, seen before the next one: what a browser may
 * paint, also between two that follow each other in one `act`. */
const commits = vi.hoisted(() => {
  const watch = { on: null as (() => void) | null }
  Object.assign(globalThis, {
    __REACT_DEVTOOLS_GLOBAL_HOOK__: {
      isDisabled: false,
      supportsFiber: true,
      inject: () => 1,
      onCommitFiberRoot: () => watch.on?.(),
      onPostCommitFiberRoot() {},
      onCommitFiberUnmount() {},
    },
  })
  return watch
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
// The bar's other lazy parts draw nothing here. The first tip's parts load
// with the press, by import(): the real ones.
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/dockReceipt.css', () => ({}))
vi.mock('@/components/payments/supporter.css', () => ({}))
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useConvex: () => null,
}))
vi.mock('@/components/read/firstTipNote.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({
      children,
      className,
      'data-open': open,
      'data-rests': rests,
    }: {
      children: unknown
      className?: string
      'data-open'?: string
      'data-rests'?: string
    }) =>
      createElement(
        'div',
        { 'data-dock': '', 'data-open': open, 'data-rests': rests, className },
        children as never
      ),
  }
})
const opened = vi.hoisted(() => ({
  calls: 0,
  intent: null as unknown,
  options: null as unknown,
  /** False: the sheet does not open. */
  takes: true,
}))
/** What the bar asked sign-in to open with. */
const signInOpened = vi.hoisted(() => ({ intents: [] as unknown[] }))
vi.mock('@/shell/signIn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/shell/signIn')>()),
  openSignIn: (intent: unknown) => {
    signInOpened.intents.push(intent)
    return false
  },
}))
/** The line's press, made ready (null: not ready). */
const arm = vi.hoisted(() => ({ ready: null as unknown, asked: 0 }))
/** The first tip's code loaded ahead, and its offer asked for. */
const warmed = vi.hoisted(() => ({ code: 0, offer: 0 }))
vi.mock('@/shell/firstTipBar', () => ({
  preloadFirstTip: () => void (warmed.code += 1),
  warmFirstTip: () => void (warmed.offer += 1),
  armFirstTip: async () => {
    arm.asked += 1
    return arm.ready
  },
  openFirstTip: (intent: unknown, options: unknown) => {
    opened.calls += 1
    opened.intent = intent
    opened.options = options
    return opened.takes
  },
}))
/** When the page came in front of the reader. They have been on it for a
 * while, but in the cases of a press that comes with it. */
const page = vi.hoisted(() => ({ cameAt: -Infinity }))
vi.mock('@/components/read/pageShown', async (importOriginal) => {
  const real =
    await importOriginal<typeof import('@/components/read/pageShown')>()
  return {
    ...real,
    cameWithPage: (madeAt: number) => madeAt - page.cameAt < real.WITH_PAGE_MS,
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

import {
  REST_AFTER_PX,
  SENT_IN_PLACE_MS,
  TipBar,
} from '@/components/read/TipBar'
import { ColdFine } from '@/components/read/ColdFine'
import { loadReceipt } from '@/components/read/receiptLoader'
import { firstTipKit } from '@/components/read/firstTipKit'
import type { PressEnd } from '@/components/newcomer/flow'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { endedUnderPress, mayBecomeTip } from '@/lib/payments/pressAfterResult'
import { shellController } from '@/lib/payments/runtime'
import { paymentsStore } from '@/lib/payments/store'
import { STARTED_KEY, firstTip, firstTipWriter } from '@/shell/firstTip'
import { dismissToast, toastStore } from '@/system/toast'
import { heldWays } from '@/components/read/heldWays'
import { lineActsFirst, noKeep } from './lineActsFirst'

// A chosen line's Keep and Share load after the page: here before any
// test draws a line.
lineActsFirst()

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
    signedOut: { amount: money(100), amounts: [money(100)] } as never,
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
  ways: heldWays,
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
  opened.takes = true
  signInOpened.intents = []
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
    keep: noKeep,
    onLockChange: (locked) => void locks.push(locked),
    onHoldLine: (line) => void heldLines.push(line),
    onSent: () => {},
    // As the article page passes it (components/read/ArticleIsland.tsx).
    newcomerKit: firstTipKit,
    fine: createElement(ColdFine),
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  act(() => root.unmount())
  host.remove()
  firstTipWriter.set({ phase: 'idle' })
  // The gesture of a press ends with its case. The next case's clock starts
  // at nought again, which a page's never does.
  vi.advanceTimersByTime(1_000)
  const after = new MouseEvent('click')
  Object.defineProperty(after, 'timeStamp', { value: performance.now() })
  window.dispatchEvent(after)
  vi.useRealTimers()
})

describe('the tip bar with the first tip on', () => {
  it('an account a reload left without its grant: the press opens the first tip signed in (the grant, then the tip), never "Add money"', async () => {
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    act(() => {
      document.documentElement.setAttribute('data-gift-unasked', '')
      window.dispatchEvent(new Event('qt:gift-on-way'))
    })
    try {
      render({
        live: live(controller({ signedOut: null, unavailable: 'no-balance' })),
      })
      await flush()
      const button = host.querySelector<HTMLElement>(
        '[data-when="held"] button'
      )
      const label = button?.textContent?.trim()
      act(() => button?.click())
      await flush()
      expect({
        label,
        addMoney: dockText().includes('Add money'),
        opened: opened.calls,
        signedIn: (opened.options as { signedIn?: boolean } | null)?.signedIn,
      }).toEqual({
        label: 'Tip $1',
        addMoney: false,
        opened: 1,
        signedIn: true,
      })
    } finally {
      act(() => {
        document.documentElement.removeAttribute('data-gift-unasked')
        window.dispatchEvent(new Event('qt:gift-on-way'))
      })
    }
  })

  it.each([
    [
      'the practice money is on its way',
      { started: false, grantWaiting: true },
      'Your practice money is on its way.',
    ],
    [
      'the practice money came',
      { started: true, grantWaiting: false },
      'Your practice money is spent. Adding your own money comes later.',
    ],
    [
      'no practice money yet',
      { started: false, grantWaiting: false },
      'Tip $1',
    ],
  ])(
    'a first tip offered again gives way to what the server says: %s',
    async (_, practice, words) => {
      reading.value = { auth: 'signed-in', available: null, status: 'ready' }
      act(() => {
        document.documentElement.setAttribute('data-gift-unasked', '')
        window.dispatchEvent(new Event('qt:gift-on-way'))
      })
      try {
        render({
          live: {
            ...live(controller({ signedOut: null, unavailable: 'no-balance' })),
            balance: { status: 'ready', limits: null, practice } as never,
            addMoney: {
              line: 'Your practice money is spent. Adding your own money comes later.',
            },
          },
        })
        await flush()
        expect(
          (host.querySelector('[data-when="held"]')?.textContent ?? '').trim()
        ).toBe(words)
      } finally {
        act(() => {
          document.documentElement.removeAttribute('data-gift-unasked')
          window.dispatchEvent(new Event('qt:gift-on-way'))
        })
      }
    }
  )

  it.each(['its practice money is on its way', 'its first tip was opening'])(
    'the first tip offered again by itself, where the bar said that %s: a tap within a second starts nothing, one after it starts one',
    async (stood) => {
      reading.value = { auth: 'signed-in', available: null, status: 'ready' }
      const says = async (grantWaiting: boolean) => {
        render({
          live: {
            ...live(controller({ signedOut: null, unavailable: 'no-balance' })),
            balance: {
              status: 'none',
              limits: null,
              practice: { started: false, grantWaiting },
            } as never,
          },
        })
        await flush()
      }
      const slot = () => host.querySelector('[data-when="held"]')!
      const wasOpening = stood === 'its first tip was opening'
      const offered = () => {
        document.documentElement.setAttribute('data-gift-unasked', '')
        window.dispatchEvent(new Event('qt:gift-on-way'))
      }
      act(wasOpening ? () => firstTipWriter.set(opening) : offered)
      try {
        await says(!wasOpening)
        expect(slot().textContent).not.toContain('Tip $1')
        act(() => vi.advanceTimersByTime(5000))
        // The page stopped waiting, and offers the tip again.
        if (wasOpening)
          act(() => {
            firstTipWriter.set({ phase: 'idle' })
            offered()
          })
        await says(false)
        expect(slot().textContent?.trim()).toBe('Tip $1')
        const tap = async () => {
          act(() => slot().querySelector<HTMLElement>('button')!.click())
          await flush()
        }
        let at = 0
        for (const ms of [0, 120, 300, 600, 999]) {
          act(() => vi.advanceTimersByTime(ms - at))
          at = ms
          await tap()
          expect({ ms, opened: opened.calls }).toEqual({ ms, opened: 0 })
        }
        act(() => vi.advanceTimersByTime(1))
        await tap()
        expect(opened.calls).toBe(1)
      } finally {
        act(() => {
          document.documentElement.removeAttribute('data-gift-unasked')
          window.dispatchEvent(new Event('qt:gift-on-way'))
        })
      }
    }
  )

  // The reader gave the first tip in another tab while this one was asleep.
  // Its first answer after that is an account with money on it: the usual
  // button comes in one draw where the first tip offered again stood, with
  // nothing in between. That button opened a sheet. This one sends.
  describe('the usual button comes by itself where the first tip offered again stood', () => {
    type Stands =
      | 'the first tip offered again'
      | 'money on its way'
      | 'Add money'
      | 'the usual button'
      | 'the usual button, not ready yet'
    const slot = () => host.querySelector('[data-when="held"]')!
    const button = () => slot().querySelector<HTMLElement>('button')!
    const offered = (on: boolean) =>
      act(() => {
        document.documentElement.toggleAttribute('data-gift-unasked', on)
        window.dispatchEvent(new Event('qt:gift-on-way'))
      })
    let sends: ReturnType<typeof vi.fn<TipController['tip']>>
    beforeEach(() => {
      reading.value = { auth: 'signed-in', available: null, status: 'ready' }
      sends = vi.fn(async () => {})
      offered(true)
    })
    afterEach(() => offered(false))
    /** What the server says of the reader's money, and so what stands. */
    const stands = async (what: Stands) => {
      const short =
        what === 'the first tip offered again' ||
        what === 'money on its way' ||
        what === 'Add money'
      render({
        live: {
          ...live(
            controller({
              signedOut: null,
              tip: sends,
              // For the line the bar holds: a press is its tip at once.
              target: {
                kind: 'passage',
                articleId: ARTICLE_ID,
                passage: LINE,
              } as never,
              ...(short
                ? { unavailable: 'no-balance' }
                : { ready: what === 'the usual button' }),
            })
          ),
          balance: (short
            ? {
                status: 'none',
                limits: null,
                practice: {
                  started: false,
                  grantWaiting: what === 'money on its way',
                },
              }
            : { status: 'ready', limits: null }) as never,
        },
      })
      await flush()
    }
    const passes = (ms: number) => act(() => vi.advanceTimersByTime(ms))
    const goesDown = (how: 'finger' | 'key') =>
      act(() => {
        button().dispatchEvent(
          how === 'finger'
            ? new PointerEvent('pointerdown', {
                bubbles: true,
                isPrimary: true,
              })
            : new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
        )
      })
    const comesUp = async (how: 'finger' | 'key') => {
      act(() => {
        const on = button()
        on.dispatchEvent(
          how === 'finger'
            ? new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
            : new KeyboardEvent('keyup', { bubbles: true, key: ' ' })
        )
        on.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            detail: how === 'finger' ? 1 : 0,
          })
        )
      })
      await flush()
    }
    const presses = async (how: 'finger' | 'key') => {
      goesDown(how)
      await comesUp(how)
    }
    /** To the end of every wait of a press: the button is ready half a
     * second on, inside the time a kept press waits, so one that was kept
     * goes. */
    const toTheEnd = async () => {
      await passes(500)
      await stands('the usual button')
      await passes(3_500)
      await flush()
      return sends.mock.calls.length
    }

    for (const comes of [
      'the usual button, not ready yet',
      'the usual button',
    ] as const)
      for (const how of ['finger', 'key'] as const) {
        it(`${comes}: a press by ${how} within a second of it is no tip, and none is kept`, async () => {
          await stands('the first tip offered again')
          expect(slot().textContent?.trim()).toBe('Tip $1')
          await passes(5_000)
          await stands(comes)
          expect(button().textContent).toContain('Tip')
          let at = 0
          for (const ms of [0, 120, 300, 600, 999]) {
            await passes(ms - at)
            at = ms
            await presses(how)
            expect({ ms, tips: sends.mock.calls.length }).toEqual({
              ms,
              tips: 0,
            })
          }
          expect(await toTheEnd()).toBe(0)
          expect(opened.calls).toBe(0)
        })

        it(`${comes}: the first press by ${how} a full second after it is one tip`, async () => {
          await stands('the first tip offered again')
          await passes(5_000)
          await stands(comes)
          await passes(1_000)
          await presses(how)
          expect(await toTheEnd()).toBe(1)
          expect(opened.calls).toBe(0)
        })
      }

    for (const comes of [
      'the usual button, not ready yet',
      'the usual button',
    ] as const) {
      it(`${comes}: a finger goes down on the first tip offered again and its click comes 1,200 ms after the change: no tip, and the next press is one`, async () => {
        await stands('the first tip offered again')
        await passes(5_000)
        goesDown('finger')
        await passes(80)
        await stands(comes)
        await passes(1_200)
        await comesUp('finger')
        expect(await toTheEnd()).toBe(0)
        expect(opened.calls).toBe(0)
        await presses('finger')
        await passes(3_500)
        await flush()
        expect(sends).toHaveBeenCalledTimes(1)
      })

      // No browser makes a click from a key that went down on a button
      // which is gone (the browser cases). A click with no pointer that
      // comes all the same has no beginning on this button: it is judged
      // as made then, past the second.
      it(`${comes}: a control, Space goes down on the first tip offered again and a click with no pointer comes 1,200 ms after the change: a press of its own, one tip`, async () => {
        await stands('the first tip offered again')
        await passes(5_000)
        goesDown('key')
        await passes(80)
        await stands(comes)
        await passes(1_200)
        await comesUp('key')
        expect(await toTheEnd()).toBe(1)
        expect(opened.calls).toBe(0)
      })
    }

    it('with "Your practice money is on its way." in between: one hold, from the usual button', async () => {
      await stands('the first tip offered again')
      await passes(5_000)
      await stands('money on its way')
      expect(slot().textContent?.trim()).toBe(
        'Your practice money is on its way.'
      )
      await passes(2_000)
      await stands('the usual button')
      await passes(999)
      await presses('finger')
      expect(sends).not.toHaveBeenCalled()
      // Past the double-press guard that a held tap starts.
      await passes(401)
      await presses('finger')
      await flush()
      expect(sends).toHaveBeenCalledTimes(1)
    })

    it('after "Add money": the reader waits a full second, presses once, and that is one tip', async () => {
      offered(false)
      await stands('Add money')
      expect(slot().textContent?.trim()).toBe('Add money to tip $1')
      await passes(5_000)
      await stands('the usual button')
      await passes(1_000)
      await presses('finger')
      await flush()
      expect(sends).toHaveBeenCalledTimes(1)
      expect(await toTheEnd()).toBe(1)
    })
  })

  it('practice money on its way after a reload: no "Add money" until the wait ends', async () => {
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const { GIFT_ON_WAY_ATTR, GIFT_ON_WAY_EVENT } =
      await import('@/shell/firstTip')
    const wait = (on: boolean) =>
      act(() => {
        if (on) document.documentElement.setAttribute(GIFT_ON_WAY_ATTR, '')
        else document.documentElement.removeAttribute(GIFT_ON_WAY_ATTR)
        window.dispatchEvent(new Event(GIFT_ON_WAY_EVENT))
      })
    wait(true)
    render({
      live: live(controller({ signedOut: null, unavailable: 'no-balance' })),
    })
    await flush()
    const held = (
      host.querySelector('[data-when="held"]')?.textContent ?? ''
    ).trim()
    wait(false)
    await flush()
    const after = (
      host.querySelector('[data-when="held"]')?.textContent ?? ''
    ).trim()
    expect({ held, after }).toEqual({
      held: 'Your practice money is on its way.',
      after: 'Add money to tip $1',
    })
  })

  it.each([
    ['soon', 'Your practice money is on its way.'],
    ['trying', 'What the server says of it.'],
    ['ended', 'What the server says of it.'],
    ['waits', 'What the server says of it.'],
    [undefined, 'Your practice money is on its way.'],
  ] as const)(
    'practice money on its way after a reload, and the server says of its account: %s',
    async (word, words) => {
      reading.value = { auth: 'signed-in', available: null, status: 'ready' }
      const { GIFT_ON_WAY_ATTR, GIFT_ON_WAY_EVENT } =
        await import('@/shell/firstTip')
      const mark = document.documentElement
      act(() => {
        mark.setAttribute(GIFT_ON_WAY_ATTR, '')
        window.dispatchEvent(new Event(GIFT_ON_WAY_EVENT))
      })
      try {
        render({
          live: {
            ...live(controller({ signedOut: null, unavailable: 'no-balance' })),
            balance: {
              status: 'none',
              limits: null,
              practice: { started: true, grantWaiting: false, opening: word },
            } as never,
            addMoney: { line: 'What the server says of it.' },
          },
        })
        await flush()
        expect(
          (host.querySelector('[data-when="held"]')?.textContent ?? '').trim()
        ).toBe(words)
      } finally {
        act(() => {
          mark.removeAttribute(GIFT_ON_WAY_ATTR)
          window.dispatchEvent(new Event(GIFT_ON_WAY_EVENT))
        })
      }
    }
  )

  it('a signed-out press opens the first tip; the line stays locked while the account opens', async () => {
    render()
    await pressSignedOut()
    expect(opened.calls).toBe(1)
    await act(async () => firstTipWriter.set(opening))
    await flush()
    expect(locks.at(-1)).toBe(true)
    expect(dockText()).toContain('Opening your account')
  })

  // A reader opens an article by a press, and its second one can land on the
  // tip button of the page that comes (components/read/pageShown.ts).
  describe('a press that comes with the page', () => {
    const passkey = { press: vi.fn(), disarm: vi.fn() }
    let end: (how?: PressEnd) => void = () => {}
    const link = () =>
      host.querySelector<HTMLElement>(
        '[data-when="signed-out"] .qt-read__signin'
      )!
    /** The sheet's own button, where the bar's was. */
    let sheet: HTMLButtonElement
    const inSheet = vi.fn()
    /** A pointer's click on `target`, made `ms` after the page came. */
    const tap = async (target: HTMLElement, ms: number) => {
      const made = page.cameAt + ms
      await act(async () => {
        const wait = made + 1 - performance.now()
        if (wait > 0) await vi.advanceTimersByTimeAsync(wait)
      })
      const click = new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        detail: 1,
      })
      Object.defineProperty(click, 'timeStamp', { value: made })
      act(() => void target.dispatchEvent(click))
    }
    const calls = () => ({
      sheet: opened.calls,
      passkey: passkey.press.mock.calls.length,
      inSheet: inSheet.mock.calls.length,
    })
    /** The bar, its press ready, on a page that came just now. */
    const arrive = async (over: Partial<Props> = {}) => {
      render({ ...over, passage: null })
      await flush()
      render({ passage: 'passage' in over ? over.passage : LINE })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)))
      await flush()
      page.cameAt = performance.now()
    }
    beforeEach(() => {
      passkey.press.mockReset().mockImplementation((_, { done }) => {
        end = (how = 'cancelled') => done(how)
        return true
      })
      inSheet.mockClear()
      arm.ready = passkey
      sheet = document.createElement('button')
      sheet.onclick = inSheet
      document.body.append(sheet)
    })
    afterEach(async () => {
      // A passkey always ends.
      act(() => end())
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
      sheet.remove()
      arm.ready = null
      page.cameAt = -Infinity
    })

    it.each<[string, ChosenLine | null, object]>([
      [
        'a chosen sentence',
        LINE,
        { text: 'A line.', startOffset: 10, endOffset: 17 },
      ],
      ['the whole article', null, {}],
    ])(
      '%s: opens the sheet for it at once, with no passkey; the next press asks for the passkey',
      async (_, passage, named) => {
        await arrive({ passage })
        await tap(link(), 200)
        await flush()
        expect(calls()).toEqual({ sheet: 1, passkey: 0, inSheet: 0 })
        expect(opened.intent).toMatchObject({
          kind: 'tip',
          amount: { cents: 100, short: '$1' },
          writer: 'Tomás Reyes',
          ...(passage ? { passage: named } : {}),
        })
        expect(!!(opened.intent as { passage?: unknown }).passage).toBe(
          !!passage
        )
        // Nothing of it is left for later.
        await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)))
        await flush()
        expect(calls()).toEqual({ sheet: 1, passkey: 0, inSheet: 0 })
        // The sheet put away, a press on the bar is what it was. With no
        // line chosen, it asks for its challenge first.
        await tap(link(), 30_000)
        await flush()
        expect(calls()).toEqual({ sheet: 1, passkey: 1, inSheet: 0 })
      }
    )

    it.each([120, 300])(
      'its second tap %s ms later, on the sheet or still on the bar, does nothing; a press after it works',
      async (later) => {
        await arrive()
        await tap(link(), 200)
        await flush()
        await tap(sheet, 200 + later)
        await tap(link(), 200 + later)
        await flush()
        expect(calls()).toEqual({ sheet: 1, passkey: 0, inSheet: 0 })
        await tap(sheet, 700)
        expect(calls()).toEqual({ sheet: 1, passkey: 0, inSheet: 1 })
      }
    )

    it('a key on the sheet at once is not a second tap', async () => {
      await arrive()
      await tap(link(), 200)
      await flush()
      act(() => sheet.click())
      expect(calls()).toEqual({ sheet: 1, passkey: 0, inSheet: 1 })
    })

    it('its second tap comes when the page is no longer new, with the sheet still loading: no passkey', async () => {
      await arrive()
      await tap(link(), 1_400)
      // Before the first tap's code has answered.
      await tap(link(), 1_600)
      await flush()
      expect(passkey.press).not.toHaveBeenCalled()
      expect(opened.calls).toBeGreaterThan(0)
    })

    it('a press after the limit asks for the passkey, as before', async () => {
      await arrive()
      await tap(link(), 1_500)
      expect(calls()).toEqual({ sheet: 0, passkey: 1, inSheet: 0 })
    })
  })

  describe('a chosen line whose press is ready', () => {
    const ready = { press: vi.fn(), disarm: vi.fn() }
    let end: (how?: PressEnd) => void = () => {}
    const link = () =>
      host.querySelector<HTMLElement>(
        '[data-when="signed-out"] .qt-read__signin'
      )!
    beforeEach(() => {
      ready.disarm.mockClear()
      ready.press.mockReset().mockImplementation((_, { done }) => {
        end = (how = 'cancelled') => done(how)
        return true
      })
      arm.ready = ready
    })
    afterEach(() => {
      // A passkey always ends, whichever way.
      act(() => end())
      arm.ready = null
    })
    /** The page first, then the line, as a reader comes to it. */
    const choose = async (over: Partial<Props> = {}) => {
      render({ ...over, passage: null })
      await flush()
      render({ passage: LINE })
      await flush()
    }
    const wait = async () => {
      await act(async () => void (await vi.advanceTimersByTimeAsync(400)))
      await flush()
    }

    it('goes to the passkey inside the tap, with no sheet; the bar is busy and keeps its line', async () => {
      await choose()
      await wait()
      act(() => link().click())
      // Before anything awaited.
      expect(ready.press).toHaveBeenCalledTimes(1)
      expect(ready.press.mock.calls[0]![0]).toMatchObject({
        kind: 'tip',
        amount: { cents: 100, short: '$1' },
        passage: { text: 'A line.' },
      })
      expect(link().getAttribute('aria-busy')).toBe('true')
      expect(locks.at(-1)).toBe(true)
      expect(heldLines.at(-1)).toBe(LINE)
      await flush()
      expect(opened.calls).toBe(0)
      act(() => end())
      expect(link().hasAttribute('aria-busy')).toBe(false)
      expect(locks.at(-1)).toBe(false)
    })

    it('has one amount, on its one button', async () => {
      const amounts = [100, 200, 300, 500].map(money)
      await choose({
        live: live(
          controller({ signedOut: { amount: money(100), amounts } as never })
        ),
      })
      await wait()
      expect(host.querySelectorAll('input')).toHaveLength(0)
      expect(link().textContent).toBe('Tip this line $1')
      act(() => link().click())
      expect(ready.press.mock.calls[0]![0].amount.cents).toBe(100)
    })

    it('a passkey closed: the bar says so for that line, with the same button and no sheet', async () => {
      await choose()
      await wait()
      const who = () => host.querySelector('.qt-read__who')!.textContent
      expect(who()).toBe('Tomás Reyes wrote this line.')
      act(() => link().click())
      act(() => end('cancelled'))
      await flush()
      const words = 'No account was made. Nothing was sent.'
      expect(who()).toBe(words)
      expect(host.querySelector('.qt-read__said')!.textContent).toBe(words)
      expect(link().textContent).toBe('Tip this line $1')
      expect(link().hasAttribute('aria-busy')).toBe(false)
      expect(opened.calls).toBe(0)
      // Those words are that line's.
      render({ passage: { ...LINE, startOffset: 40, endOffset: 50 } })
      expect(who()).toBe('Tomás Reyes wrote this line.')
      expect(host.querySelector('.qt-read__said')!.textContent).toBe('')
    })

    it('a passkey made: the line keeps its one ink until the tip is the bar’s', async () => {
      const holds: { release: ReturnType<typeof vi.fn> }[] = []
      await choose({
        holdBand: () => {
          const hold = { flood: vi.fn(() => 0), release: vi.fn() }
          holds.push(hold)
          return hold
        },
      })
      await wait()
      act(() => link().click())
      act(() => end('made'))
      expect(locks.at(-1)).toBe(true)
      await act(async () => firstTipWriter.set(opening))
      await flush()
      expect(holds).toHaveLength(1)
      expect(holds[0]!.release).not.toHaveBeenCalled()
    })

    it('with no amount on it, opens the sheet that states one', async () => {
      await choose({
        live: live(
          controller({
            signedOut: null as never,
            amount: null as never,
            amounts: [],
          })
        ),
      })
      await wait()
      expect(link().textContent!.trim()).toBe('Tip this line')
      act(() => link().click())
      await flush()
      expect(ready.press).not.toHaveBeenCalled()
      expect(opened.calls).toBe(1)
    })

    it('pressed again while the passkey is asked for: the same press, and no sheet over it', async () => {
      await choose()
      await wait()
      act(() => link().click())
      ready.press.mockReturnValue(false)
      act(() => link().click())
      await flush()
      expect(opened.calls).toBe(0)
      expect(link().getAttribute('aria-busy')).toBe('true')
      act(() => end())
      expect(link().hasAttribute('aria-busy')).toBe(false)
      act(() => link().click())
      await flush()
      expect(opened.calls).toBe(1)
    })

    it('says what the press agrees to before it, with the way in for an account', async () => {
      render()
      const note = host.querySelector('.qt-read__cold')!
      expect(note.textContent).toBe(
        'Practice money on Stellar testnet, no cash value. A passkey makes your account, on these Terms.'
      )
      expect(note.querySelector('a')!.getAttribute('href')).toBe('/terms')
      const account = host.querySelector('.qt-read__cold-act')!
      expect(account.textContent).toBe('I have an account')
      expect(account.getAttribute('href')).toContain(
        `returnTo=${encodeURIComponent('/tomas/ledger')}`
      )
      render({ passage: null })
      expect(host.querySelector('.qt-read__who')!.textContent).toBe(
        'Tomás Reyes wrote this article.'
      )
      expect(host.querySelector('.qt-read__cold')).not.toBeNull()
    })

    it('is heard with who wrote the line, what the press agrees to and the line itself: another line changes it, no line leaves it out', async () => {
      const heard = () =>
        link()
          .getAttribute('aria-describedby')!
          .split(' ')
          .map((id) => host.querySelector(`#${id}`)!.textContent)
      const fine =
        'Practice money on Stellar testnet, no cash value. A passkey makes your account, on these Terms.'
      const wrote = 'Tomás Reyes wrote this line.'
      render({ passage: LINE })
      expect(link().textContent).toBe('Tip this line $1')
      expect(heard()).toEqual([wrote, fine, 'A line.'])
      const other = {
        ...LINE,
        text: 'Another.',
        startOffset: 40,
        endOffset: 48,
      }
      render({ passage: other })
      expect(link().textContent).toBe('Tip this line $1')
      expect(heard()).toEqual([wrote, fine, 'Another.'])
      // Heard only: nothing of it is drawn, or read again on its own.
      expect(host.querySelectorAll('#read-chosen[hidden]')).toHaveLength(1)
      render({ passage: null })
      expect(link().textContent).toBe('Tip Tomás $1')
      expect(heard()).toEqual(['Tomás Reyes wrote this article.', fine])
      expect(host.querySelector('#read-chosen')).toBeNull()
    })

    it('pressed before it is ready: the same tap waits, then is the passkey for that line', async () => {
      await choose()
      act(() => link().click())
      expect(ready.press).not.toHaveBeenCalled()
      expect(link().getAttribute('aria-busy')).toBe('true')
      await flush()
      expect(ready.press).toHaveBeenCalledTimes(1)
      expect(ready.press.mock.calls[0]![0]).toMatchObject({
        passage: { text: 'A line.' },
      })
      expect(opened.calls).toBe(0)
    })

    it('not ready in time: the first-tip sheet answers the same tap', async () => {
      arm.ready = { ...ready, ready: new Promise(() => {}) }
      await choose()
      act(() => link().click())
      await flush()
      expect(opened.calls).toBe(0)
      await act(async () => void (await vi.advanceTimersByTimeAsync(4_000)))
      await flush()
      expect(ready.press).not.toHaveBeenCalled()
      expect(opened.calls).toBe(1)
      expect(link().hasAttribute('aria-busy')).toBe(false)
    })

    it('refused: the first-tip sheet answers the same tap', async () => {
      await choose()
      await wait()
      ready.press.mockReturnValue(false)
      act(() => link().click())
      await flush()
      expect(opened.calls).toBe(1)
      expect(link().hasAttribute('aria-busy')).toBe(false)
    })

    it('lets go with the line, and while the page is out of sight', async () => {
      await choose()
      await wait()
      const sight = vi.spyOn(document, 'visibilityState', 'get')
      sight.mockReturnValue('hidden')
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      expect(ready.disarm).toHaveBeenCalledTimes(1)
      sight.mockReturnValue('visible')
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      await wait()
      render({ passage: null })
      expect(ready.disarm).toHaveBeenCalledTimes(2)
    })

    describe('with no line chosen', () => {
      let here: () => void = () => {}
      let activation: { isActive: boolean }
      beforeEach(() => {
        arm.asked = 0
        arm.ready = {
          ...ready,
          ready: new Promise<void>((done) => (here = done)),
        }
        activation = { isActive: true }
        vi.stubGlobal(
          'navigator',
          Object.create(navigator, { userActivation: { value: activation } })
        )
      })
      afterEach(() => void vi.unstubAllGlobals())
      const press = async () => {
        render({ passage: null })
        await flush()
        await wait()
        act(() => link().click())
        await flush()
      }
      const challenge = async () => {
        await act(async () => here())
        await flush()
      }

      it('asks the server for nothing until the press', async () => {
        render({ passage: null })
        await flush()
        await wait()
        expect(arm.asked).toBe(0)
      })

      it('the press waits for its challenge, then is the passkey for the article, with no sheet', async () => {
        await press()
        expect(arm.asked).toBe(1)
        expect(link().getAttribute('aria-busy')).toBe('true')
        expect(locks.at(-1)).toBe(true)
        expect(ready.press).not.toHaveBeenCalled()
        // Again meanwhile: the same press, and its look stays.
        act(() => link().click())
        await flush()
        expect(link().getAttribute('aria-busy')).toBe('true')
        await challenge()
        expect(arm.asked).toBe(1)
        expect(ready.press).toHaveBeenCalledTimes(1)
        expect(ready.press.mock.calls[0]![0]).toMatchObject({
          kind: 'tip',
          amount: { cents: 100, short: '$1' },
          passage: null,
        })
        expect(opened.calls).toBe(0)
      })

      it('its passkey closed: the bar says so, and nothing stays asked for', async () => {
        await press()
        // A double tap: both looks go with the press.
        act(() => link().click())
        await challenge()
        act(() => end('cancelled'))
        await flush()
        expect(host.querySelector('.qt-read__who')!.textContent).toBe(
          'No account was made. Nothing was sent.'
        )
        expect(link().hasAttribute('aria-busy')).toBe(false)
        expect(link().hasAttribute('data-opening')).toBe(false)
        expect(ready.disarm).toHaveBeenCalledTimes(1)
        expect(opened.calls).toBe(0)
      })

      it('a stored session this page reads as signed out stops no press', async () => {
        vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
        paymentsStore.setSession('reader|s1')
        try {
          await press()
          await challenge()
          expect(ready.press).toHaveBeenCalledTimes(1)
          expect(opened.calls).toBe(0)
        } finally {
          act(() => end())
          paymentsStore.setSession(null)
        }
      })

      it('the page reads a sign-in while the press waits: it says so, and asks for nothing', async () => {
        await press()
        const now = paymentsStore.get()
        vi.spyOn(paymentsStore, 'get').mockReturnValue({
          ...now,
          auth: 'signed-in',
        })
        await challenge()
        expect(ready.press).not.toHaveBeenCalled()
        expect(opened.calls).toBe(0)
        expect(link().hasAttribute('aria-busy')).toBe(false)
        expect(toastStore.get().map((toast) => toast.title)).toEqual([
          'You are already signed in. Nothing was sent.',
        ])
        act(() => toastStore.get().forEach((toast) => dismissToast(toast.id)))
      })

      it.each<[string, () => unknown]>([
        ['the challenge is late', () => vi.advanceTimersByTimeAsync(4_000)],
        [
          'the browser no longer counts the tap',
          () => ((activation.isActive = false), here()),
        ],
        [
          'the press is refused',
          () => (ready.press.mockReturnValue(false), here()),
        ],
      ])('%s: the sheet answers, once', async (_name, when) => {
        await press()
        await act(async () => void (await when()))
        await flush()
        expect(opened.calls).toBe(1)
        expect(link().hasAttribute('aria-busy')).toBe(false)
        expect(ready.disarm).toHaveBeenCalledTimes(1)
        await challenge()
        expect(ready.press.mock.calls.length).toBeLessThanOrEqual(1)
        expect(opened.calls).toBe(1)
      })
    })
  })

  it('the press is drawn as pressed from the tap until the sheet answers', async () => {
    render()
    const link = host.querySelector<HTMLElement>(
      '[data-when="signed-out"] .qt-read__signin'
    )!
    act(() => link.click())
    const pressed = {
      look: link.hasAttribute('data-opening'),
      busy: link.getAttribute('aria-busy'),
    }
    await flush()
    expect(opened.calls).toBe(1)
    expect({
      pressed,
      answered: {
        look: link.hasAttribute('data-opening'),
        busy: link.getAttribute('aria-busy'),
      },
    }).toEqual({
      pressed: { look: true, busy: 'true' },
      answered: { look: false, busy: null },
    })
  })

  describe('with no line chosen, signed out, once the page is idle', () => {
    const scrollTo = (y: number) =>
      act(() => {
        Object.defineProperty(window, 'scrollY', {
          value: y,
          configurable: true,
        })
        window.dispatchEvent(new Event('scroll'))
      })
    const idle = async () => {
      render({ passage: null })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(2500)))
      await flush()
    }
    beforeEach(() => {
      warmed.code = 0
      warmed.offer = 0
      arm.asked = 0
      scrollTo(0)
    })
    afterEach(() => {
      vi.unstubAllGlobals()
      scrollTo(0)
    })

    it('loads the code, asks for the offer only once the reader has scrolled a screen, and never for a challenge', async () => {
      await idle()
      expect(warmed).toEqual({ code: 1, offer: 0 })
      scrollTo(window.innerHeight / 2)
      await flush()
      expect(warmed.offer).toBe(0)
      scrollTo(window.innerHeight)
      await flush()
      scrollTo(window.innerHeight * 3)
      await flush()
      expect(warmed).toEqual({ code: 1, offer: 1 })
      expect(arm.asked).toBe(0)
    })

    it('out of sight, asks for the offer only when the page is in sight again', async () => {
      const hidden = { value: 'hidden' }
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(
        () => hidden.value as DocumentVisibilityState
      )
      await idle()
      scrollTo(window.innerHeight * 2)
      await flush()
      expect(warmed.offer).toBe(0)
      hidden.value = 'visible'
      act(() => void document.dispatchEvent(new Event('visibilitychange')))
      await flush()
      expect(warmed.offer).toBe(1)
    })

    it.each([
      ['the browser saves data', { saveData: true }],
      ['the connection is slow', { effectiveType: '2g' }],
    ])(
      '%s: loads nothing ahead and asks for nothing',
      async (_, connection) => {
        vi.stubGlobal(
          'navigator',
          Object.create(navigator, { connection: { value: connection } })
        )
        await idle()
        scrollTo(window.innerHeight * 2)
        await flush()
        expect(warmed).toEqual({ code: 0, offer: 0 })
      }
    )

    it('a line chosen next makes its press ready as before', async () => {
      await idle()
      render({ passage: LINE })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(400)))
      await flush()
      expect(arm.asked).toBe(1)
    })
  })

  describe("the server's processes warmed ahead of a first tip", () => {
    const URL = 'https://warm.example.convex.cloud'
    /** The warm-up calls the page made: each a POST of `practice:warm`. */
    let posts: { path: string; args: unknown; auth: boolean }[] = []
    /** What each call answers, in order (null: a server that does not name
     * its process), or an answer held back. */
    let answers: unknown[] = []
    let article: HTMLElement
    /** How many times the article's place was measured. */
    let measured = 0
    /** Where the article sits in the view (its top and bottom, px). */
    let place = { top: 0, bottom: 0 }
    /** The fake clock moves on 10 minutes for each test: a warm-up of an
     * earlier test never counts in the next. */
    let clock = Date.UTC(2030, 0, 1)
    /** Some scroll events in one frame, and that frame drawn. */
    const scroll = (events = 1) =>
      act(async () => {
        for (let i = 0; i < events; i++)
          window.dispatchEvent(new Event('scroll'))
        await vi.advanceTimersByTimeAsync(20)
      })
    beforeEach(() => {
      measured = 0
      clock += 10 * 60_000
      vi.setSystemTime(clock)
      process.env.NEXT_PUBLIC_CONVEX_URL = URL
      posts = []
      answers = []
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        if (url === `${URL}/api/action`)
          posts.push({
            path: body.path,
            args: body.args,
            auth: 'Authorization' in (init.headers as object),
          })
        const value = (await answers.shift()) ?? null
        return new Response(JSON.stringify({ status: 'success', value }))
      })
      // A long article, its top at the view's top.
      place = { top: 0, bottom: window.innerHeight * 10 }
      article = document.createElement('article')
      article.className = 'qt-read__article'
      article.getBoundingClientRect = () => {
        measured++
        return { ...place } as DOMRect
      }
      document.body.append(article)
    })
    afterEach(() => {
      delete process.env.NEXT_PUBLIC_CONVEX_URL
      vi.unstubAllGlobals()
      article.remove()
    })
    const warmups = () => posts.length / 2
    const idle = async () => {
      render({ passage: null })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(2500)))
      await flush()
    }

    it('a chosen line warms them: two calls at once, with no arguments and no session', async () => {
      render({ passage: LINE })
      await flush()
      expect(posts).toEqual([
        { path: 'practice:warm', args: [{}], auth: false },
        { path: 'practice:warm', args: [{}], auth: false },
      ])
    })

    it('one process answered both calls: two more go out, once, whatever answers those', async () => {
      answers = Array(8).fill({ process: 'a' })
      render({ passage: LINE })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
      expect(posts).toEqual(
        Array(4).fill({ path: 'practice:warm', args: [{}], auth: false })
      )
    })

    it.each([
      ['two processes answered', [{ process: 'a' }, { process: 'b' }]],
      ['a server that does not name its process', [null, null]],
      ['an answer of another shape', [{}, {}]],
    ])('%s: no more calls', async (_case, given) => {
      answers = given
      render({ passage: LINE })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
      expect(posts).toHaveLength(2)
    })

    it('a call that fails: no more calls, and nothing is thrown', async () => {
      answers = [{ process: 'a' }, Promise.reject(new Error('[test] down'))]
      render({ passage: LINE })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
      expect(posts).toHaveLength(2)
    })

    it('a press before the answers: no more calls, its own asks are on their way', async () => {
      let answer = (_: unknown) => {}
      const held = new Promise((done) => (answer = done))
      answers = [held, held]
      render({ passage: LINE })
      await flush()
      await pressSignedOut()
      answer({ process: 'a' })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
      expect(posts).toHaveLength(2)
    })

    it.each([
      [
        'the page is left',
        () => {
          const here = window.location.pathname
          window.history.pushState(null, '', '/another-page')
          return () => window.history.replaceState(null, '', here)
        },
      ],
      [
        'the page goes out of sight',
        () => {
          const seen = vi
            .spyOn(document, 'visibilityState', 'get')
            .mockReturnValue('hidden')
          return () => seen.mockRestore()
        },
      ],
      [
        'the reader signs in elsewhere',
        () => {
          const read = vi.spyOn(paymentsStore, 'get').mockReturnValue({
            ...paymentsStore.get(),
            auth: 'signed-in',
          })
          return () => read.mockRestore()
        },
      ],
    ])(
      '%s before the answers: no more calls, with one process for both',
      async (_case, leave) => {
        let answer = (_: unknown) => {}
        const held = new Promise((done) => (answer = done))
        answers = [held, held, ...Array(4).fill({ process: 'a' })]
        render({ passage: LINE })
        await flush()
        expect(posts).toHaveLength(2)
        const back = leave()
        answer({ process: 'a' })
        await flush()
        await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
        back()
        expect(posts).toHaveLength(2)
      }
    )

    it('warmed by the press itself: no more calls, with one process for both', async () => {
      answers = Array(8).fill({ process: 'a' })
      render({ passage: null })
      await flush()
      await pressSignedOut()
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
      expect(posts).toHaveLength(2)
    })

    it('warmed by a press whose code came late: no more calls, with one process for both', async () => {
      answers = Array(8).fill({ process: 'a' })
      const { openPress } = await import('@/components/read/firstTipParts')
      const bar = {
        openFirstTip: () => true,
        tipFromPracticeHere: () => true,
      }
      const tip = { kind: 'tip' } as never
      openPress(
        bar,
        tip,
        null,
        { title: 'The Ledger', payTo: null },
        () => {},
        false
      )
      await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
      expect(posts).toHaveLength(2)
    })

    it('a second pair a minute after the first: no more calls until 3 minutes after it', async () => {
      const later = async (ms: number) => {
        await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
        await scroll()
        await flush()
      }
      let answer = (_: unknown) => {}
      const held = new Promise((done) => (answer = done))
      answers = [held, held]
      // The article's end is near: each scroll is a sign of a press.
      place = { top: -window.innerHeight * 9, bottom: window.innerHeight }
      await idle()
      await scroll()
      await flush()
      expect(posts).toHaveLength(2)
      await later(60_000)
      answer({ process: 'a' })
      await flush()
      expect(posts).toHaveLength(4)
      // 3 minutes and more after the first pair, not yet after the second.
      await later(130_000)
      expect(posts).toHaveLength(4)
      await later(60_000)
      expect(posts).toHaveLength(6)
    })

    it('no line: nothing far from the end; the view past the middle of the article warms them, once in 3 minutes, again on a sign after that', async () => {
      await idle()
      await scroll()
      await flush()
      expect(warmups()).toBe(0)
      // The view's bottom passes the article's middle.
      place = {
        top: -window.innerHeight * 4.2,
        bottom: window.innerHeight * 5.8,
      }
      await scroll()
      await flush()
      expect(warmups()).toBe(1)
      await scroll()
      await act(async () => void (await vi.advanceTimersByTimeAsync(170_000)))
      await scroll()
      await flush()
      expect(warmups()).toBe(1)
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_001)))
      await scroll()
      await flush()
      expect(warmups()).toBe(2)
    })

    it("no line: the article's end within a screen below the view warms them at idle", async () => {
      // A short article low in the view: its end is within a screen below
      // the view, and its middle is still below the view.
      place = {
        top: window.innerHeight * 0.9,
        bottom: window.innerHeight * 1.9,
      }
      await idle()
      expect(warmups()).toBe(1)
    })

    it('no line: a scroll measures the article at most once a frame, and not at all while a warm-up counts', async () => {
      await idle()
      measured = 0
      await scroll(5)
      expect(measured).toBe(1)
      await scroll(5)
      expect(measured).toBe(2)
      expect(warmups()).toBe(0)
      // The end comes near: one measure, and the warm-up.
      place = { top: 0, bottom: window.innerHeight }
      await scroll()
      expect({ measured, warmups: warmups() }).toEqual({
        measured: 3,
        warmups: 1,
      })
      await scroll(5)
      await act(async () => void (await vi.advanceTimersByTimeAsync(170_000)))
      await scroll(5)
      expect({ measured, warmups: warmups() }).toEqual({
        measured: 3,
        warmups: 1,
      })
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
      await scroll()
      expect({ measured, warmups: warmups() }).toEqual({
        measured: 4,
        warmups: 2,
      })
    })

    it('no line: a bar gone before the frame measures nothing', async () => {
      await idle()
      measured = 0
      act(() => void window.dispatchEvent(new Event('scroll')))
      act(() => root.unmount())
      root = createRoot(host)
      await act(async () => void (await vi.advanceTimersByTimeAsync(50)))
      expect(measured).toBe(0)
    })

    it("the writer page's bar, with no article text around it: the code loads at idle, the offer is asked after a screen of scroll, and only the bar itself warms them", async () => {
      article.remove()
      warmed.code = 0
      warmed.offer = 0
      render({ away: true, passage: null })
      await idle()
      expect(warmed).toEqual({ code: 1, offer: 0 })
      Object.defineProperty(window, 'scrollY', {
        value: window.innerHeight * 5,
        configurable: true,
      })
      try {
        await scroll()
        await flush()
        expect(warmed).toEqual({ code: 1, offer: 1 })
        expect(warmups()).toBe(0)
        act(
          () =>
            void host
              .querySelector('.qt-read__dock')!
              .dispatchEvent(new Event('pointerover', { bubbles: true }))
        )
        await flush()
        expect(warmups()).toBe(1)
      } finally {
        Object.defineProperty(window, 'scrollY', {
          value: 0,
          configurable: true,
        })
      }
    })

    it('no line: a sign while the page is hidden warms nothing; the next sign in sight does', async () => {
      await idle()
      expect(warmups()).toBe(0)
      const shown = vi
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('hidden')
      place = {
        top: -window.innerHeight * 4.2,
        bottom: window.innerHeight * 5.8,
      }
      try {
        await scroll()
        await flush()
        expect(warmups()).toBe(0)
      } finally {
        shown.mockRestore()
      }
      await scroll()
      await flush()
      expect(warmups()).toBe(1)
    })

    it('no line: a pointer over the bar, or the focus in it, warms them; elsewhere it does not', async () => {
      await idle()
      act(
        () =>
          void document.body.dispatchEvent(
            new Event('pointerover', { bubbles: true })
          )
      )
      await flush()
      expect(warmups()).toBe(0)
      const bar = host.querySelector('.qt-read__dock')!
      act(
        () =>
          void bar.dispatchEvent(new Event('pointerover', { bubbles: true }))
      )
      await flush()
      expect(warmups()).toBe(1)
      await act(async () => void (await vi.advanceTimersByTimeAsync(180_001)))
      act(
        () =>
          void bar.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
      )
      await flush()
      expect(warmups()).toBe(2)
    })

    it('the press warms them when no sign came before it', async () => {
      render({ passage: null })
      await flush()
      expect(warmups()).toBe(0)
      await pressSignedOut()
      expect(opened.calls).toBe(1)
      expect(warmups()).toBe(1)
    })

    it('nothing with the browser saving data', async () => {
      vi.stubGlobal(
        'navigator',
        Object.create(navigator, { connection: { value: { saveData: true } } })
      )
      place = { top: 0, bottom: 10 }
      render({ passage: LINE })
      await flush()
      await idle()
      await pressSignedOut()
      expect(opened.calls).toBe(1)
      expect(warmups()).toBe(0)
    })

    it('nothing for a signed-in reader with an account', async () => {
      reading.value = { auth: 'signed-in', available: null, status: 'ready' }
      place = { top: 0, bottom: 10 }
      const signedIn = live(
        controller({ signedOut: null, unavailable: 'no-balance' })
      )
      render({ passage: LINE, live: signedIn })
      await flush()
      render({ passage: null, live: signedIn })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(2500)))
      await flush()
      expect(warmups()).toBe(0)
      // Its press, with its practice money on its way: the sheet opens, and
      // still nothing is warmed.
      act(() => {
        document.documentElement.setAttribute('data-gift-unasked', '')
        window.dispatchEvent(new Event('qt:gift-on-way'))
      })
      try {
        render({ passage: null, live: signedIn })
        await flush()
        // It came by itself: it takes no press for a moment.
        await act(async () => void (await vi.advanceTimersByTimeAsync(1000)))
        const button = host.querySelector<HTMLElement>(
          '[data-when="held"] button'
        )
        act(() => button?.click())
        await flush()
        expect(opened.calls).toBe(1)
        expect(warmups()).toBe(0)
      } finally {
        act(() => {
          document.documentElement.removeAttribute('data-gift-unasked')
          window.dispatchEvent(new Event('qt:gift-on-way'))
        })
      }
    })
  })

  it('the bar tells the kit whether its reader is signed out (the kit then loads the code before any press)', async () => {
    const seen: boolean[] = []
    const kit = {
      useBar: (signedOut: boolean) => {
        seen.push(signedOut)
        return firstTipKit!.useBar(signedOut)
      },
    }
    render({ newcomerKit: kit })
    await flush()
    const signedOut = seen.at(-1)
    act(() => root.unmount())
    root = createRoot(host)
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    render({ newcomerKit: kit, live: live(controller({ signedOut: null })) })
    await flush()
    expect({ signedOut, signedIn: seen.at(-1) }).toEqual({
      signedOut: true,
      signedIn: false,
    })
  })

  it('the bar tells the kit whether a line is chosen (the kit then asks for the offer before any press)', async () => {
    const seen: (boolean | undefined)[] = []
    const kit = {
      useBar: (signedOut: boolean, chosen?: boolean) => {
        seen.push(chosen)
        return firstTipKit!.useBar(signedOut, chosen)
      },
    }
    render({ newcomerKit: kit })
    await flush()
    const chosen = seen.at(-1)
    render({ newcomerKit: kit, passage: null })
    await flush()
    expect({ chosen, none: seen.at(-1) }).toEqual({ chosen: true, none: false })
  })

  it("the dock's balance waits while the first tip is under way, and comes back after", async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    render({ passage: null, live: live(controller({ signedOut: null })) })
    await flush()
    const held = host.querySelectorAll('.qt-balance-caption').length
    await act(async () => firstTipWriter.set({ phase: 'idle' }))
    await flush()
    render({ passage: null, live: live(controller({ signedOut: null })) })
    await flush()
    expect({
      held,
      after: host.querySelectorAll('.qt-balance-caption').length > 0,
    }).toEqual({ held: 0, after: true })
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
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    await flush()
    render({ live: live(signedIn) })
    await flush()
    expect(signedIn.tip).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).toBe('handed')
    paymentsStore.setSession(null)
  })

  it('handed over, the bar keeps "Sending" and its words in every draw, and a press in between sends nothing more', async () => {
    render()
    await pressSignedOut()
    const detail = 'Your practice money is ready'
    await act(async () => firstTipWriter.set({ ...opening, detail }))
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
    await flush()
    const button = () =>
      host.querySelector<HTMLElement>('[data-when="held"] .qt-tip__button')!
    const drawn = new Set<string>()
    commits.on = () =>
      drawn.add(
        `${button().textContent}, ${button().getAttribute('aria-disabled') ? 'waits' : 'takes a press'}`
      )
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        detail,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    await flush()
    // The tip is on its way, and the controller has not said so yet.
    expect(firstTip.get().phase).toBe('handed')
    expect(signedIn.tip).toHaveBeenCalledTimes(1)
    act(() => button().click())
    await flush()
    const state = { phase: 'sending', requestId: 'r1', amount: money(100) }
    render({ live: live({ ...signedIn, state: state as never }) })
    await flush()
    commits.on = null
    expect([...drawn]).toEqual([`Sending $1${detail}, waits`])
    expect(signedIn.tip).toHaveBeenCalledTimes(1)
    paymentsStore.setSession(null)
  })

  it('without the kit (every page but the article), a press opens sign-in, never a first tip', async () => {
    render({ newcomerKit: undefined })
    await pressSignedOut()
    expect(opened.calls).toBe(0)
  })

  it('the bar away from the article (the writer page) opens the first tip for its article', async () => {
    // The writer page's dock passes the kit once it has loaded after the
    // page: its press opens the same sheet as the article's.
    render({ away: true })
    await pressSignedOut()
    expect(opened.calls).toBe(1)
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
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
      })
    )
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
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
      })
    )
    await flush()
    expect(dockText()).toContain('Sending')
    expect(dockText()).toContain('Opening your account')
  })

  it('a reloaded page that cannot yet read its held tip: "Checking", busy, never "Sending"; then the held words under "Sending"', async () => {
    render()
    await pressSignedOut()
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        words: 'Checking',
        detail: 'Your first tip',
      })
    )
    await flush()
    const checking = {
      text: dockText(),
      busy: host.querySelector('button[aria-busy="true"]') !== null,
    }
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        detail: 'Your first tip is still on its way.',
      })
    )
    await flush()
    expect({
      checking: checking.text.includes('Checking'),
      sendingThen: checking.text.includes('Sending'),
      busy: checking.busy,
      held: dockText().includes('Sending'),
      heldWords: dockText().includes('Your first tip is still on its way.'),
    }).toEqual({
      checking: true,
      sendingThen: false,
      busy: true,
      held: true,
      heldWords: true,
    })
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
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    await flush()
    expect(signedIn.tip).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    expect(dockText()).toContain('Your account is ready. The tip was not sent.')
    paymentsStore.setSession(null)
  })
})

describe('tipping goes off on the bar while a first tip is under way', () => {
  const paused = (over: Partial<TipController> = {}) =>
    controller({ unavailable: 'price-paused', ...over })

  it('while the account opens: the tip ends now, unsent, and "Sending" goes', async () => {
    render()
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    const sending = dockText().includes('Sending')
    render({ live: live(paused()) })
    await flush()
    expect({
      sending,
      store: firstTip.get(),
      sendingAfter: dockText().includes('Sending'),
      said: dockText().includes('The tip was not sent. You were not charged.'),
    }).toMatchObject({
      sending: true,
      store: { phase: 'refused', notSent: true, unconfirmed: true },
      sendingAfter: false,
      said: true,
    })
  })

  it('ready and not yet taken: not sent, and said at once, not after the wait', async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const off = paused({ signedOut: null })
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    render({ live: live(off) })
    await flush()
    render({ live: live(off) })
    await flush()
    expect({
      sent: (off.tip as ReturnType<typeof vi.fn>).mock.calls.length,
      store: firstTip.get().phase,
      // Nothing was signed: not charged, whatever the account's state.
      said: dockText().includes('The tip was not sent. You were not charged.'),
    }).toEqual({ sent: 0, store: 'refused', said: true })
    paymentsStore.setSession(null)
  })

  it('waits for the chosen words before handing over a first tip', async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const parts = await import('@/components/read/firstTipParts')
    parts.pressedOn(LINE)
    const forLine = (text: string) =>
      controller({
        signedOut: null,
        target: {
          kind: 'passage',
          articleId: ARTICLE_ID,
          passage: { ...LINE, text },
        } as never,
      })
    const old = forLine('A wish.')
    const current = forLine(LINE.text)
    try {
      await act(async () =>
        firstTipWriter.set({
          ...opening,
          phase: 'ready',
          pressedAt: Date.now(),
          priceUsd: 0.12,
          account: 'user-new',
        })
      )
      for (const tip of [old, old, current, current]) {
        render({ live: live(tip), passage: LINE })
        await flush()
        expect(old.tip).not.toHaveBeenCalled()
      }
      expect(current.tip).toHaveBeenCalledTimes(1)
      expect(firstTip.get().phase).toBe('handed')
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('a tip already taken is never ended by the pause, nor called not sent', async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const parts = await import('@/components/read/firstTipParts')
    parts.pressedOn(LINE)
    const target = {
      kind: 'passage',
      articleId: ARTICLE_ID,
      passage: LINE,
    } as never
    const on = controller({ signedOut: null, target })
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    render({ live: live(on), passage: null })
    await flush()
    render({ live: live(on), passage: null })
    await flush()
    const taken = firstTip.get().phase
    // Sending through the controller, then the pause begins.
    render({
      live: live(
        paused({
          signedOut: null,
          target,
          state: { phase: 'sending', amount: money(100) } as never,
        })
      ),
      passage: null,
    })
    await flush()
    expect({
      sent: (on.tip as ReturnType<typeof vi.fn>).mock.calls.length,
      taken,
      store: firstTip.get().phase,
      notSent: /not sent/.test(dockText()),
    }).toEqual({ sent: 1, taken: 'handed', store: 'handed', notSent: false })
    paymentsStore.setSession(null)
  })
})

describe("a first tip is judged at its press's price", () => {
  const PRESS_USD = 0.123271
  const handOver = async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const parts = await import('@/components/read/firstTipParts')
    parts.pressedOn(LINE)
    const target = {
      kind: 'passage',
      articleId: ARTICLE_ID,
      passage: LINE,
    } as never
    const on = controller({ signedOut: null, target })
    // The flow writes the ready tip with the press's price once the account
    // is ready, after the price moved while it opened.
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        account: 'user-new',
        priceUsd: PRESS_USD,
      })
    )
    render({ live: live(on), passage: null })
    await flush()
    render({ live: live(on), passage: null })
    await flush()
    return { on, target }
  }

  for (const code of [
    // Before the prepare: the press price far from the one remembered.
    'STOPPED_price_out_of_bounds',
    // After it: prepared at 3P, below the least the press allows.
    'STOPPED_below_limit',
    // After it: prepared at P/3, above the most the press allows.
    'STOPPED_above_limit',
  ])
    it(`refused at its press price (${code}): not sent, not charged, no retry and no pause`, async () => {
      const { on, target } = await handOver()
      const asked = (on.tip as ReturnType<typeof vi.fn>).mock.calls
      // The signer judges the prepare at the press's price and stops before
      // signing (lib/payments/signBounds.ts): the bar's tip is refused.
      render({
        live: {
          ...live(
            controller({
              signedOut: null,
              target,
              state: {
                phase: 'failed',
                code,
                amount: money(100),
              } as never,
            })
          ),
          // As the layer reads this code (system/money/tipOutcome.ts).
          outcome: 'refused',
          // The layer's pause words, which a handed first tip never shows.
          pause: {
            before: 'Tips from your balance are paused on this device for now.',
            atPress:
              'Tips from your balance are paused on this device for now. Nothing was sent. You were not charged.',
            figure: 'This figure uses the last price this device accepted.',
          },
        },
        passage: null,
      })
      await flush()
      // Read as the refusal is drawn: never the pause's words.
      const pausedAtRefusal = /paused on this device|did not go through/.test(
        dockText()
      )
      render({
        live: live(controller({ signedOut: null, target })),
        passage: null,
      })
      await flush()
      expect({
        pausedAtRefusal,
        sends: asked.length,
        price: asked[0]?.[0],
        store: firstTip.get(),
        said: dockText().includes(
          'The tip was not sent. You were not charged.'
        ),
        paused: /paused on this device/.test(dockText()),
      }).toMatchObject({
        sends: 1,
        price: { pressPriceUsd: PRESS_USD },
        store: { phase: 'refused', notSent: true, unconfirmed: true },
        said: true,
        paused: false,
        pausedAtRefusal: false,
      })
      paymentsStore.setSession(null)
    })

  it('a small move inside the bounds: sent at the press price, and Sent', async () => {
    const { on, target } = await handOver()
    render({
      live: live(
        controller({
          signedOut: null,
          target,
          state: {
            phase: 'sent',
            amount: money(100),
            requestId: 'r1',
          } as never,
        })
      ),
      passage: null,
    })
    await flush()
    expect({
      price: (on.tip as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
      store: firstTip.get().phase,
      notSent: /not sent/.test(dockText()),
    }).toEqual({
      // The press of the sheet: its time, and no number of the reader's
      // tips with it. It waited.
      price: {
        pressPriceUsd: PRESS_USD,
        at: expect.any(Number),
        steady: null,
        seenRevision: null,
        waited: true,
      },
      store: 'idle',
      notSent: false,
    })
    paymentsStore.setSession(null)
  })
})

describe("a first tip's receipt stays until the reader acts", () => {
  const receipt = () => host.querySelector('.qt-receipt')
  /** A handed first tip, its bar sending it (quickly: no wait). */
  const firstTipSending = async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    const parts = await import('@/components/read/firstTipParts')
    parts.pressedOn(LINE)
    const target = {
      kind: 'passage',
      articleId: ARTICLE_ID,
      passage: LINE,
    } as never
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        account: 'user-new',
        priceUsd: 0.123271,
      })
    )
    const on = controller({ signedOut: null, target })
    render({ live: live(on), passage: null })
    await flush()
    render({ live: live(on), passage: null })
    await flush()
    render({
      live: live(
        controller({
          signedOut: null,
          target,
          state: { phase: 'sending', requestId: 'r1', amount: money(100) },
        } as never)
      ),
      passage: null,
    })
    await flush()
    return target
  }
  const firstTipSent = async () => {
    const target = await firstTipSending()
    render({
      live: live(
        controller({
          signedOut: null,
          target,
          state: { phase: 'sent', requestId: 'r1', amount: money(100) },
        } as never)
      ),
      passage: null,
    })
    await act(async () => {
      await loadReceipt()
    })
    act(() => vi.advanceTimersByTime(SENT_IN_PLACE_MS))
    await flush()
    return target
  }
  afterEach(() => paymentsStore.setSession(null))

  it('a first tip: its receipt is still there after 30 s, says what was sent, and offers no second account', async () => {
    await firstTipSent()
    act(() => vi.advanceTimersByTime(30_000))
    expect(receipt()?.textContent).toContain('Sent $1 to Tomás Reyes')
    expect(receipt()?.textContent).not.toContain('Save with a passkey')
  })

  it('another tab signs out, or signs another account in: the receipt goes; a refresh of the same reader keeps it', async () => {
    await firstTipSent()
    // The same reader's session, written again (a token refresh).
    act(() => paymentsStore.setSession('user-new|s1'))
    const refreshed = receipt() !== null
    act(() => paymentsStore.setSession('user-other|s9'))
    const another = receipt()
    expect({ refreshed, another }).toEqual({ refreshed: true, another: null })
  })
})

describe('the unsent note says only what is known', () => {
  /** What the bar's status holds now, and everything it was given. */
  const status = { now: '', said: [] as string[] }
  const onSaid = (next: SetStateAction<string>) => {
    status.now = typeof next === 'function' ? next(status.now) : next
    if (status.now) status.said.push(status.now)
  }
  const drawNote = async (
    end: Record<string, unknown>,
    over: Record<string, unknown> = {}
  ) => {
    const View = (await import('@/components/read/FirstTipView')).default
    firstTipWriter.set({
      phase: 'refused',
      id: 'x',
      notSent: true,
      ...end,
    } as never)
    act(() =>
      root.render(
        createElement(View, {
          part: 'note',
          newcomer: { phase: 'idle' },
          article: {
            id: 'a1',
            writer: { name: 'Tomás Reyes', firstName: 'Tomás' },
          } as never,
          passage: null,
          phase: 'idle',
          onSaid,
          ...over,
        } as never)
      )
    )
    await flush()
    return {
      text: host.querySelector('.qt-read__peek')?.textContent,
      said: status.said,
    }
  }
  beforeEach(() => {
    status.now = ''
    status.said = []
  })

  it('at the opening limit: the tip was not sent, and nothing about the account', async () => {
    expect(await drawNote({ articleId: 'a1', unconfirmed: true })).toEqual({
      text: 'The tip was not sent. You were not charged.',
      said: ['The tip was not sent. You were not charged.'],
    })
  })

  it('a save that did not come: not saved, here and on another article', async () => {
    const end = { unconfirmed: true, unsaved: true }
    const here = await drawNote({ ...end, articleId: 'a1' })
    act(() => root.unmount())
    root = createRoot(host)
    status.said = []
    const elsewhere = await drawNote({
      ...end,
      id: 'y',
      articleId: 'a2',
      about: { amount: '$1', writer: 'Mara Ito', title: 'Field Notes' },
    })
    const note = 'The tip is not saved. You were not charged.'
    const named =
      'Your first tip of $1 to Mara Ito for “Field Notes” is not saved. You were not charged.'
    expect([here, elsewhere]).toEqual([
      { text: note, said: [note] },
      { text: named, said: [named] },
    ])
  })

  it('a save that nobody can tell the end of: only that, here; on another article, nothing', async () => {
    const end = { unconfirmed: true, lost: true }
    const here = await drawNote({ ...end, articleId: 'a1' })
    act(() => root.unmount())
    root = createRoot(host)
    status.said = []
    const elsewhere = await drawNote({
      ...end,
      id: 'y',
      articleId: 'a2',
      about: { amount: '$1', writer: 'Mara Ito', title: 'Field Notes' },
    })
    const note = 'We can’t tell whether this tip was sent.'
    expect([here, elsewhere]).toEqual([
      { text: note, said: [note] },
      { text: undefined, said: [] },
    ])
  })

  it('a press let go for an earlier tip: no new one, here; on another article, nothing', async () => {
    const here = await drawNote({ articleId: 'a1', earlier: true })
    act(() => root.unmount())
    root = createRoot(host)
    status.said = []
    const elsewhere = await drawNote({
      id: 'y',
      articleId: 'a2',
      earlier: true,
    })
    const note =
      'No new tip was sent. An earlier tip may have gone through. Tap to tip again.'
    expect([here, elsewhere]).toEqual([
      { text: note, said: [note] },
      { text: undefined, said: [] },
    ])
  })

  it('a receipt takes its place: its words are gone from the status', async () => {
    const { said } = await drawNote({ articleId: 'a1' })
    act(() => root.unmount())
    root = createRoot(host)
    expect({ said, now: status.now }).toEqual({
      said: ['Your account is ready. The tip was not sent.'],
      now: '',
    })
  })

  it('the note goes after a newer sentence: that one stays', async () => {
    await drawNote({ articleId: 'a1' })
    const newer = 'Nothing was sent. Try again.'
    onSaid(newer)
    const { text } = await drawNote({ articleId: 'a1' }, { phase: 'sending' })
    expect({ text, now: status.now }).toEqual({ text: undefined, now: newer })
  })

  it('on another article: the first tip named, with what is known', async () => {
    const about = {
      amount: '$1',
      writer: 'Mara Ito',
      title: 'Field Notes',
    }
    const ready = await drawNote({ articleId: 'a2', about })
    act(() => root.unmount())
    root = createRoot(host)
    const opening = await drawNote({
      id: 'y',
      articleId: 'a2',
      about,
      unconfirmed: true,
    })
    expect({ ready: ready.text, opening: opening.text }).toEqual({
      ready:
        'Your account is ready. Your first tip of $1 to Mara Ito for “Field Notes” was not sent.',
      opening:
        'Your first tip of $1 to Mara Ito for “Field Notes” was not sent. You were not charged.',
    })
  })
})

describe('the unsent note goes, and its words leave the bar’s status', () => {
  const NOTE = 'Your account is ready. The tip was not sent.'
  /** The bar with the note, and what its status holds. */
  const noted = async () => {
    render({ live: live(controller({ signedOut: null })), passage: null })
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
    const status = host.querySelector('.qt-read__said')!
    expect({
      note: host.querySelector('.qt-read__peek')?.textContent,
      status: status.textContent,
    }).toEqual({ note: NOTE, status: NOTE })
    return status
  }
  const signedIn = (state: Record<string, unknown>) =>
    live(controller({ signedOut: null, state } as never))
  const gone = async (status: Element) => {
    await flush()
    expect(host.querySelector('.qt-read__peek')).toBeNull()
    return status.textContent
  }

  it('the next tip is on its way', async () => {
    const status = await noted()
    render({
      live: signedIn({
        phase: 'sending',
        requestId: 'r2',
        amount: money(100),
      }),
    })
    expect(await gone(status)).toBe('')
  })

  it('a line is chosen', async () => {
    const status = await noted()
    render({ passage: LINE })
    expect(await gone(status)).toBe('')
  })

  it('Keep reading is pressed', async () => {
    const status = await noted()
    act(() => host.querySelector<HTMLElement>('.qt-read__keep-on')!.click())
    expect(await gone(status)).toBe('')
  })

  it('the first tip starts again', async () => {
    const status = await noted()
    await act(async () => firstTipWriter.set({ ...opening, id: 'first-tip-2' }))
    expect(await gone(status)).toBe('')
  })
})

describe('the other-article sentence', () => {
  it('names a title of up to 32 characters; a longer one is left out', async () => {
    const { firstTipNotSentElsewhere } =
      await import('@/components/read/FirstTipView')
    const at = (title: string) =>
      firstTipNotSentElsewhere(
        { amount: '$1', writer: 'Mara Ito', title },
        true
      )
    expect([at('x'.repeat(32)), at('x'.repeat(120))]).toEqual([
      `Your first tip of $1 to Mara Ito for “${'x'.repeat(32)}” was not sent. You were not charged.`,
      'Your first tip of $1 to Mara Ito was not sent. You were not charged.',
    ])
  })

  it('a tip that was to be saved is said as not saved', async () => {
    const { firstTipNotSentElsewhere } = await import('@/shell/firstTipWords')
    const about = { amount: '$1', writer: 'Mara Ito', title: 'Field Notes' }
    expect([
      firstTipNotSentElsewhere(about, true, true),
      firstTipNotSentElsewhere({ ...about, title: null }, true, true),
    ]).toEqual([
      'Your first tip of $1 to Mara Ito for “Field Notes” is not saved. You were not charged.',
      'Your first tip of $1 to Mara Ito is not saved. You were not charged.',
    ])
  })

  it("the shell's notice: a short title and one quiet line, either end", async () => {
    const { firstTipEndNotice } = await import('@/shell/firstTipWords')
    const about = { amount: '$1', writer: 'Mara Ito', title: 'Field Notes' }
    expect([
      firstTipEndNotice(about, false),
      firstTipEndNotice(about, true),
    ]).toEqual([
      {
        title: 'Your first tip of $1 was not sent.',
        description: 'Your account is ready.',
      },
      {
        title: 'Your first tip of $1 was not sent.',
        description: 'You were not charged.',
      },
    ])
  })
})

describe('a bar drawn while a first tip is under way', () => {
  it('takes its part with no press: the account opening is shown, and the ready tip is sent from it', async () => {
    await act(async () => firstTipWriter.set(opening))
    expect(document.documentElement.hasAttribute('data-figure-held')).toBe(true)
    render()
    await flush()
    const shown = dockText().includes('Opening your account')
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
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    await flush()
    render({ live: live(signedIn) })
    await flush()
    expect({
      shown,
      opened: opened.calls,
      sent: (signedIn.tip as ReturnType<typeof vi.fn>).mock.calls.length,
    }).toEqual({ shown: true, opened: 0, sent: 1 })
    paymentsStore.setSession(null)
  })

  // The rule for a press on the bar while a first tip is saved, or being
  // saved (lib/payments/pressAfterResult.ts), is not for the first tip's own
  // sending: the record that stands is its own.
  it.each([
    ['being saved, with no answer', { saving: 'request-1' }],
    ['saved', { saved: { endsAt: Date.now() + 60_000, path: '/a/b' } }],
  ])(
    'the ready tip is sent once, though its own record says that it was %s',
    async (_, more) => {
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
      const asks: LiveTipValue = {
        ...live(signedIn),
        mayTip: (at, stood) => mayBecomeTip('user-new', at, stood),
        endedUnder: (at, down, up) => endedUnderPress('user-new', at, down, up),
      }
      await act(async () => firstTipWriter.set(opening))
      localStorage.setItem(
        STARTED_KEY,
        JSON.stringify({
          ...{ id: opening.id, articleId: opening.articleId },
          ...{ at: Date.now(), user: 'user-new', ...more },
        })
      )
      render({ live: asks })
      await act(async () =>
        firstTipWriter.set({
          ...opening,
          phase: 'ready',
          pressedAt: Date.now(),
          priceUsd: 0.12,
          account: 'user-new',
        })
      )
      await flush()
      render({ live: { ...asks } })
      await flush()
      expect(vi.mocked(signedIn.tip)).toHaveBeenCalledTimes(1)
      paymentsStore.setSession(null)
      localStorage.clear()
    }
  )

  it('back on its article while the tip is ready, no line chosen yet: sent once, for its line', async () => {
    // The press was made on this page earlier (the parts remember its line).
    const parts = await import('@/components/read/firstTipParts')
    parts.pressedOn(LINE)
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
    await act(async () =>
      firstTipWriter.set({
        ...opening,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    render({ live: live(signedIn), passage: null })
    await flush()
    render({ live: live(signedIn), passage: null })
    await flush()
    expect({
      sent: (signedIn.tip as ReturnType<typeof vi.fn>).mock.calls.length,
      line: (signedIn.tip as ReturnType<typeof vi.fn>).mock.calls[0]?.[0],
      store: firstTip.get().phase,
    }).toMatchObject({ sent: 1, store: 'handed' })
    paymentsStore.setSession(null)
  })

  it('the first tip is for another article: when no bar takes it, this bar says so and names it', async () => {
    const elsewhere = {
      ...opening,
      articleId: 'a2',
      about: {
        amount: '$1',
        writer: 'Mara Ito',
        title: 'Field Notes',
      },
    }
    await act(async () => firstTipWriter.set(elsewhere))
    render()
    await flush()
    // Not this article's tip: the bar is not held for it.
    const held = locks.at(-1) ?? false
    await act(async () =>
      firstTipWriter.set({
        ...elsewhere,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    await flush()
    await act(async () => vi.advanceTimersByTime(30_000))
    await flush()
    expect({ held, text: dockText() }).toMatchObject({
      held: false,
      text: expect.stringContaining(
        'Your account is ready. Your first tip of $1 to Mara Ito for “Field Notes” was not sent.'
      ),
    })
  })
})

describe('an end with no article bar to say it', () => {
  const elsewhere = {
    ...opening,
    articleId: 'a2',
    about: {
      amount: '$1',
      writer: 'Mara Ito',
      title: 'Field Notes',
    },
  }
  const sentence =
    'Your account is ready. Your first tip of $1 to Mara Ito for “Field Notes” was not sent.'
  const toasts = () => toastStore.get().map((t) => t.title)
  const endReady = async () => {
    await act(async () =>
      firstTipWriter.set({
        ...elsewhere,
        phase: 'ready',
        pressedAt: Date.now(),
        priceUsd: 0.12,
        account: 'user-new',
      })
    )
    await act(async () => vi.advanceTimersByTime(30_000))
    await flush()
  }
  beforeEach(() => {
    for (const t of toastStore.get()) dismissToast(t.id)
    document.documentElement.removeAttribute('data-first-tip-end')
  })

  it('no bar at the end: one notice, then the next article bar says it once', async () => {
    await act(async () => firstTipWriter.set(elsewhere))
    // The reader is on a page with no article bar.
    await endReady()
    const notice = toastStore.get()
    render()
    await flush()
    const first = dockText().includes(sentence)
    act(() => root.unmount())
    root = createRoot(host)
    render()
    await flush()
    expect({
      notices: notice.map((t) => [t.title, t.description, t.action ?? null]),
      first,
      again: dockText().includes(sentence),
      marker: document.documentElement.hasAttribute('data-first-tip-end'),
    }).toEqual({
      // Short enough to read before it leaves; the bar says the rest.
      notices: [
        ['Your first tip of $1 was not sent.', 'Your account is ready.', null],
      ],
      first: true,
      again: false,
      marker: false,
    })
  })

  it('a bar listening at the end: it says the end, and no notice is raised', async () => {
    await act(async () => firstTipWriter.set(elsewhere))
    render()
    await flush()
    await endReady()
    expect({
      notices: toasts(),
      said: dockText().includes(sentence),
      marker: document.documentElement.hasAttribute('data-first-tip-end'),
    }).toEqual({ notices: [], said: true, marker: false })
  })

  it('at sign-out the end and its mark go: no bar says it after', async () => {
    await act(async () => firstTipWriter.set(elsewhere))
    await endReady()
    const marked = document.documentElement.hasAttribute('data-first-tip-end')
    // Sign-out sets the store idle (shell/signOut/newcomerClear.ts).
    await act(async () => firstTipWriter.set({ phase: 'idle' }))
    render()
    await flush()
    expect({
      marked,
      after: document.documentElement.hasAttribute('data-first-tip-end'),
      said: dockText().includes(sentence),
    }).toEqual({ marked: true, after: false, said: false })
  })

  it('another reader on this page is never told of the tip', async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    await act(async () => firstTipWriter.set(elsewhere))
    await endReady()
    // A sign-in as someone else (another tab).
    await act(async () => paymentsStore.setSession('user-other|s2'))
    render()
    await flush()
    expect({
      store: firstTip.get().phase,
      marker: document.documentElement.hasAttribute('data-first-tip-end'),
      said: dockText().includes(sentence),
    }).toEqual({ store: 'idle', marker: false, said: false })
    paymentsStore.setSession(null)
  })

  it('another reader not yet heard of by the store: the bar still says nothing', async () => {
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession('user-new|s1')
    await act(async () => firstTipWriter.set(elsewhere))
    await endReady()
    // The session changed with no word to the store's listeners.
    const real = paymentsStore.get()
    vi.spyOn(paymentsStore, 'get').mockReturnValue({
      ...real,
      session: 'user-other|s2',
    })
    render()
    await flush()
    expect(dockText().includes(sentence)).toBe(false)
    vi.mocked(paymentsStore.get).mockRestore()
    paymentsStore.setSession(null)
  })
})

describe("a newcomer's bar at rest", () => {
  const open = () =>
    host.querySelector('[data-dock]')!.hasAttribute('data-open')
  const restLink = () =>
    host.querySelector<HTMLAnchorElement>('.qt-read__rest a')!
  const scrollTo = (y: number) =>
    act(() => {
      Object.defineProperty(window, 'scrollY', { value: y, configurable: true })
      window.dispatchEvent(new Event('scroll'))
    })
  // What the browser shows as a keyboard's focus (happy-dom does not say).
  const realQuery = Element.prototype.querySelector
  const focusVisible = (shown: Element | null) =>
    vi.spyOn(Element.prototype, 'querySelector').mockImplementation(function (
      this: Element,
      selector: string
    ) {
      return selector === ':focus-visible'
        ? shown
        : realQuery.call(this, selector)
    })
  afterEach(() => {
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })

  it('rests with no line chosen, opens for a chosen line, and rests again when the line goes', () => {
    render({ passage: null })
    expect(open()).toBe(false)
    expect(host.querySelector('.qt-read__rest')!.textContent).toContain(
      'Tap a sentence to tip Tomás.'
    )
    expect(restLink().textContent).toBe('Tip the article')
    // The dock is told it is a bar that rests, at rest and open.
    expect(host.querySelector('[data-dock]')!.hasAttribute('data-rests')).toBe(
      true
    )
    render({ passage: LINE })
    expect(host.querySelector('[data-dock]')!.hasAttribute('data-rests')).toBe(
      true
    )
    expect(open()).toBe(true)
    render({ passage: null })
    expect(open()).toBe(false)
  })

  it('its own link goes to the sign-in page with no script, and with one opens the bar for the article; reading on rests it again', () => {
    render({ passage: null })
    // The server HTML's link works before the page scripts run.
    expect(restLink().getAttribute('href')).toBe(
      host.querySelector('.qt-read__signin')!.getAttribute('href')
    )
    expect(restLink().getAttribute('href')).toContain('returnTo=')
    const press = new MouseEvent('click', { bubbles: true, cancelable: true })
    act(() => void restLink().dispatchEvent(press))
    expect(press.defaultPrevented).toBe(true)
    expect(open()).toBe(true)
    // A small move is not reading on.
    scrollTo(REST_AFTER_PX - 1)
    expect(open()).toBe(true)
    scrollTo(REST_AFTER_PX)
    expect(open()).toBe(false)
  })

  it('a press with a modifier key is left to the browser: the link opens in its own tab', () => {
    render({ passage: null })
    const press = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      metaKey: true,
    })
    act(() => void restLink().dispatchEvent(press))
    expect(press.defaultPrevented).toBe(false)
    expect(open()).toBe(false)
  })

  it("focus the bar held when it went to rest goes to the row's own link, never to nothing", () => {
    render({ passage: null })
    act(() => restLink().click())
    const inBar = host.querySelector<HTMLElement>('.qt-read__signin')!
    // A press's focus: on a control of the bar, not shown as a keyboard's.
    inBar.focus()
    const visible = focusVisible(null)
    scrollTo(REST_AFTER_PX)
    visible.mockRestore()
    expect(open()).toBe(false)
    expect(document.activeElement).toBe(restLink())
  })

  it('Space on its own link opens the bar and does not scroll the page; other keys are left alone', () => {
    render({ passage: null })
    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    })
    act(() => void restLink().dispatchEvent(tab))
    expect(tab.defaultPrevented).toBe(false)
    expect(open()).toBe(false)
    const space = new KeyboardEvent('keydown', {
      key: ' ',
      bubbles: true,
      cancelable: true,
    })
    act(() => void restLink().dispatchEvent(space))
    expect(space.defaultPrevented).toBe(true)
    expect(open()).toBe(true)
  })

  it('while the account of a held session is still read, the dock is not told the bar rests; with no session held it is', () => {
    const rests = () =>
      host.querySelector('[data-dock]')!.hasAttribute('data-rests')
    reading.value = { auth: 'loading', available: null, status: 'loading' }
    // Not known yet who is here: no offer for a signed-out reader yet.
    const unknown = live(controller({ signedOut: null }))
    render({ passage: null, live: unknown })
    // No session held: it can rest.
    expect(rests()).toBe(true)
    act(() => root.unmount())
    root = createRoot(host)
    document.documentElement.setAttribute('data-session', 'held')
    try {
      render({ passage: null, live: unknown })
      expect(rests()).toBe(false)
      // Signed out after all: the bar is a newcomer's, and rests.
      reading.value = {
        auth: 'signed-out',
        available: null,
        status: 'signed-out',
      }
      render({ live: live(controller()) })
      expect(rests()).toBe(true)
    } finally {
      document.documentElement.removeAttribute('data-session')
    }
  })

  it('focus kept for a rest that did not come is not moved at a later rest', async () => {
    render({ passage: null })
    act(() => restLink().click())
    const inBar = host.querySelector<HTMLElement>('.qt-read__signin')!
    inBar.focus()
    // The bar closes for the scroll but does not rest: a line is chosen in
    // the same render.
    const visible = focusVisible(null)
    act(() => {
      Object.defineProperty(window, 'scrollY', {
        value: REST_AFTER_PX,
        configurable: true,
      })
      window.dispatchEvent(new Event('scroll'))
      root.render(createElement(TipBar, { ...props, passage: LINE }))
    })
    visible.mockRestore()
    props = { ...props, passage: LINE }
    expect(open()).toBe(true)
    // Focus elsewhere on the page, then the line goes: the bar rests, and
    // focus stays where the reader put it.
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    elsewhere.focus()
    render({ passage: null })
    expect(open()).toBe(false)
    expect(document.activeElement).toBe(elsewhere)
    elsewhere.remove()
  })

  it("a keyboard reader's focus in the bar keeps it open through a scroll", () => {
    render({ passage: null })
    act(() => restLink().click())
    const inBar = host.querySelector<HTMLElement>('.qt-read__signin')!
    inBar.focus()
    const visible = focusVisible(inBar)
    scrollTo(10 * REST_AFTER_PX)
    visible.mockRestore()
    expect(open()).toBe(true)
    expect(document.activeElement).toBe(inBar)
  })

  it('opened for a line, a scroll never rests it', () => {
    render({ passage: LINE })
    scrollTo(10 * REST_AFTER_PX)
    expect(open()).toBe(true)
  })

  it('a page that opens on a shared line starts open, until that line has been and gone', () => {
    render({ passage: null, startOpen: true })
    expect(open()).toBe(true)
    scrollTo(10 * REST_AFTER_PX)
    expect(open()).toBe(true)
    render({ passage: LINE })
    render({ passage: null })
    expect(open()).toBe(false)
  })

  it('a press under way keeps the bar open with no line', async () => {
    render({ passage: null })
    act(() => restLink().click())
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    scrollTo(10 * REST_AFTER_PX)
    expect(open()).toBe(true)
  })

  it("Keep and Share for the chosen line are in the bar's first row, never in the header", () => {
    // The header's place for them, as the article page draws it.
    const header = document.createElement('div')
    header.id = 'read-acts'
    document.body.append(header)
    try {
      render({ passage: LINE })
      const acts = host.querySelector(
        '[data-dock] .qt-read__top .qt-read__acts'
      )
      expect(acts).not.toBeNull()
      expect(acts!.querySelectorAll('button').length).toBeGreaterThanOrEqual(1)
      expect(header.childElementCount).toBe(0)
      render({ passage: null })
      expect(host.querySelector('[data-dock] .qt-read__acts')).toBeNull()
    } finally {
      header.remove()
    }
  })

  it('Keep and Share are away while a press is under way, with their room kept', async () => {
    render({ passage: LINE })
    const acts = () => host.querySelector('[data-dock] .qt-read__acts')
    expect(acts()!.hasAttribute('data-away')).toBe(false)
    await pressSignedOut()
    await act(async () => firstTipWriter.set(opening))
    await flush()
    expect(acts()).not.toBeNull()
    expect(acts()!.hasAttribute('data-away')).toBe(true)
  })
})

describe('the price on a signed-out button', () => {
  const URL = 'https://price.example.convex.cloud'
  const TERMS = {
    perTipCents: 500,
    minTipCents: 10,
    quickTipMaxCents: 500,
    defaultTipCents: 100,
    priceUsd: 0.1,
  }
  /** The page came with no price: the server had none in time. */
  const UNPRICED = { control: true, known: false, offer: null, picks: [] }
  const link = () =>
    host.querySelector<HTMLElement>(
      '[data-when="signed-out"] .qt-read__signin'
    )!
  const who = () => host.querySelector('.qt-read__who')!.textContent
  /** The money layer here, its engine with nothing said yet. */
  const waiting = () => live(shellController('read:x'))
  const priced = () =>
    live(
      controller({
        amount: null,
        amounts: [],
        unavailable: 'signed-out',
        signedOut: { signedOut: true, amount: money(100), amounts: [] },
      })
    )
  const unpriced = () =>
    live(
      controller({
        amount: null,
        amounts: [],
        unavailable: 'signed-out',
        signedOut: null,
      })
    )
  /** How often the terms were asked for, and what answers them. */
  let asked = 0
  let answer: () => Promise<unknown>
  let detach: () => void
  const passkey = { press: vi.fn(() => true), disarm: vi.fn() }
  beforeEach(() => {
    // Said by the cases before these.
    for (const toast of toastStore.get()) dismissToast(toast.id)
    asked = 0
    answer = async () => TERMS
    opened.intent = null
    router.push.mockClear()
    passkey.press.mockClear()
    arm.ready = passkey
    process.env.NEXT_PUBLIC_CONVEX_URL = URL
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { path } = JSON.parse(String(init.body)) as { path: string }
      if (url !== `${URL}/api/query` || path !== 'balance:publicTipTerms')
        return new Response(JSON.stringify({ status: 'success', value: null }))
      asked += 1
      const value = await answer()
      return new Response(JSON.stringify({ status: 'success', value }))
    })
    detach = paymentsStore.attachShell()
    paymentsStore.setAuth('signed-out')
  })
  afterEach(() => {
    act(() => {
      detach()
      paymentsStore.set({ engine: 'idle' })
      paymentsStore.setAuth('loading')
    })
    arm.ready = null
    delete process.env.NEXT_PUBLIC_CONVEX_URL
    vi.unstubAllGlobals()
  })
  /** What the button said at every draw of `run`. */
  const said = async (run: () => Promise<void>) => {
    const words = new Set<string>()
    commits.on = () => void (link() && words.add(link().textContent!.trim()))
    try {
      await run()
    } finally {
      commits.on = null
    }
    return [...words]
  }

  it.each<[string, ChosenLine | null, string]>([
    ['the whole article', null, 'Tip Tomás $1'],
    ['a chosen sentence', LINE, 'Tip this line $1'],
  ])(
    "%s: the server's price stands at every draw, until and after the engine answers",
    async (_, passage, words) => {
      const drawn = await said(async () => {
        render({ live: null, passage })
        await flush()
        // The bar's code is here before the shell's.
        detach()
        render({ live: waiting() })
        await flush()
        detach = paymentsStore.attachShell()
        render({ live: waiting() })
        await flush()
        paymentsStore.fail()
        render({ live: waiting() })
        await flush()
        render({ live: priced() })
        await flush()
      })
      expect(drawn).toEqual([words])
    }
  )

  it('no price from the server: the button states it once the engine has it', async () => {
    const drawn = await said(async () => {
      render({ firstPaint: UNPRICED as never, live: waiting() })
      await flush()
      render({ live: priced() })
      await flush()
    })
    expect(drawn).toEqual(['Tip this line', 'Tip this line $1'])
  })

  it("the engine says there is no price now: the server's goes", async () => {
    render({ live: waiting() })
    render({ live: unpriced() })
    await flush()
    expect(link().textContent!.trim()).toBe('Tip this line')
  })

  describe('pressed with no price anywhere', () => {
    /** How the button is drawn, and what it says to assistive technology. */
    const drawn = () => ({
      pressed: link().hasAttribute('data-opening'),
      busy: link().getAttribute('aria-busy') === 'true',
    })
    const ON = { pressed: true, busy: true }
    const OFF = { pressed: false, busy: false }
    /** The page as it stands, its code come, and the press. */
    const press = async (passage: ChosenLine | null = LINE) => {
      render({ firstPaint: UNPRICED as never, live: waiting(), passage })
      await flush()
      act(() => link().click())
      await flush()
    }
    const later = async (ms: number) => {
      await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
      await flush()
    }

    it.each<[string, ChosenLine | null]>([
      ['the whole article', null],
      ['a chosen sentence', LINE],
    ])(
      '%s: the sheet opens for it with the price asked for at the press, and no passkey before it',
      async (_, passage) => {
        await press(passage)
        expect(asked).toBe(1)
        expect(opened.calls).toBe(1)
        expect(opened.intent).toMatchObject({
          kind: 'tip',
          articleId: ARTICLE_ID,
          writer: 'Tomás Reyes',
          amount: { cents: 100, display: '$1.00', short: '$1' },
          passage: passage && { text: passage.text },
        })
        expect(passkey.press).not.toHaveBeenCalled()
        expect(router.push).not.toHaveBeenCalled()
        expect(drawn()).toEqual(OFF)
      }
    )

    it('while the price is on its way: pressed, said, and one press however often it is tapped', async () => {
      let come = (_terms: unknown) => {}
      answer = () => new Promise((done) => (come = done))
      await press()
      expect(drawn()).toEqual(ON)
      expect(who()).toBe('Getting ready. Press again to stop.')
      expect(locks.at(-1)).toBe(true)
      // The second and third tap of a quick reader.
      for (let tap = 0; tap < 2; tap++) {
        act(() => link().click())
        await flush()
        expect(drawn()).toEqual(ON)
      }
      expect(asked).toBe(1)
      await act(async () => come(TERMS))
      await flush()
      expect(opened.calls).toBe(1)
      expect(locks.at(-1)).toBe(false)
      expect(drawn()).toEqual(OFF)
    })

    it('the price comes to the button while a press waits: the next tap opens the sheet, and it opens once', async () => {
      let come = (_terms: unknown) => {}
      answer = () => new Promise((done) => (come = done))
      await press()
      render({ live: priced() })
      await later(500)
      expect(link().textContent!.trim()).toBe('Tip this line $1')
      act(() => link().click())
      await flush()
      expect(opened.calls).toBe(1)
      expect(passkey.press).not.toHaveBeenCalled()
      expect(who()).not.toBe('Getting ready. Press again to stop.')
      expect(drawn()).toEqual(OFF)
      // The first press's own price, late: the reader may have closed the
      // sheet by now.
      await act(async () => come(TERMS))
      await flush()
      expect(opened.calls).toBe(1)
      expect(router.push).not.toHaveBeenCalled()
    })

    it('the price comes and the sheet does not open: sign-in, with the tip at that price', async () => {
      opened.takes = false
      await press()
      expect(opened.calls).toBe(1)
      expect(signInOpened.intents).toMatchObject([
        { kind: 'tip', articleId: ARTICLE_ID, amount: { cents: 100 } },
      ])
      expect(drawn()).toEqual(OFF)
    })

    it('pressed again later: the wait ends, nothing was sent, and a late price opens nothing', async () => {
      let come = (_terms: unknown) => {}
      answer = () => new Promise((done) => (come = done))
      await press()
      await later(1_000)
      act(() => link().click())
      await flush()
      expect(who()).toBe('No account was made. Nothing was sent.')
      expect(drawn()).toEqual(OFF)
      await act(async () => come(TERMS))
      await flush()
      expect(opened.calls).toBe(0)
      expect(router.push).not.toHaveBeenCalled()
    })

    it.each<[string, () => Promise<unknown>]>([
      ['there is none', async () => null],
      ['none fits a tip', async () => ({ ...TERMS, perTipCents: 5 })],
      ['the question fails', () => Promise.reject(new TypeError('no network'))],
      ['no answer comes', () => new Promise(() => {})],
    ])(
      '%s: the bar says so, and the next press asks again',
      async (_, first) => {
        answer = first
        await press()
        await later(4_000)
        const words = 'There was no price yet. Nothing was sent.'
        expect(who()).toBe(words)
        expect(host.querySelector('.qt-read__said')!.textContent).toBe(words)
        expect(drawn()).toEqual(OFF)
        expect(opened.calls).toBe(0)
        expect(router.push).not.toHaveBeenCalled()
        answer = async () => TERMS
        act(() => link().click())
        await flush()
        expect(asked).toBe(2)
        expect(opened.calls).toBe(1)
      }
    )

    it('the page put away meanwhile: brought back, it opens nothing', async () => {
      let come = (_terms: unknown) => {}
      answer = () => new Promise((done) => (come = done))
      await press()
      act(() => void window.dispatchEvent(new Event('pagehide')))
      await act(async () => come(TERMS))
      await flush()
      expect(opened.calls).toBe(0)
      expect(router.push).not.toHaveBeenCalled()
      expect(link().hasAttribute('aria-busy')).toBe(false)
    })

    it('a sign-in read meanwhile: it says so, and opens nothing', async () => {
      let come = (_terms: unknown) => {}
      answer = () => new Promise((done) => (come = done))
      await press()
      const now = paymentsStore.get()
      vi.spyOn(paymentsStore, 'get').mockReturnValue({
        ...now,
        auth: 'signed-in',
      })
      await act(async () => come(TERMS))
      await flush()
      expect(opened.calls).toBe(0)
      expect(toastStore.get().map((toast) => toast.title)).toEqual([
        'You are already signed in. Nothing was sent.',
      ])
      act(() => toastStore.get().forEach((toast) => dismissToast(toast.id)))
    })

    it("the first tip's code does not come: the bar says nothing was sent, with no sign-in that has lost the tip", async () => {
      const kit = {
        useBar: (signedOut: boolean, chosen?: boolean) => {
          const bar = firstTipKit!.useBar(signedOut, chosen)
          return {
            ...bar,
            // As the kit answers a press whose code failed.
            open: (...args: Parameters<typeof bar.open>) => {
              args[4]()
              args[3]()
              return true
            },
          }
        },
      }
      render({ newcomerKit: kit })
      await press()
      expect(who()).toBe('There was no price yet. Nothing was sent.')
      expect(router.push).not.toHaveBeenCalled()
    })
  })

  it('a press that comes with the page, before the price: the sheet states it when it comes, and no passkey is asked for', async () => {
    const before = opened.calls
    let come: (terms: unknown) => void = () => {}
    answer = () => new Promise((done) => (come = done))
    render({ firstPaint: UNPRICED as never, live: waiting() })
    await flush()
    await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)))
    page.cameAt = performance.now() - 100
    try {
      act(() => link().click())
      await flush()
      expect(asked).toBe(1)
      expect(opened.calls - before).toBe(0)
      await act(async () => come(TERMS))
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)))
      await flush()
      expect({
        sheet: opened.calls - before,
        passkey: passkey.press.mock.calls.length,
      }).toEqual({ sheet: 1, passkey: 0 })
      expect(opened.intent).toMatchObject({ amount: { cents: 100 } })
    } finally {
      page.cameAt = -Infinity
    }
  })

  describe('that comes under a tap', () => {
    const at = (type: string, ms: number) => {
      const event = new MouseEvent(type, { bubbles: true, detail: 1 })
      Object.defineProperty(event, 'timeStamp', { value: ms })
      return event
    }
    it.each([
      ['a tap begun before it', -20, 'the sheet, which states it'],
      ['a tap soon after it', 300, 'the sheet, which states it'],
      ['a tap once it has stood', 1_200, 'the passkey'],
    ])('%s: %s ms after, %s', async (_, after, end) => {
      render({ firstPaint: UNPRICED as never, live: waiting() })
      await flush()
      await act(async () => void (await vi.advanceTimersByTimeAsync(3_000)))
      await flush()
      render({ live: priced() })
      const came = performance.now()
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_300)))
      await flush()
      expect(link().textContent!.trim()).toBe('Tip this line $1')
      act(() => void link().dispatchEvent(at('click', came + after)))
      await flush()
      expect({
        sheet: opened.calls,
        passkey: passkey.press.mock.calls.length,
      }).toEqual(
        end === 'the passkey'
          ? { sheet: 0, passkey: 1 }
          : { sheet: 1, passkey: 0 }
      )
    })
  })
})
