// @vitest-environment happy-dom
// What the bar gives the controller with a press (`TipController.tip`): when
// the finger or the key went down, as one moment on the wall clock and on
// the page's clock, and the reader's tip number as the page knew it then
// (`LiveTipValue.revision`). A press is sent with the number of its
// beginning, never with a later one, also where a busy page gets to the
// finger after a new number came, and it is as old as the older of the
// two clocks says. The controller and the number are stood in here, so that
// each case states exactly what the bar handed on; what the payments code
// does with it has its own cases.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/system/components/TipControl', async () => {
  const { createElement } = await import('react')
  return {
    TipControl: ({
      onTip,
      amount,
    }: {
      onTip: (amount: unknown) => void
      amount: unknown
    }) =>
      createElement(
        'button',
        { className: 'qt-tip__button', onClick: () => onTip(amount) },
        'Tip'
      ),
  }
})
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
// The page came up at 0 on its clock; each case presses after the time in
// which a press counts as one that came with the page.
vi.mock('@/components/read/pageShown', () => ({
  WITH_PAGE_MS: 1500,
  showingArticle: () => {},
  cameWithPage: (made: number) => made < 1500,
}))

import { TipBar } from '@/components/read/TipBar'
import { noKeep } from './lineActsFirst'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { paymentsStore } from '@/lib/payments/store'
import { heldWays } from '@/components/read/heldWays'
import {
  EARLY_TIP_DOWN_PROPERTY,
  EARLY_TIP_PROPERTY,
} from '@/shell/earlyTipShared'

const ARTICLE = {
  id: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345',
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
    signedOut: null,
    ...over,
  }
}
/** The reader's tip number as the page knows it (null: not read yet), and
 * since when, on the page's clock. */
const number = { value: null as string | null, since: 0 }
/** The page takes a number in, now. */
const learns = (value: string | null) => {
  number.value = value
  number.since = performance.now()
}
/** Who the session token names. */
const here = { pair: null as string | null }
const live = (tip: TipController): LiveTipValue => ({
  tip,
  balance: { status: 'ready', limits: null } as never,
  short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
  outcome: null,
  keyHold: 'unknown',
  keyCause: null,
  ways: heldWays,
  // As the payments code answers: the number the page took in before the
  // moment asked about; one that came at that moment or later is not it.
  revision: (at) => (number.since < at ? number.value : null),
})

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const button = () =>
  host.querySelector<HTMLElement>(
    '[data-when="held"] .qt-tip__button'
  ) as HTMLElement
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))
const said = () => host.querySelector('.qt-read__said')?.textContent ?? ''
const kept = () => host.querySelector('[data-taken]') !== null
/** The wall clock alone moves; the page's clock does not (the computer
 * slept, or its clock was set). */
const wallClock = (by: number) => vi.setSystemTime(Date.now() + by)
/** Both clocks now. */
const clocks = () => ({ at: Date.now(), steady: performance.now() })
const calls = (tip: TipController) => vi.mocked(tip.tip).mock.calls

type How = 'finger' | 'Space' | 'Enter'
const HOWS = ['finger', 'Space', 'Enter'] as const
/** A press begins: the finger or the key goes down. Enter presses as it
 * goes down. */
const goesDown = (how: How) =>
  act(() => {
    const on = button()
    if (how === 'finger')
      on.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      )
    else {
      on.dispatchEvent(
        new KeyboardEvent('keydown', {
          bubbles: true,
          key: how === 'Enter' ? 'Enter' : ' ',
        })
      )
      if (how === 'Enter') on.click()
    }
  })
/** It ends: the finger or Space comes up, with the click that makes. A
 * finger's click says that it is one (`detail`), as in a browser. Enter has
 * pressed already. */
const comesUp = (how: How) =>
  act(() => {
    const on = button()
    if (how === 'finger') {
      on.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
      )
      on.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })
      )
    } else if (how === 'Space') {
      on.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: ' ' }))
      on.click()
    } else
      on.dispatchEvent(
        new KeyboardEvent('keyup', { bubbles: true, key: 'Enter' })
      )
  })
/** The finger or Space goes down now; the page handles it `late` ms
 * later. `halfway` happens after half of that time. */
const goesDownLate = (
  late: number,
  how: 'finger' | 'Space' = 'finger',
  halfway?: () => void
) => {
  const event =
    how === 'finger'
      ? new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
      : new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
  wait(late / 2)
  halfway?.()
  wait(late / 2)
  act(() => void button().dispatchEvent(event))
}
/** The bar with the payments code here and its button ready, past every
 * hold on a button that has just come. */
const ready = (over: Partial<TipController> = {}) => {
  const tip = controller(over)
  render({ live: live(tip) })
  wait(3000)
  return tip
}
/** The payments code comes, or its button becomes ready: the bar hands a
 * kept press over. */
const handOver = (tip = controller()) => {
  render({ live: live(tip) })
  render({ live: live({ ...tip }) })
  return tip
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  // The wall clock and the page's clock, both moved by the test.
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
  })
  learns('a')
  here.pair = 'reader-1|session-1'
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() =>
    paymentsStore.setSession(here.pair)
  )
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  // The article's own page, opened a minute ago.
  window.history.replaceState(null, '', '/tomas/ledger')
  Object.defineProperty(performance, 'timeOrigin', {
    configurable: true,
    value: Date.now() - 60_000,
  })
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: null,
    keep: noKeep,
    onLockChange: () => {},
    onSent: () => {},
  }
  // Past the time in which a press counts as one that came with the page.
  wait(2500)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  const page = globalThis as Record<string, unknown>
  page[EARLY_TIP_PROPERTY] = null
  page[EARLY_TIP_DOWN_PROPERTY] = null
  act(() => paymentsStore.setSession(null))
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('new words at the same place', () => {
  const show = (text: string) => {
    const passage = {
      text,
      startOffset: 10,
      endOffset: 17,
      startContainerPath: 'text.10',
      endContainerPath: 'text.17',
      via: 'tap' as const,
      anchor: null,
    }
    const tip = controller({
      target: {
        kind: 'passage',
        articleId: 'k17a8bcd9efgh0jkmnpqrstvwxyz12345' as never,
        passage,
      },
    })
    render({ live: live(tip), passage })
    return tip
  }

  it.each(['finger', 'Space'] as const)(
    '%s held across an edit cannot tip the replacement, even after the hold',
    (how) => {
      const old = show('A line.')
      wait(3000)
      goesDown(how)
      wait(30)
      const current = show('A wish.')
      wait(1100)
      comesUp(how)
      expect(calls(old)).toHaveLength(0)
      expect(calls(current)).toHaveLength(0)
      wait(1100)
      goesDown(how)
      comesUp(how)
      expect(calls(current)).toHaveLength(1)
      expect(calls(old)).toHaveLength(0)
    }
  )

  it('holds an immediate click on changed words even at the same price', () => {
    const old = show('A line.')
    wait(3000)
    const current = show('A wish.')
    wait(80)
    goesDown('Enter')
    expect(calls(old)).toHaveLength(0)
    expect(calls(current)).toHaveLength(0)
    wait(1100)
    goesDown('Enter')
    expect(calls(current)).toHaveLength(1)
  })

  it('the same words drawn again leave the first press ready', () => {
    const old = show('A line.')
    wait(3000)
    const current = show('A line.')
    goesDown('finger')
    comesUp('finger')
    expect(calls(old)).toHaveLength(0)
    expect(calls(current)).toHaveLength(1)
  })
})

describe('a press on a ready button goes out with the time and the number of its beginning', () => {
  for (const how of HOWS)
    it(`${how}: one tip, with both clocks as it went down and the number the page knew then, also when the balance read brings another number before it comes up`, () => {
      const tip = ready()
      const down = clocks()
      goesDown(how)
      learns('b')
      wait(300)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [{ ...down, seenRevision: 'a', waited: false }],
      ])
    })

  for (const how of HOWS)
    it(`${how}: the number was not read as it went down and is read before it comes up: sent with none`, () => {
      learns(null)
      const tip = ready()
      const down = clocks()
      goesDown(how)
      learns('b')
      wait(300)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [{ ...down, seenRevision: null, waited: false }],
      ])
    })

  it('a click with no finger and no key before it (an assistive press): the number and both clocks of the click', () => {
    const tip = ready()
    wait(300)
    learns('b')
    wait(1)
    const click = clocks()
    act(() => button().click())
    expect(calls(tip)).toEqual([
      [{ ...click, seenRevision: 'b', waited: false }],
    ])
  })

  it('the next press has the number of its own beginning', () => {
    const tip = ready()
    goesDown('finger')
    wait(100)
    comesUp('finger')
    render({ live: live(tip) })
    wait(3000)
    learns('b')
    wait(1)
    const down = clocks()
    goesDown('finger')
    learns('c')
    wait(100)
    comesUp('finger')
    expect(calls(tip).map(([press]) => press)).toEqual([
      expect.objectContaining({ seenRevision: 'a' }),
      { ...down, seenRevision: 'b', waited: false },
    ])
  })
})

describe('a press is as old as the older of the two clocks says', () => {
  for (const how of ['finger', 'Space'] as const) {
    it(`${how}: the wall clock runs on ten minutes while the page’s clock stands, between down and up: the press is ten minutes old on both`, () => {
      const tip = ready()
      const down = clocks()
      goesDown(how)
      wallClock(600_000)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [
          {
            at: down.at,
            steady: performance.now() - 600_000,
            seenRevision: 'a',
            waited: false,
          },
        ],
      ])
      expect(Date.now() - calls(tip)[0]![0]!.at!).toBe(600_000)
    })

    it(`${how}: the wall clock is set back two hours between down and up: as old as the page’s clock says, on both`, () => {
      const tip = ready()
      const down = clocks()
      goesDown(how)
      wait(300)
      wallClock(-7_200_000)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [
          {
            at: Date.now() - 300,
            steady: down.steady,
            seenRevision: 'a',
            waited: false,
          },
        ],
      ])
    })

    it(`${how}: both clocks run for 300 ms: the same moment on both`, () => {
      const tip = ready()
      const down = clocks()
      goesDown(how)
      wait(300)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [{ ...down, seenRevision: 'a', waited: false }],
      ])
      expect(clocks()).toEqual({ at: down.at + 300, steady: down.steady + 300 })
    })
  }
})

describe('a busy page gets to the down late', () => {
  it('200 ms late: both clocks of the down itself, not of its handling', () => {
    const tip = ready()
    const down = clocks()
    goesDownLate(200)
    wait(100)
    comesUp('finger')
    expect(calls(tip)).toEqual([
      [{ ...down, seenRevision: 'a', waited: false }],
    ])
  })

  it('200 ms late, and the wall clock then runs on ten minutes: the press is as old as the down itself on the wall clock too', () => {
    const tip = ready()
    const down = clocks()
    goesDownLate(200)
    wallClock(600_000)
    comesUp('finger')
    expect(calls(tip)).toEqual([
      [
        {
          at: down.at,
          steady: performance.now() - 600_200,
          seenRevision: 'a',
          waited: false,
        },
      ],
    ])
  })
})

describe('a new number comes between the finger and the page’s handling of it', () => {
  for (const how of ['finger', 'Space'] as const) {
    it(`${how}, handled 200 ms late, the number came 100 ms after it went down: sent with none, that number was not under the press`, () => {
      const tip = ready()
      const down = clocks()
      goesDownLate(200, how, () => learns('b'))
      wait(100)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [{ ...down, seenRevision: null, waited: false }],
      ])
    })

    // A named limit: an event time more than 5 s back is not taken for the
    // press's own (`pressedAt`), so nobody knows when that finger went down.
    it(`${how}, handled 6 s late (longer than a press can have waited for a busy page): counted from its handling, with the number the page knows then`, () => {
      const tip = ready()
      goesDownLate(6000, how, () => learns('b'))
      const handled = clocks()
      wait(100)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [{ ...handled, seenRevision: 'b', waited: false }],
      ])
    })
  }

  it('the number came 1 ms before the finger: that number', () => {
    const tip = ready()
    learns('b')
    wait(1)
    const down = clocks()
    goesDown('finger')
    comesUp('finger')
    expect(calls(tip)).toEqual([
      [{ ...down, seenRevision: 'b', waited: false }],
    ])
  })

  it('the number came in the same millisecond as the finger: none', () => {
    const tip = ready()
    learns('b')
    const down = clocks()
    goesDown('finger')
    comesUp('finger')
    expect(calls(tip)).toEqual([
      [{ ...down, seenRevision: null, waited: false }],
    ])
  })

  it('a click with no finger and no key before it, handled 200 ms late, the number came in between: both clocks of the click as it was made, and no number', () => {
    const tip = ready()
    const made = clocks()
    const event = new MouseEvent('click', { bubbles: true, cancelable: true })
    wait(100)
    learns('b')
    wait(100)
    act(() => void button().dispatchEvent(event))
    expect(calls(tip)).toEqual([
      [{ ...made, seenRevision: null, waited: false }],
    ])
  })
})

describe('another reader is here before the press is sent', () => {
  for (const how of ['finger', 'Space'] as const)
    it(`${how}: between down and up on a ready button: nothing is sent`, () => {
      const tip = ready()
      goesDown(how)
      wait(300)
      here.pair = 'reader-2|session-2'
      comesUp(how)
      wait(10_000)
      expect(calls(tip)).toEqual([])
    })

  it('between a kept press and the payments code: nothing is sent', () => {
    render({ live: null })
    goesDown('finger')
    wait(100)
    comesUp('finger')
    expect(kept()).toBe(true)
    here.pair = 'reader-2|session-2'
    const tip = handOver()
    wait(10_000)
    expect(calls(tip)).toEqual([])
  })
})

describe('a press the bar keeps goes out as one that waited, with the time and the number of its beginning', () => {
  it('the payments code is not here at the press: sent with no number, though one is read by the hand-over', () => {
    learns(null)
    render({ live: null })
    const down = clocks()
    goesDown('finger')
    wait(100)
    comesUp('finger')
    expect(kept()).toBe(true)
    wait(400)
    learns('a')
    const tip = handOver()
    expect(calls(tip)).toEqual([
      [{ ...down, seenRevision: null, waited: true }],
    ])
  })

  for (const how of ['finger', 'Space'] as const)
    it(`${how}: the number is read but the button is not ready: sent with the number of its beginning, also when a later read brought another`, () => {
      const tip = ready({ ready: false })
      const down = clocks()
      goesDown(how)
      wait(100)
      comesUp(how)
      expect(kept()).toBe(true)
      expect(calls(tip)).toEqual([])
      learns('b')
      wait(400)
      const sends = handOver({ ...tip, ready: true })
      expect(calls(sends)).toEqual([
        [{ ...down, seenRevision: 'a', waited: true }],
      ])
    })

  it('the wall clock runs on while a kept press waits: the time of its beginning stands', () => {
    const tip = ready({ ready: false })
    const down = clocks()
    goesDown('finger')
    comesUp('finger')
    wallClock(2_000)
    const sends = handOver({ ...tip, ready: true })
    expect(calls(sends)).toEqual([
      [{ ...down, seenRevision: 'a', waited: true }],
    ])
  })
})

describe('a press from before the bar’s code has no number', () => {
  it('the shell’s script kept the whole press: sent as one that waited, with the script’s two times and no number', () => {
    const down = { at: Date.now() - 500, steady: performance.now() - 500 }
    ;(globalThis as Record<string, unknown>)[EARLY_TIP_PROPERTY] = {
      at: down.at,
      made: down.steady + 100,
      steady: down.steady,
      cents: 100,
      path: window.location.pathname,
    }
    render({ live: null })
    expect(kept()).toBe(true)
    const tip = handOver()
    expect(calls(tip)).toEqual([
      [{ ...down, seenRevision: null, waited: true }],
    ])
  })

  it('the script’s record has no time on the page’s clock for the down: sent with none', () => {
    const at = Date.now() - 500
    ;(globalThis as Record<string, unknown>)[EARLY_TIP_PROPERTY] = {
      at,
      made: performance.now() - 400,
      cents: 100,
      path: window.location.pathname,
    }
    render({ live: null })
    const tip = handOver()
    expect(calls(tip)).toEqual([
      [{ at, steady: null, seenRevision: null, waited: true }],
    ])
  })

  for (const how of ['finger', 'Space'] as const)
    it(`${how} went down on the server’s button and comes up on the bar’s ready one: the script’s two times, and no number though the page knows one at the click`, () => {
      const tip = ready()
      const down = clocks()
      ;(globalThis as Record<string, unknown>)[EARLY_TIP_DOWN_PROPERTY] = [
        button(),
        '',
        how === 'finger',
        down.at,
        down.steady,
      ]
      wait(300)
      comesUp(how)
      expect(calls(tip)).toEqual([
        [{ ...down, seenRevision: null, waited: false }],
      ])
      expect(said()).toBe('')
    })
})
