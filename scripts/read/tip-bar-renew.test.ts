// @vitest-environment happy-dom
// The real tip bar, first-tip kit, hand-off and key step, with the first-tip
// path on: a passkey account whose phone holds no live key for its practice
// money. A press that the practice money covers asks for this phone's key
// (no sheet), then sends that one tip at the price read at the press. Every
// other account keeps its own press.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
})
/** The page has been in front of the reader a while, but where a test reads
 * the page's own clock (`real`). */
const pageClock = vi.hoisted(() => ({ real: false }))
vi.mock('@/components/read/pageShown', async (importOriginal) => {
  const own =
    await importOriginal<typeof import('@/components/read/pageShown')>()
  return {
    ...own,
    cameWithPage: (madeAt: number) =>
      pageClock.real && own.cameWithPage(madeAt),
  }
})
/** What the key step is handed for a signed-in press, as the bar gives it.
 * The step itself runs as it is. */
const keyStepPress = vi.hoisted(() => ({ given: [] as unknown[] }))
vi.mock('@/components/read/signInPress', async (importOriginal) => {
  const own =
    await importOriginal<typeof import('@/components/read/signInPress')>()
  return {
    ...own,
    answerPress: (...given: Parameters<typeof own.answerPress>) => {
      keyStepPress.given.push(given[4])
      return own.answerPress(...given)
    },
  }
})
vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({
    push: vi.fn(),
    replace() {},
    prefetch() {},
    back() {},
  }),
}))
vi.mock('convex/react', () => ({
  useMutation: () => vi.fn(),
  useConvex: () => ({ query: vi.fn(async () => null) }),
  useQuery_experimental: () => ({ status: 'pending' }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
vi.mock('@/components/read/firstTipNote.css', () => ({}))
vi.mock('@/components/read/dockReceipt.css', () => ({}))
vi.mock('@/shell/Dock', async () => {
  const { createElement } = await import('react')
  return {
    Dock: ({ children }: { children: unknown }) =>
      createElement('div', { className: 'qt-dock' }, children as never),
  }
})
vi.mock('@/shell/balance', () => ({
  useBalanceReading: () => ({
    auth: 'signed-in',
    available: null,
    status: 'ready',
  }),
}))

import { TipBar } from '@/components/read/TipBar'
import { noKeep } from './lineActsFirst'
import { firstTipKit } from '@/components/read/firstTipKit'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import { devicePressOf } from '@/components/read/practicePress'
import { setUpOf } from '@/components/read/setUpWords'
import type { TipController } from '@/hooks/read/payments'
import {
  installNewcomerServices,
  type GiftKeyResult,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { resetKeyAsks } from '@/components/newcomer/practiceHere'
import { WITH_PAGE_MS } from '@/components/read/pageShown'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'
import { formatMoney } from '@/lib/payments/money'
import { createOutbox } from '@/lib/payments/outbox'
import { pageLoad } from '@/lib/payments/pageLoad'
import {
  endedUnderPress,
  forgetResults,
  mayBecomeTip,
} from '@/lib/payments/pressAfterResult'
import { paymentsStore, readerOf } from '@/lib/payments/store'
import { OUTBOX_KEY } from '@/lib/payments/storedTips'
import type { BalanceView, Money } from '@/lib/payments/types'
import { ADD_MONEY_LATER } from '@/lib/pocket/addMoneyWay'
import { FIRST_TIP_RECORD } from '@/shell/earlyTipShared'
import { FIRST_TIP_SHEET, firstTip, firstTipWriter } from '@/shell/firstTip'
import { RENEW_EVERY_MS, renewPracticeKeyQuietly } from '@/shell/firstTipBar'
import { hearSavedTip } from '@/shell/savedTip'
import { giftMark } from '@/components/newcomer/giftMark'
import { sheetStack } from '@/shell/sheetStack'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'
import { dismissToast, toastStore } from '@/system/toast'
import { EARLY_PRESS_LIMIT_MS } from '@/hooks/read/useEarlyPress'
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
const money = (cents: number): Money => ({
  cents,
  display: formatMoney(cents),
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
const READER = 'reader-1'
const PRESS_USD = 0.1234
/** What the bar's send gets after the key step: the price of the press, and
 * the press as one that waited, with no number of the reader's tips where
 * the page knew none. Its time is asked in each case. */
const KEY_STEP = {
  ...{ pressPriceUsd: PRESS_USD, steady: expect.any(Number) },
  ...{ seenRevision: null, waited: true },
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
    unavailable: 'device',
    signedOut: null,
    target: {
      kind: 'passage',
      articleId: ARTICLE_ID,
      passage: LINE,
    } as never,
    ...over,
  }
}

type Account = {
  passkey: boolean | null
  /** The kind still not known past its wait (`LiveTip`). */
  kindLate?: boolean
  practiceCents: number | null
  deviceKind?: BalanceView['deviceKind']
}
/** A passkey account with $3 of practice money and an ended key here. */
const RENEWING: Account = {
  passkey: true,
  practiceCents: 300,
  deviceKind: 'expired',
}
function live(
  tip: TipController,
  account: Account = RENEWING,
  keyHold: LiveTipValue['keyHold'] = 'unknown'
): LiveTipValue {
  const balance = {
    status: 'ready',
    limits: null,
    holds: 'practice',
    deviceKind: account.deviceKind ?? 'expired',
    available: money(account.practiceCents ?? 0),
    practiceLeft:
      account.practiceCents === null ? null : money(account.practiceCents),
    practice: {
      started: true,
      keyHere: false,
      grantsOn: true,
      grantWaiting: false,
    },
  } as unknown as BalanceView
  return {
    tip,
    balance,
    short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
    outcome: null,
    keyHold,
    keyCause: null,
    ways: heldWays,
    setUp: setUpOf(balance.deviceKind),
    devicePress: devicePressOf(balance, account.passkey, account.kindLate),
    load: pageLoad.mark,
  }
}

/** The server's answers to this phone's key requests, one per request,
 * each settled by the test. */
const keys = {
  asks: 0,
  answers: [] as ((answer: GiftKeyResult) => void)[],
  price: PRESS_USD as number | null,
}
/** This browser's key as the server reads it: held, and ended a minute
 * ago, so a quiet renewal asks to renew it. */
const ENDED = { held: true as const, endsAt: 0, leftMs: -60_000 }
const services = {
  account: () => READER,
  giftKey: async () => ENDED,
  notePress: async () => keys.price,
  registerGiftKey: () => {
    keys.asks += 1
    return new Promise<GiftKeyResult>((resolve) => keys.answers.push(resolve))
  },
} as unknown as NewcomerServices

/** Web Locks across tabs, in memory: a name another tab holds is `held`.
 * A request that may wait queues until the name is let go, or its signal
 * ends the wait. Every name asked for is noted, in order. */
const heldElsewhere = new Set<string>()
const held = new Set<string>()
const asked: string[] = []
const queued = new Map<string, (() => void)[]>()
const locks = {
  async request(
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown> | unknown
  ) {
    asked.push(name)
    if (held.has(name) || heldElsewhere.has(name)) {
      if (options.ifAvailable) return callback(null)
      await new Promise<void>((resolve, reject) => {
        const line = queued.get(name) ?? []
        line.push(resolve)
        queued.set(name, line)
        options.signal?.addEventListener('abort', () => {
          line.splice(line.indexOf(resolve), 1)
          reject(new DOMException('The wait ended.', 'AbortError'))
        })
      })
    }
    held.add(name)
    try {
      return await callback({ name })
    } finally {
      held.delete(name)
      queued.get(name)?.shift()?.()
    }
  },
}

/** Web Locks that grant only when the test lets them: the grant. */
const gateLocks = () => {
  const gate: { grant: (() => void) | null } = { grant: null }
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: {
      async request(
        name: string,
        options: { ifAvailable?: boolean; signal?: AbortSignal },
        callback: (lock: unknown) => Promise<unknown> | unknown
      ) {
        await new Promise<void>((resolve) => {
          gate.grant = resolve
        })
        return locks.request(name, options, callback)
      },
    },
    configurable: true,
  })
  return gate
}

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
let opened: { id: string; props: unknown }[] = []

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const flush = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) {
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(0)
    }
  })
const heldText = () =>
  (host.querySelector('[data-when="held"]')?.textContent ?? '').trim()
/** The visible tip button in the signed-in half, matched by its words. */
const button = (words: RegExp) =>
  [
    ...host.querySelectorAll<HTMLButtonElement>('[data-when="held"] button'),
  ].find((b) => words.test(b.textContent ?? ''))
const press = async (words: RegExp) => {
  const target = button(words)
  expect(target, host.innerHTML).toBeDefined()
  act(() => target!.click())
  await flush()
}
const answerKey = async (answer: GiftKeyResult) => {
  const next = keys.answers.shift()
  expect(next, 'no key request is waiting').toBeDefined()
  await act(async () => next!(answer))
  await flush()
}
/** The key is registered: the money layer reads this phone as ready. */
const deviceReady = async (tip: TipController) => {
  render({ live: live({ ...tip, unavailable: null }) })
  await flush()
}
const quickTipsOpened = () => opened.some((o) => o.id === 'quick-tips')
const toasts = () => toastStore.get().map((t) => t.title)

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  Object.defineProperty(globalThis.navigator, 'locks', {
    value: locks,
    configurable: true,
  })
  keys.asks = 0
  keys.answers = []
  keys.price = PRESS_USD
  held.clear()
  heldElsewhere.clear()
  asked.length = 0
  queued.clear()
  window.localStorage.clear()
  opened = []
  vi.spyOn(sheetStack, 'open').mockImplementation((id, sheetProps) => {
    opened.push({ id: id as string, props: sheetProps })
    return true
  })
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(`${READER}|s1`)
  installNewcomerServices(services)
  resetKeyAsks()
  firstTip.setEnabled(true)
  firstTipWriter.set({ phase: 'idle' })
  for (const toast of toastStore.get()) dismissToast(toast.id)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: live(controller()),
    passage: LINE,
    keep: noKeep,
    onLockChange: () => {},
    onHoldLine: () => {},
    onSent: () => {},
    newcomerKit: firstTipKit,
  }
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  // Any key request still open is answered, so no step outlives its test.
  for (const answer of keys.answers) answer({ ok: false, reason: 'network' })
  firstTipWriter.set({ phase: 'idle' })
  installNewcomerServices(null)
  paymentsStore.setSession(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('the set-up button of a passkey account whose practice money covers the press', () => {
  it('a key that ended: the tip words, no sheet, one key request, then this one tip at the price of the press', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    const words = button(/^Tip this line/)?.textContent
    const pressedAt = Date.now()
    await press(/^Tip this line/)
    const during = heldText()
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      words,
      during,
      quickTips: quickTipsOpened(),
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls,
    }).toEqual({
      words: 'Tip this line $1',
      during: expect.stringContaining('Sending'),
      quickTips: false,
      asks: 1,
      // With the time of the press, not of the key's answer: the signature
      // asks how old it is.
      tips: [[{ ...KEY_STEP, at: pressedAt }]],
    })
  })

  it.each([
    ['a new phone (no key here at all)', 'none'],
    ['every key of the balance turned off, from any device', 'revoked'],
  ] as const)(
    '%s: the same one press, one key request, one tip',
    async (_, deviceKind) => {
      const tip = controller()
      render({ live: live(tip, { ...RENEWING, deviceKind }) })
      await flush()
      await press(/^Tip this line \$1$/)
      await answerKey({ ok: true })
      render({
        live: live(
          { ...tip, unavailable: null },
          {
            ...RENEWING,
            deviceKind: 'ready',
          }
        ),
      })
      await flush()
      expect({ asks: keys.asks, tips: vi.mocked(tip.tip).mock.calls }).toEqual({
        asks: 1,
        tips: [[{ ...KEY_STEP, at: expect.any(Number) }]],
      })
    }
  )

  it('a price that moves while the key is asked for: the tip goes with the price of the press, never the new one', async () => {
    // The signer then judges the signature against the press price, and
    // refuses a move past its bounds before anything is signed
    // (scripts/payments/first-tip-engine-signer.test.ts).
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    keys.price = PRESS_USD * 3
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect(vi.mocked(tip.tip).mock.calls).toEqual([
      [{ ...KEY_STEP, at: expect.any(Number) }],
    ])
  })

  it('with no price known at the press, the tip is not sent: never at a later price', async () => {
    keys.price = null
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({ asks: keys.asks, tips: vi.mocked(tip.tip).mock.calls }).toEqual({
      asks: 1,
      tips: [],
    })
  })

  it('a double press, and a press before "Sending" shows: one key request, one tip, no sheet', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    const target = button(/^Tip this line/)!
    // Two taps before anything loaded, then one more once it has.
    act(() => {
      target.click()
      target.click()
    })
    await flush()
    button(/^Tip this line/)?.click()
    await flush()
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      // The same press: never told it was not sent.
      said: toasts(),
    }).toEqual({ asks: 1, tips: 1, sheets: [], said: [] })
  })

  it('a press while this tip settles sends nothing more', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    // The key request is still out: the bar holds the press ("Sending").
    button(/^Tip this line/)?.click()
    await flush()
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({ asks: 1, tips: 1 })
  })

  it('another tab of this browser is asking for the key: nothing is asked or sent here, no sheet, and the bar says not sent', async () => {
    heldElsewhere.add(`quilltip:practice-renewal:${READER}`)
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      said: toasts(),
      usable: Boolean(button(/^Tip this line \$1$/)),
    }).toEqual({
      asks: 0,
      tips: 0,
      sheets: [],
      said: ['Your tip was not sent.'],
      usable: true,
    })
  })

  it('the press holds its tab lock while its key step runs, and lets go when the step ends or the reader signs out', async () => {
    const name = `quilltip:practice-renewal:${READER}`
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    const during = held.has(name)
    await answerKey({ ok: false, reason: 'network' })
    const afterRefusal = held.has(name)
    await press(/^Tip this line/)
    const again = held.has(name)
    act(() => paymentsStore.setSession(null))
    await flush()
    expect({
      during,
      afterRefusal,
      again,
      afterSignOut: held.has(name),
    }).toEqual({
      during: true,
      afterRefusal: false,
      again: true,
      afterSignOut: false,
    })
  })

  it('no answer for the key: no tip, no sheet, and the button again; its next press asks again', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    await answerKey({ ok: false, reason: 'network' })
    const usable = Boolean(button(/^Tip this line \$1$/))
    await press(/^Tip this line \$1$/)
    expect({
      usable,
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
    }).toEqual({ usable: true, asks: 2, tips: 0, sheets: [] })
  })

  it.each([
    ['past the renewal window', 'expired'],
    ['turned off, and no sign-in here of a moment ago', 'revoked'],
  ] as const)(
    '%s: the first-tip sheet asks to confirm it is you, and no tip is sent',
    async (_, deviceKind) => {
      const tip = controller()
      render({ live: live(tip, { ...RENEWING, deviceKind }) })
      await flush()
      await press(/^Tip this line/)
      await answerKey({ ok: false, reason: 'sign-in-again' })
      expect({
        sheets: opened.map((o) => ({
          id: o.id,
          refused: (o.props as { refused?: string }).refused,
        })),
        tips: vi.mocked(tip.tip).mock.calls.length,
        usable: Boolean(button(/^Tip this line \$1$/)),
      }).toEqual({
        sheets: [{ id: FIRST_TIP_SHEET, refused: 'sign-in-again' }],
        tips: 0,
        usable: true,
      })
    }
  )

  it('a press made before the money layer loaded is taken by the key step, never the set-up', async () => {
    render({ live: null })
    await flush()
    const early = host.querySelector<HTMLButtonElement>(
      '[data-when="held"] button.qt-tip__button'
    )
    expect(early, host.innerHTML).not.toBeNull()
    act(() => early!.click())
    await flush()
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      quickTips: quickTipsOpened(),
    }).toEqual({ asks: 1, tips: 1, quickTips: false })
  })

  it('a press that waited for the key check is taken by the key step once it answers', async () => {
    const tip = controller()
    render({ live: live(tip, RENEWING, 'checking') })
    await flush()
    await press(/^(Tip this line|Renew to tip)/)
    render({ live: live(tip, RENEWING, 'unknown') })
    await flush()
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      quickTips: quickTipsOpened(),
    }).toEqual({ asks: 1, tips: 1, quickTips: false })
  })
})

describe('every other account keeps its own press', () => {
  it('practice money that does not cover the press: the add-money line in the button’s place, no key request, no wallet sheet', async () => {
    render({ live: live(controller(), { ...RENEWING, practiceCents: 50 }) })
    await flush()
    expect({
      held: heldText(),
      buttons: host.querySelectorAll('[data-when="held"] button').length,
      asks: keys.asks,
    }).toEqual({ held: ADD_MONEY_LATER, buttons: 0, asks: 0 })
  })

  it('practice money not known covers nothing: the line, no key request', async () => {
    render({ live: live(controller(), { ...RENEWING, practiceCents: null }) })
    await flush()
    expect({ held: heldText(), asks: keys.asks }).toEqual({
      // The figure reads $0 here: the dock's line says the money is spent.
      held: `Your practice money is spent. ${ADD_MONEY_LATER}`,
      asks: 0,
    })
  })

  it('a wallet account whose approval ended: "Renew to tip", and the quick-tips sheet to renew, as before', async () => {
    const tip = controller()
    render({ live: live(tip, { ...RENEWING, passkey: false }) })
    await flush()
    await press(/^Renew to tip \$1$/)
    expect({
      sheets: opened,
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({
      sheets: [
        { id: 'quick-tips', props: { need: money(100), verb: 'renew' } },
      ],
      asks: 0,
      tips: 0,
    })
  })

  it('a wallet account whose key here was turned off: "Set up to tip", and the quick-tips sheet to set it up, as before', async () => {
    const tip = controller()
    render({
      live: live(tip, { ...RENEWING, passkey: false, deviceKind: 'revoked' }),
    })
    await flush()
    await press(/^Set up to tip \$1$/)
    expect({
      sheets: opened,
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({
      sheets: [
        { id: 'quick-tips', props: { need: money(100), verb: 'set-up' } },
      ],
      asks: 0,
      tips: 0,
    })
  })

  it('tipping paused: no set-up button, and no key request', async () => {
    render({
      live: live(controller({ unavailable: 'settlement-off' })),
    })
    await flush()
    for (const b of host.querySelectorAll<HTMLButtonElement>(
      '[data-when="held"] button'
    ))
      act(() => b.click())
    await flush()
    expect({
      setUp: Boolean(button(/^(Tip this line|Renew to tip|Set up to tip)/)),
      asks: keys.asks,
    }).toEqual({ setUp: false, asks: 0 })
  })
})

/** Another line of the same article. */
const OTHER: ChosenLine = {
  ...LINE,
  text: 'Another line.',
  startOffset: 40,
  endOffset: 53,
  startContainerPath: 'text.40',
  endContainerPath: 'text.53',
} as ChosenLine
/** The words the bar says, once, for a press that was not sent. */
const said = () =>
  (host.querySelector('.qt-read__said')?.textContent ?? '').trim()
/** The first paint's own button, before the money layer loads. */
const firstPaintPress = async () => {
  const early = host.querySelector<HTMLButtonElement>(
    '[data-when="held"] button.qt-tip__button'
  )
  expect(early, host.innerHTML).not.toBeNull()
  act(() => early!.click())
  await flush()
}

describe('a press that waited sends only what its button stated', () => {
  it('pressed at $1 before the money layer loaded, which then offers $0.25: no key request, no tip, and the bar says nothing was sent', async () => {
    render({ live: null })
    await flush()
    await firstPaintPress()
    const tip = controller({ amount: money(25), amounts: [money(25)] })
    render({ live: live(tip) })
    await flush()
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      said: said(),
    }).toEqual({
      asks: 0,
      tips: 0,
      sheets: [],
      said: 'Nothing was sent. Tap to tip again.',
    })
  })

  it('pressed at $1 before the money layer loaded, which then offers $0.25 while the key check runs: after its answer, no key request, no tip, and the bar says nothing was sent', async () => {
    render({ live: null })
    await flush()
    await firstPaintPress()
    const tip = controller({ amount: money(25), amounts: [money(25)] })
    render({ live: live(tip, RENEWING, 'checking') })
    await flush()
    render({ live: live(tip, RENEWING, 'unknown') })
    await flush()
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      said: said(),
    }).toEqual({
      asks: 0,
      tips: 0,
      sheets: [],
      said: 'Nothing was sent. Tap to tip again.',
    })
  })

  // The limit of the reader's money falls while a press for $2 waits: the
  // button would say $1 now. That press is for no amount it stated.
  const TWO = {
    ...FIRST,
    offer: {
      amount: { cents: 200, display: '$2.00' },
      short: { cents: 200, display: '$2' },
    },
  }
  const ONLY_ONE = { amount: money(100), amounts: [money(100)] }
  /** After a press that was not sent: the next press on the button, a
   * second later, is one tip of what the button states, by the key step,
   * with the time of that press and not of the dropped one. */
  const freshPress = async (tip: TipController) => {
    const words = button(/^Nothing sent/)?.textContent
    await act(
      async () => void (await vi.advanceTimersByTimeAsync(SELF_CLOSE_HOLD_MS))
    )
    await flush()
    const pressedAt = Date.now()
    await press(/^Nothing sent/)
    await answerKey({ ok: true })
    await deviceReady(tip)
    return {
      words,
      asks: keys.asks,
      tips: vi
        .mocked(tip.tip)
        .mock.calls.map(([how]) => ({ ...how, at: how?.at === pressedAt })),
      amount: tip.amount?.cents,
    }
  }
  const ONE_TIP_OF_ONE = {
    words: 'Nothing sent. Tap to tip $1',
    asks: 1,
    tips: [{ ...KEY_STEP, at: true }],
    amount: 100,
  }

  it('pressed at $2 before the money layer loaded, whose limit then leaves $1: no key request, no tip, the bar says nothing was sent, and the next press is one tip of the $1 it shows', async () => {
    render({ live: null, firstPaint: TWO as never })
    await flush()
    expect(
      host.querySelector('[data-when="held"] button.qt-tip__button')
        ?.textContent
    ).toBe('Tip this line $2')
    await firstPaintPress()
    const tip = controller(ONLY_ONE)
    render({ live: live(tip) })
    await flush()
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      said: said(),
    }).toEqual({
      asks: 0,
      tips: 0,
      sheets: [],
      said: 'Nothing was sent. Tap to tip again.',
    })
    expect(await freshPress(tip)).toEqual(ONE_TIP_OF_ONE)
  })

  it('pressed at $2 while the key check runs, with a limit that leaves $1 by its answer: no key request, no tip, the bar says nothing was sent, and the next press is one tip of the $1 it shows', async () => {
    const two = controller({ amount: money(200) })
    render({ live: live(two, RENEWING, 'checking') })
    await flush()
    await press(/^(Tip this line|Renew to tip) \$2$/)
    const tip = controller(ONLY_ONE)
    render({ live: live(tip, RENEWING, 'checking') })
    await flush()
    render({ live: live(tip, RENEWING, 'unknown') })
    await flush()
    expect({
      asks: keys.asks,
      tips:
        vi.mocked(two.tip).mock.calls.length +
        vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      said: said(),
    }).toEqual({
      asks: 0,
      tips: 0,
      sheets: [],
      said: 'Nothing was sent. Tap to tip again.',
    })
    expect(await freshPress(tip)).toEqual(ONE_TIP_OF_ONE)
  })

  it('pressed on one line while the key check runs, with another line chosen by its answer: no key request, no tip on either line', async () => {
    const tip = controller()
    render({ live: live(tip, RENEWING, 'checking') })
    await flush()
    await press(/^Tip this line/)
    const onOther = controller({
      target: {
        kind: 'passage',
        articleId: ARTICLE_ID,
        passage: OTHER,
      } as never,
    })
    render({ passage: OTHER, live: live(onOther, RENEWING, 'checking') })
    await flush()
    render({ passage: OTHER, live: live(onOther, RENEWING, 'unknown') })
    await flush()
    expect({
      asks: keys.asks,
      tips:
        vi.mocked(tip.tip).mock.calls.length +
        vi.mocked(onOther.tip).mock.calls.length,
      said: said(),
    }).toEqual({
      asks: 0,
      tips: 0,
      said: 'Nothing was sent. Tap to tip again.',
    })
  })

  it('an article tip pressed on the first paint never becomes a line tip when a line is chosen before the hand-over', async () => {
    render({ live: null, passage: null })
    await flush()
    await firstPaintPress()
    const tip = controller()
    render({ passage: LINE, live: live(tip) })
    await flush()
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      said: said(),
    }).toEqual({
      asks: 0,
      tips: 0,
      said: 'Nothing was sent. Tap to tip again.',
    })
  })
})

describe('the way to more practice money, on a phone that is not set up', () => {
  const SPENT = { ...RENEWING, practiceCents: 0 }
  const GET = /^Get practice money/
  const ask = vi.fn()
  /** The live layer with the server's offer of more. */
  const offered = (
    tip: TipController,
    keyHold: LiveTipValue['keyHold'] = 'yes'
  ): LiveTipValue => ({
    ...live(tip, SPENT, keyHold),
    addMoney: {
      refill: { state: 'offer', fine: ADD_MONEY_LATER, onPress: ask },
    },
  })

  it.each([
    ['at once', []],
    ['after the key is read again', [{ unavailable: 'device-checking' }]],
    ['after a moment with no price', [{ unavailable: null, blocked: 'price' }]],
  ] as [string, Partial<TipController>[]][])(
    'money that lands %s: a tap meant for what stood there asks for no key and sends nothing; after that moment one does',
    async (_, between) => {
      ask.mockClear()
      const tip = controller()
      render({ live: offered(tip) })
      await flush()
      expect(button(GET)).toBeDefined()
      for (const over of between) {
        render({ live: live({ ...tip, ...over }) })
        await flush()
      }
      render({ live: live(tip) })
      await flush()
      await press(/^Tip this line/)
      const early = { asks: keys.asks, sheet: quickTipsOpened() }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SELF_CLOSE_HOLD_MS)
      })
      await press(/^Tip this line/)
      expect({
        early,
        late: keys.asks,
        refills: ask.mock.calls.length,
      }).toEqual({ early: { asks: 0, sheet: false }, late: 1, refills: 0 })
    }
  )

  it('a browser that cannot keep a key is not offered it: the line alone', async () => {
    render({ live: offered(controller(), 'no') })
    await flush()
    expect({ get: button(GET), held: heldText() }).toEqual({
      get: undefined,
      held: `Your practice money is spent. ${ADD_MONEY_LATER}`,
    })
    render({ live: offered(controller(), 'yes') })
    await flush()
    expect(button(GET)).toBeDefined()
  })
})

describe('a passkey account before its kind is known', () => {
  it('no set-up button and no wallet sheet: an empty busy line, then the tip once the kind is known', async () => {
    const tip = controller()
    render({ live: live(tip, { ...RENEWING, passkey: null }) })
    await flush()
    const before = {
      buttons: host.querySelectorAll('[data-when="held"] button').length,
      busy:
        host
          .querySelector('[data-when="held"] .qt-read__dock-line')
          ?.getAttribute('aria-busy') ?? null,
      words: heldText(),
    }
    render({ live: live(tip, RENEWING) })
    await flush()
    await press(/^Tip this line \$1$/)
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      before,
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      quickTips: quickTipsOpened(),
    }).toEqual({
      before: { buttons: 0, busy: 'true', words: '' },
      asks: 1,
      tips: 1,
      quickTips: false,
    })
  })

  it('a press made before the money layer loaded waits for the kind, then goes through the key step, never the wallet sheet', async () => {
    render({ live: null })
    await flush()
    await firstPaintPress()
    const tip = controller()
    render({ live: live(tip, { ...RENEWING, passkey: null }) })
    await flush()
    const waiting = { asks: keys.asks, sheets: opened.map((o) => o.id) }
    render({ live: live(tip, RENEWING) })
    await flush()
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      waiting,
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      quickTips: quickTipsOpened(),
    }).toEqual({
      waiting: { asks: 0, sheets: [] },
      asks: 1,
      tips: 1,
      quickTips: false,
    })
  })
})

describe('a press and the quiet renewal keep out each other', () => {
  /** A quiet renewal in this tab, each one later than the last. */
  let at = 0
  const renewQuietly = async () => {
    at += 2 * RENEW_EVERY_MS
    renewPracticeKeyQuietly(Date.now() + at)
    await flush()
  }
  /** The lock names a step took, run once with nothing held. */
  const namesOf = async (run: () => Promise<void>) => {
    const from = asked.length
    await run()
    return asked.slice(from)
  }
  /** The one lock name a step took. */
  const onlyName = (names: string[]) => {
    expect(names.length).toBe(1)
    return names[0] ?? ''
  }

  it('the lock a quiet renewal takes, held by another tab: a press here asks for nothing, sends nothing, and says not sent', async () => {
    // A renewal for a reader whose key this browser never had asks
    // nothing; its lock is all it takes.
    const names = await namesOf(renewQuietly)
    const name = onlyName(names)
    heldElsewhere.add(name)
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      said: toasts(),
    }).toEqual({ asks: 0, tips: 0, said: ['Your tip was not sent.'] })
  })

  it('the lock a press takes, held by another tab: a quiet renewal here asks for nothing and shows nothing; let go, the next one asks', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    const names = await namesOf(() => press(/^Tip this line/))
    await answerKey({ ok: false, reason: 'network' })
    for (const toast of toastStore.get()) dismissToast(toast.id)
    const name = onlyName(names)
    giftMark.set(READER)
    heldElsewhere.add(name)
    await renewQuietly()
    const whileHeld = { asks: keys.asks, said: toasts(), sheets: opened.length }
    heldElsewhere.delete(name)
    await renewQuietly()
    expect({ whileHeld, after: keys.asks }).toEqual({
      whileHeld: { asks: 1, said: [], sheets: 0 },
      after: 2,
    })
  })

  it("this tab's own quiet renewal under way: a press here takes its key (one request), sends this one tip, and waits in line for the lock", async () => {
    giftMark.set(READER)
    await renewQuietly()
    expect(keys.asks).toBe(1)
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    const name = `quilltip:practice-renewal:${READER}`
    // The renewal holds the lock; the press waits in line to hold it next.
    const during = { held: held.has(name), waiting: queued.get(name)?.length }
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
      said: toasts(),
      during,
      after: held.has(name),
    }).toEqual({
      asks: 1,
      tips: 1,
      said: [],
      during: { held: true, waiting: 1 },
      after: false,
    })
  })
})

describe('the reader who pressed, and the words at the end', () => {
  const MISSED = 'Nothing was sent. Tap to tip again.'
  const line = () =>
    host.querySelector('[data-when="held"] .qt-read__dock-line')
  /** A press past the early limit while the account's kind is not known
   * (a line in the button's place): missed. */
  const missedOnALine = async (tip: TipController) => {
    render({ live: null })
    await flush()
    await firstPaintPress()
    render({ live: live(tip, { ...RENEWING, passkey: null }) })
    await flush()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EARLY_PRESS_LIMIT_MS + 100)
    })
    await flush()
  }

  it('another reader signs in while the key step’s code loads: no key request for them, no tip, and the bar says nothing was sent', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    const target = button(/^Tip this line/)
    expect(target, host.innerHTML).toBeDefined()
    act(() => target!.click())
    act(() => paymentsStore.setSession('reader-2|s9'))
    await flush()
    expect({
      asks: keys.asks,
      phase: firstTip.get().phase,
      tips: vi.mocked(tip.tip).mock.calls.length,
      sheets: opened.map((o) => o.id),
      said: said(),
    }).toEqual({ asks: 0, phase: 'idle', tips: 0, sheets: [], said: MISSED })
  })

  it('another reader signs in while the press waits for its lock: the step starts for no one, and the bar says nothing was sent', async () => {
    const gate = gateLocks()
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    const waiting = { asks: keys.asks, granted: gate.grant !== null }
    act(() => paymentsStore.setSession('reader-2|s9'))
    await act(async () => gate.grant?.())
    await flush()
    expect({
      waiting,
      asks: keys.asks,
      phase: firstTip.get().phase,
      tips: vi.mocked(tip.tip).mock.calls.length,
      said: said(),
      toasts: toasts(),
    }).toEqual({
      waiting: { asks: 0, granted: true },
      asks: 0,
      phase: 'idle',
      tips: 0,
      said: MISSED,
      toasts: [],
    })
  })

  it('the account’s kind never comes: no "tap again" with no button, then the plain unavailable line; the kind known, the button, and then the miss is said', async () => {
    render({ live: null })
    await flush()
    await firstPaintPress()
    const tip = controller()
    render({ live: live(tip, { ...RENEWING, passkey: null }) })
    await flush()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EARLY_PRESS_LIMIT_MS + 100)
    })
    await flush()
    const pastLimit = {
      said: said(),
      buttons: host.querySelectorAll('[data-when="held"] button').length,
    }
    render({ live: live(tip, { ...RENEWING, passkey: null, kindLate: true }) })
    await flush()
    const late = {
      words: heldText(),
      busy: line()?.getAttribute('aria-busy') ?? null,
      buttons: host.querySelectorAll('[data-when="held"] button').length,
    }
    render({ live: live(tip, RENEWING) })
    await flush()
    expect({
      pastLimit,
      late,
      said: said(),
      button: Boolean(button(/^Nothing sent\. Tap to tip \$1$/)),
      asks: keys.asks,
      sheets: opened.map((o) => o.id),
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({
      pastLimit: { said: '', buttons: 0 },
      late: {
        words: 'Tipping is not available now',
        busy: 'false',
        buttons: 0,
      },
      // Said once a button can take the next tap.
      said: MISSED,
      button: true,
      asks: 0,
      sheets: [],
      tips: 0,
    })
  })

  it('no answer for the key: the bar says nothing was sent, and the button is back', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    await answerKey({ ok: false, reason: 'network' })
    expect({
      said: said(),
      usable: Boolean(button(/^Tip this line \$1$/)),
      sheets: opened.map((o) => o.id),
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({ said: MISSED, usable: true, sheets: [], tips: 0 })
  })

  it('the same reader with a new sign-in while the press waits for its lock: the step starts for no one', async () => {
    const gate = gateLocks()
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    await press(/^Tip this line/)
    // The reader half is the same; the sign-in is not.
    act(() => paymentsStore.setSession(`${READER}|s2`))
    await act(async () => gate.grant?.())
    await flush()
    expect({
      asks: keys.asks,
      phase: firstTip.get().phase,
      tips: vi.mocked(tip.tip).mock.calls.length,
      said: said(),
    }).toEqual({ asks: 0, phase: 'idle', tips: 0, said: MISSED })
  })

  it('a tap from a draw made before a sign-out elsewhere: the step starts for no one, and the bar says so at once', async () => {
    const tip = controller()
    render({ live: live(tip) })
    await flush()
    act(() => paymentsStore.setSession(null))
    await flush()
    await press(/^Tip this line/)
    expect({
      asks: keys.asks,
      phase: firstTip.get().phase,
      tips: vi.mocked(tip.tip).mock.calls.length,
      said: said(),
    }).toEqual({ asks: 0, phase: 'idle', tips: 0, said: MISSED })
  })

  it('a missed press, then a press that goes: "not sent" is not said while it sends, nor after Sent', async () => {
    const tip = controller()
    await missedOnALine(tip)
    render({ live: live(tip, RENEWING) })
    await flush()
    const before = said()
    // "Nothing sent" came by itself when the money layer loaded, so the
    // button takes no press for a second. The button says it too.
    await act(
      async () => void (await vi.advanceTimersByTimeAsync(SELF_CLOSE_HOLD_MS))
    )
    await flush()
    await press(/^Nothing sent\. Tap to tip \$1$/)
    const sending = said()
    await answerKey({ ok: true })
    await deviceReady(tip)
    const withSent = (state: TipController['state']) => ({
      ...live({ ...tip, unavailable: null, state }),
      sent: (amount: Money, name: string) =>
        `Sent ${amount.display}. You tipped ${name}.`,
    })
    render({
      live: withSent({
        phase: 'sent',
        requestId: 'sent-1',
        amount: money(100),
      }),
    })
    await flush()
    await act(async () => void (await vi.advanceTimersByTimeAsync(450)))
    await flush()
    // Said by its receipt's title, which takes focus.
    const sent = document.activeElement?.textContent
    render({ live: withSent({ phase: 'idle' }) })
    await flush()
    expect({
      before,
      sending,
      sent,
      after: said(),
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({
      before: MISSED,
      sending: '',
      sent: 'Sent $1 to Tomás Reyes',
      after: 'Your practice money is ready to tip on this phone.',
      tips: 1,
    })
  })

  it("one reader's missed press is never said to another who signs in", async () => {
    const tip = controller()
    await missedOnALine(tip)
    act(() => paymentsStore.setSession('reader-2|s9'))
    render({ live: live(tip, RENEWING) })
    await flush()
    expect({
      said: said(),
      button: Boolean(button(/^Tip this line \$1$/)),
    }).toEqual({ said: '', button: true })
  })

  it("one reader's press still waiting when another signs in: dropped, never said to them, nothing asked", async () => {
    const tip = controller()
    render({ live: null })
    await flush()
    await firstPaintPress()
    render({ live: live(tip, { ...RENEWING, passkey: null }) })
    await flush()
    act(() => paymentsStore.setSession('reader-2|s9'))
    await flush()
    render({ live: live(tip, RENEWING) })
    await flush()
    expect({
      said: said(),
      button: Boolean(button(/^Tip this line \$1$/)),
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({ said: '', button: true, asks: 0, tips: 0 })
  })
})

/** The device's button sends with no sheet and no passkey before it, so a
 * press on it is held to what the usual button's is held to. */
describe('a press on it that was not meant for this page', () => {
  const NOT_SENT = /^Nothing sent\. Tap to tip \$1$/
  const SAID = 'Nothing was sent. Tap to tip again.'
  const wait = async (ms: number) => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await flush()
  }
  /** What came of the presses so far: key requests, tips, sheets. */
  const came = (tip: TipController) => ({
    asks: keys.asks,
    tips: vi.mocked(tip.tip).mock.calls.length,
    sheets: opened.length,
  })
  const NOTHING = { asks: 0, tips: 0, sheets: 0 }
  const ONE_TIP = { asks: 1, tips: 1, sheets: 0 }
  /** It says so in sight, for a screen reader, and takes the next press. */
  const refused = (tip: TipController) => {
    expect(came(tip)).toEqual(NOTHING)
    expect(button(NOT_SENT), host.innerHTML).toBeDefined()
    expect(said()).toBe(SAID)
    expect(heldText()).not.toContain('Sending')
  }
  /** The press under way ends as one tip. */
  const sends = async (tip: TipController) => {
    expect(heldText()).toContain('Sending')
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect(came(tip)).toEqual(ONE_TIP)
  }
  const nextPressSends = async (tip: TipController) => {
    await press(NOT_SENT)
    await sends(tip)
  }

  const event = (type: string) =>
    Object.assign(new Event(type), { persisted: true })

  describe('made in the first moments of the page', () => {
    beforeEach(() => void (pageClock.real = true))
    afterEach(() => void (pageClock.real = false))
    /** Pressed `ms` after the page came up; the bar's code loads at once. */
    const pressAt = async (ms: number, target: () => HTMLElement) => {
      await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
      act(() => target().click())
      await flush()
    }
    const SOON = [0, 250, WITH_PAGE_MS - 1]

    it.each(SOON)('%s ms: nothing is asked or sent', async (ms) => {
      const tip = controller()
      render({ live: live(tip) })
      await pressAt(ms, () => button(/^Tip this line \$1$/)!)
      refused(tip)
      await wait(WITH_PAGE_MS)
      refused(tip)
      await nextPressSends(tip)
    })

    it(`${WITH_PAGE_MS} ms: one press is one tip`, async () => {
      const tip = controller()
      render({ live: live(tip) })
      await pressAt(WITH_PAGE_MS, () => button(/^Tip this line \$1$/)!)
      await sends(tip)
    })

    const painted = () =>
      host.querySelector<HTMLElement>(
        '[data-when="held"] button.qt-tip__button'
      )!

    it.each(SOON)(
      '%s ms, before the money layer has loaded: not sent once it has, however late',
      async (ms) => {
        const tip = controller()
        render({ live: null })
        await pressAt(ms, painted)
        await wait(WITH_PAGE_MS)
        render({ live: live(tip) })
        await flush()
        refused(tip)
        // "Nothing sent" came by itself with the money layer, not under a
        // press: the button takes no press for a second, then the next one.
        await press(NOT_SENT)
        refused(tip)
        await wait(SELF_CLOSE_HOLD_MS)
        await nextPressSends(tip)
      }
    )

    it(`${WITH_PAGE_MS} ms, before the money layer has loaded: one tip once it has`, async () => {
      const tip = controller()
      render({ live: null })
      await pressAt(WITH_PAGE_MS, painted)
      render({ live: live(tip) })
      await flush()
      await sends(tip)
    })

    it('while the key check runs: refused at once, and its answer sends nothing', async () => {
      const tip = controller()
      render({ live: live(tip, RENEWING, 'checking') })
      await pressAt(250, () => button(/^Tip this line \$1$/)!)
      refused(tip)
      await wait(WITH_PAGE_MS)
      render({ live: live(tip, RENEWING, 'unknown') })
      await flush()
      refused(tip)
      await nextPressSends(tip)
    })

    it('pressed again and again while the page comes up: nothing, then one tip for the press after it', async () => {
      const tip = controller()
      render({ live: live(tip) })
      await pressAt(100, () => button(/^Tip this line \$1$/)!)
      await pressAt(100, () => button(NOT_SENT)!)
      await pressAt(WITH_PAGE_MS - 300, () => button(NOT_SENT)!)
      refused(tip)
      await pressAt(200, () => button(NOT_SENT)!)
      await sends(tip)
    })

    it('refused, then pressed while the key check runs: the button drops "Nothing sent" as it takes the press', async () => {
      const tip = controller()
      render({ live: live(tip, RENEWING, 'checking') })
      await pressAt(250, () => button(/^Tip this line \$1$/)!)
      refused(tip)
      await pressAt(WITH_PAGE_MS, () => button(NOT_SENT)!)
      expect(heldText()).toBe('Tip this line $1')
      expect(said()).toBe('')
      expect(
        host
          .querySelector('[data-when="held"] button')
          ?.getAttribute('aria-busy')
      ).toBe('true')
      render({ live: live(tip, RENEWING, 'unknown') })
      await flush()
      await sends(tip)
    })

    it('put away while the key check runs: the wait ends then, and a press as the page comes back is refused too', async () => {
      const tip = controller()
      render({ live: live(tip, RENEWING, 'checking') })
      await pressAt(2 * WITH_PAGE_MS, () => button(/^Tip this line \$1$/)!)
      await act(async () => void window.dispatchEvent(event('pagehide')))
      await act(async () => void window.dispatchEvent(event('pageshow')))
      await wait(100)
      refused(tip)
      await pressAt(200, () => button(NOT_SENT)!)
      refused(tip)
    })

    it('a wallet account’s set-up opens its sheet at once, as before: it sends nothing', async () => {
      const tip = controller()
      render({ live: live(tip, { passkey: false, practiceCents: null }) })
      await pressAt(0, () => button(/^Renew to tip/)!)
      expect(opened.map((o) => o.id)).toEqual(['quick-tips'])
      expect(came(tip)).toMatchObject({ asks: 0, tips: 0 })
    })
  })

  it('with no load of the page known: nothing', async () => {
    const tip = controller()
    render({ live: { ...live(tip), load: undefined } })
    await flush()
    await press(/^Tip this line \$1$/)
    refused(tip)
  })

  /** How a browser puts a page away, and brings it back. */
  const away: [string, () => void][] = [
    [
      'left, and Back',
      () => {
        window.dispatchEvent(event('pagehide'))
        window.dispatchEvent(event('pageshow'))
      },
    ],
    [
      'frozen, and shown again',
      () => {
        document.dispatchEvent(event('freeze'))
        document.dispatchEvent(event('resume'))
      },
    ],
  ]

  describe.each<[string, (() => void) | null]>([
    ['the page stays', null],
    ...away,
  ])('%s', (_, leave) => {
    const end = async (tip: TipController) => {
      if (!leave) return sends(tip)
      refused(tip)
      await nextPressSends(tip)
    }

    it('while the press waits for the key check: its answer', async () => {
      const tip = controller()
      render({ live: live(tip, RENEWING, 'checking') })
      await flush()
      await press(/^Tip this line \$1$/)
      act(() => leave?.())
      await flush()
      render({ live: live(tip, RENEWING, 'unknown') })
      await flush()
      await end(tip)
    })

    it('while the press waits for the key check, which never answers', async () => {
      const tip = controller()
      render({ live: live(tip, RENEWING, 'checking') })
      await flush()
      await press(/^Tip this line \$1$/)
      act(() => leave?.())
      await wait(6_000)
      if (leave) {
        refused(tip)
        return
      }
      await sends(tip)
    })

    it('while the code that takes two quick presses loads', async () => {
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      const target = button(/^Tip this line \$1$/)!
      act(() => target.click())
      act(() => target.click())
      act(() => leave?.())
      await flush()
      await end(tip)
    })

    it('while the code that takes the press loads', async () => {
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      const target = button(/^Tip this line \$1$/)!
      act(() => target.click())
      // In the same moment: no import has answered yet.
      act(() => leave?.())
      await flush()
      await end(tip)
    })

    it('a wallet account’s press on the set-up, while the key check runs: its sheet opens only on the page it was pressed on', async () => {
      const tip = controller()
      const wallet = { passkey: false, practiceCents: null }
      render({ live: live(tip, wallet, 'checking') })
      await flush()
      await press(/^Renew to tip/)
      act(() => leave?.())
      await flush()
      render({ live: live(tip, wallet, 'unknown') })
      await flush()
      expect(opened.map((o) => o.id)).toEqual(leave ? [] : ['quick-tips'])
      expect(came(tip)).toMatchObject({ asks: 0, tips: 0 })
    })
  })
})

describe('a press that waited while the phone slept', () => {
  /** The clock goes on, and no timer of the page runs. */
  const sleeps = (ms: number) => void vi.setSystemTime(Date.now() + ms)
  const NOT_CHARGED = 'The tip was not sent. You were not charged.'
  const came = (tip: TipController) => vi.mocked(tip.tip).mock.calls.length

  describe.each([
    ['a second under four minutes', FIRST_TIP_FOR_MS - 1_000, 1],
    ['four minutes', FIRST_TIP_FOR_MS, 0],
    ['twenty minutes', 20 * 60_000, 0],
  ])('%s', (_, slept, tips) => {
    /** One tip, or none and one sentence; then the next press is one. */
    const end = async (tip: TipController) => {
      // An old press may end before it asks for a key.
      const keyed = keys.asks > 0
      if (keyed) await deviceReady(tip)
      expect(came(tip)).toBe(tips)
      if (tips) return
      expect(host.textContent).toContain(NOT_CHARGED)
      expect(opened).toEqual([])
      await act(async () => {
        await vi.advanceTimersByTimeAsync(SELF_CLOSE_HOLD_MS)
      })
      expect(came(tip)).toBe(0)
      await press(/^Tip this line \$1$/)
      if (!keyed) {
        await answerKey({ ok: true })
        await deviceReady(tip)
      }
      expect(came(tip)).toBe(1)
    }
    const answered = async () => {
      while (keys.answers.length) await answerKey({ ok: true })
    }

    it('for the answer to the key request', async () => {
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      await press(/^Tip this line \$1$/)
      expect(keys.asks).toBe(1)
      sleeps(slept)
      await answered()
      await end(tip)
    })

    it('for the price at the press', async () => {
      let price: (usd: number) => void = () => {}
      vi.spyOn(services, 'notePress').mockReturnValueOnce(
        new Promise((resolve) => (price = resolve))
      )
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      await press(/^Tip this line \$1$/)
      await answered()
      expect(came(tip)).toBe(0)
      sleeps(slept)
      await act(async () => price(PRESS_USD))
      await flush()
      await end(tip)
    })

    it('for the lock across tabs', async () => {
      const gate = gateLocks()
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      await press(/^Tip this line \$1$/)
      expect(gate.grant).not.toBeNull()
      sleeps(slept)
      Object.defineProperty(globalThis.navigator, 'locks', {
        value: locks,
        configurable: true,
      })
      await act(async () => gate.grant?.())
      await flush()
      await answered()
      await end(tip)
    })

    it('for the answer to the key check', async () => {
      const tip = controller()
      render({ live: live(tip, RENEWING, 'checking') })
      await flush()
      await press(/^Tip this line \$1$/)
      sleeps(slept)
      render({ live: live(tip) })
      await flush()
      await answered()
      await end(tip)
    })

    it('for the code that takes the press', async () => {
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      const target = button(/^Tip this line \$1$/)!
      act(() => target.click())
      // In the same moment: no import has answered yet.
      sleeps(slept)
      await flush()
      await answered()
      await end(tip)
    })

    it('for the code that takes two quick presses', async () => {
      const tip = controller()
      render({ live: live(tip) })
      await flush()
      const target = button(/^Tip this line \$1$/)!
      act(() => target.click())
      act(() => target.click())
      sleeps(slept)
      await flush()
      await answered()
      await end(tip)
    })
  })
})

// Where practice money covers the press, this button is a ready tip button:
// its press has two ends, as on the usual one. A tip of the same reader that
// another tab sent can get its result while the button is held. The reader
// has not seen that end, so the press is no tip, and nothing of the key step
// begins.
describe('a press held on it while a tip of its reader gets its result in another tab', () => {
  /** The payments code's two answers, as the bar's live part gives them
   * (components/read/LiveTip.tsx), for the reader this browser holds. */
  const asked = (tip: TipController, ...more: [Account?, 'checking'?]) => ({
    ...live(tip, ...more),
    mayTip: (at: number, stood: string | null) => {
      const reader = readerOf(paymentsStore.get().session)
      return reader === null || mayBecomeTip(reader, at, stood)
    },
    endedUnder: (at: number, down: string | null, up: string | null) => {
      const reader = readerOf(paymentsStore.get().session)
      return reader !== null && endedUnderPress(reader, at, down, up)
    },
  })
  /** A tip that another tab of this browser sent for `userId`, with no
   * result yet. Called, it has its result: it leaves the stored tips. */
  function inOtherTab(userId: string) {
    const other = createOutbox()
    other.put(
      {
        requestId: 'first',
        userId,
        articleId: ARTICLE_ID,
        passage: null,
        amountCents: 100,
        estimate: '1',
        pressedFor: `${userId}|s1`,
        createdAt: Date.now(),
        load: 'other-tab',
        meta: { articleTitle: 'The Ledger', writerName: 'Tomás', href: null },
      },
      true
    )
    expect(other.list(userId)).toHaveLength(1)
    return () => {
      other.remove('first')
      expect(other.list(userId)).toHaveLength(0)
    }
  }
  type How = 'finger' | 'Space'
  const tipButton = () =>
    host.querySelector<HTMLButtonElement>('[data-when="held"] button')!
  /** The finger or the key goes down on the button. */
  const goesDown = (how: How) =>
    act(() => {
      tipButton().dispatchEvent(
        how === 'finger'
          ? new PointerEvent('pointerdown', { bubbles: true, isPrimary: true })
          : new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
      )
    })
  /** It comes up, and the click follows. A finger's click says that it is
   * one (`detail`), as in a browser. */
  const comesUp = async (how: How) => {
    act(() => {
      const on = tipButton()
      if (how === 'finger') {
        on.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
        )
        on.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            detail: 1,
          })
        )
      } else {
        on.dispatchEvent(
          new KeyboardEvent('keyup', { bubbles: true, key: ' ' })
        )
        on.click()
      }
    })
    await flush()
  }
  const passes = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  /** The button is held for 300 ms, and `between` happens 15 ms before it
   * is let go. */
  const holds = async (how: How, between: () => void = () => {}) => {
    await goesDown(how)
    await passes(285)
    between()
    await passes(15)
    await comesUp(how)
  }
  let prices: { mock: { calls: unknown[] } }
  /** Everything the key step would begin, and what the bar says. */
  const now = (tip: TipController) => ({
    keyAsks: keys.asks,
    pricesRead: prices.mock.calls.length,
    firstTip: firstTip.get().phase,
    sheets: opened.map((o) => o.id),
    tips: vi.mocked(tip.tip).mock.calls.length,
    button: tipButton()?.textContent,
  })
  const NOTHING = {
    keyAsks: 0,
    pricesRead: 0,
    firstTip: 'idle',
    sheets: [],
    tips: 0,
  }
  /** A press made afresh, a second later: one key request, and one tip. */
  const freshPressIsOneTip = async (tip: TipController) => {
    await passes(1_000)
    await comesUp('finger')
    expect(keys.asks).toBe(1)
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({ asks: keys.asks, tips: vi.mocked(tip.tip).mock.calls }).toEqual({
      asks: 1,
      tips: [[{ ...KEY_STEP, at: expect.any(Number) }]],
    })
  }
  beforeEach(() => {
    forgetResults()
    prices = vi.spyOn(services, 'notePress')
  })

  for (const how of ['finger', 'Space'] as const) {
    it(`held by ${how} while that tip gets its result: no key request, no price read, no sheet, no tip, the button says that no new tip was sent, and a fresh press is one key request and one tip`, async () => {
      const tip = controller()
      render({ live: asked(tip) })
      await flush()
      await holds(how, inOtherTab(READER))
      expect(now(tip)).toEqual({
        ...NOTHING,
        button: 'No new tip. Tap to tip $1',
      })
      await freshPressIsOneTip(tip)
    })

    it(`held by ${how} with no other tip in this browser: one key request, and one tip with the time the ${how} went down`, async () => {
      const tip = controller()
      render({ live: asked(tip) })
      await flush()
      const wentDown = Date.now()
      await holds(how)
      expect(keys.asks).toBe(1)
      await answerKey({ ok: true })
      await deviceReady(tip)
      expect(Date.now()).toBe(wentDown + 300)
      expect({ asks: keys.asks, tips: vi.mocked(tip.tip).mock.calls }).toEqual({
        asks: 1,
        tips: [[{ ...KEY_STEP, at: wentDown }]],
      })
    })

    it(`held by ${how} while a tip of another reader gets its result: that holds nothing back, one key request and one tip`, async () => {
      const tip = controller()
      render({ live: asked(tip) })
      await flush()
      await holds(how, inOtherTab('reader-2'))
      expect(keys.asks).toBe(1)
      await answerKey({ ok: true })
      await deviceReady(tip)
      expect({
        asks: keys.asks,
        tips: vi.mocked(tip.tip).mock.calls.length,
      }).toEqual({ asks: 1, tips: 1 })
    })

    it(`held by ${how} while that tip still has no result as it comes up: a tip of its own, one key request and one tip`, async () => {
      const tip = controller()
      render({ live: asked(tip) })
      await flush()
      inOtherTab(READER)
      await holds(how)
      expect(keys.asks).toBe(1)
      await answerKey({ ok: true })
      await deviceReady(tip)
      expect({
        asks: keys.asks,
        tips: vi.mocked(tip.tip).mock.calls.length,
      }).toEqual({ asks: 1, tips: 1 })
    })
  }

  // Enter presses as it goes down: its click has no time between its two
  // ends. Kept down, it repeats. A control: no press here is held past a
  // result, so the rule above has nothing to stop.
  it('a control, not a held press: Enter goes down while that tip has no result, and is kept down past the result: the one tip of its own, and its repeats ask for nothing more', async () => {
    const tip = controller()
    render({ live: asked(tip) })
    await flush()
    const ended = inOtherTab(READER)
    const enter = (repeat: boolean) =>
      act(() => {
        const on = tipButton()
        on?.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, key: 'Enter', repeat })
        )
        on?.click()
      })
    enter(false)
    await flush()
    expect(keys.asks).toBe(1)
    await passes(285)
    ended()
    for (let more = 0; more < 4; more++) {
      await passes(40)
      enter(true)
      await flush()
    }
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect({
      asks: keys.asks,
      tips: vi.mocked(tip.tip).mock.calls.length,
    }).toEqual({ asks: 1, tips: 1 })
  })

  it('the press waits for the key check: held while that tip gets its result, it does not wait, and the check’s answer begins nothing', async () => {
    const tip = controller()
    render({ live: asked(tip, RENEWING, 'checking') })
    await flush()
    await holds('finger', inOtherTab(READER))
    expect(tipButton().getAttribute('aria-busy')).not.toBe('true')
    render({ live: asked(tip) })
    await flush()
    expect(now(tip)).toEqual({
      ...NOTHING,
      button: 'No new tip. Tap to tip $1',
    })
    await freshPressIsOneTip(tip)
  })

  it('another reader’s session comes to this browser while the button is held: no key request for anybody, no tip', async () => {
    const tip = controller()
    render({ live: asked(tip) })
    await flush()
    await holds('finger', () => paymentsStore.setSession('reader-2|s9'))
    expect(now(tip)).toEqual({
      ...NOTHING,
      button: 'Nothing sent. Tap to tip $1',
    })
  })

  it('the browser refuses the read of the stored tips as the finger goes down: nobody knows, no key request, no tip, and a fresh press is one tip', async () => {
    const tip = controller()
    render({ live: asked(tip) })
    await flush()
    const read = localStorage.getItem.bind(localStorage)
    const refused = vi
      .spyOn(window.localStorage, 'getItem')
      .mockImplementation((key) => {
        if (key === OUTBOX_KEY)
          throw new DOMException('Unavailable', 'SecurityError')
        return read(key)
      })
    await goesDown('finger')
    refused.mockRestore()
    await passes(300)
    await comesUp('finger')
    expect(now(tip)).toEqual({
      ...NOTHING,
      button: 'Nothing sent. Tap to tip $1',
    })
    await freshPressIsOneTip(tip)
  })

  // A first tip of this reader is saved, or being saved: Quilltip sends it
  // by itself. This button can still stand while no code here has read this
  // browser's record of it, and a press on it is no other tip.
  describe('while a first tip of its reader is saved', () => {
    const about = { amount: '$1', writer: 'Tomás Reyes', title: 'The Ledger' }
    const WEEK = 7 * 24 * 3_600_000
    let cases = 0
    let id: string
    const stored = (more: object = {}) =>
      localStorage.setItem(
        FIRST_TIP_RECORD,
        JSON.stringify({
          ...{ id, articleId: ARTICLE_ID, at: Date.now() - 60_000 },
          ...{ user: READER, amount: money(100), passage: null, about },
          saved: { endsAt: Date.now() + WEEK, path: '/tomas/ledger' },
          ...more,
        })
      )
    const word = (state: 'saved' | 'sent') =>
      act(() =>
        hearSavedTip({
          ...{ requestId: id, state, articleId: ARTICLE_ID },
          ...{ path: '/tomas/ledger', title: about.title },
          ...{ writer: about.writer, highlight: null, amountCents: 100 },
          ...{ endsAt: Date.now() + WEEK, reader: READER, here: true },
          sentAt: state === 'sent' ? Date.now() : null,
        })
      )
    const wasSent = () => word('sent')
    const isShown = () =>
      act(() =>
        firstTipWriter.set({
          phase: 'saved',
          ...{ id, reader: READER, articleId: ARTICLE_ID, passage: null },
          ...{ path: '/tomas/ledger', amount: money(100), about },
          endsAt: Date.now() + WEEK,
        })
      )
    beforeEach(() => {
      id = `saved-${++cases}`
    })
    afterEach(() => act(() => firstTipWriter.set({ phase: 'idle' })))

    /** Where a press waits, or does not; `meanwhile`: before what it waits
     * for is there, or before the finger is up. */
    const WAYS: [
      string,
      (tip: TipController, meanwhile: () => void) => Promise<void>,
    ][] = [
      [
        'held while the money layer loads',
        async (tip, meanwhile) => {
          render({ live: null })
          await flush()
          await holds('finger')
          await passes(300)
          meanwhile()
          render({ live: asked(tip) })
          await flush()
        },
      ],
      [
        'waiting for the key check',
        async (tip, meanwhile) => {
          render({ live: asked(tip, RENEWING, 'checking') })
          await flush()
          await holds('finger')
          await passes(300)
          meanwhile()
          render({ live: asked(tip) })
          await flush()
        },
      ],
      [
        'on the ready button',
        async (tip, meanwhile) => {
          render({ live: asked(tip) })
          await flush()
          await holds('finger', meanwhile)
        },
      ],
    ]
    for (const [way, goes] of WAYS) {
      // Where a record stands that this page had not read, the press that is no
      // tip has it read: that tip takes the button's place.
      for (const [what, before, meanwhile, phase, button] of [
        [
          'its record stands',
          () => stored(),
          () => {},
          'saved',
          /^Saved, not sent/,
        ],
        [
          'its record says that it is being saved',
          () => stored({ saved: undefined, id: 'the-press', saving: id }),
          () => {},
          'opening',
          /^Checking \$1/,
        ],
        [
          'no record is here, and the word comes that it was sent',
          () => {},
          1,
          'idle',
          /^No new tip\. Tap to tip \$1$/,
        ],
      ] as const)
        it(`${way}, ${what}: no key request, no price read, no sheet, no tip, and a fresh press after the word is one key request and one tip`, async () => {
          const tip = controller()
          before()
          await goes(tip, meanwhile === 1 ? wasSent : meanwhile)
          expect(now(tip)).toEqual({
            ...{ ...NOTHING, firstTip: phase },
            button: expect.stringMatching(button),
          })
          if (meanwhile !== 1) wasSent()
          expect(now(tip)).toMatchObject(NOTHING)
          await freshPressIsOneTip(tip)
        })

      it(`${way}, another reader’s record stands: one key request and one tip`, async () => {
        const tip = controller()
        stored({ user: 'reader-2' })
        await goes(tip, () => {})
        expect(keys.asks).toBe(1)
        await answerKey({ ok: true })
        await deviceReady(tip)
        expect({
          asks: keys.asks,
          tips: vi.mocked(tip.tip).mock.calls.length,
        }).toEqual({ asks: 1, tips: 1 })
      })
    }

    it('waiting for the key check, no record is here, and the page learns that one is saved and then that there is none: nothing is begun, then one tip', async () => {
      const tip = controller()
      render({ live: asked(tip, RENEWING, 'checking') })
      await flush()
      await holds('finger')
      await passes(300)
      word('saved')
      act(() => hearSavedTip(null))
      render({ live: asked(tip) })
      await flush()
      expect(now(tip)).toEqual({
        ...NOTHING,
        button: 'No new tip. Tap to tip $1',
      })
      await freshPressIsOneTip(tip)
    })

    // It opens the set-up and sends nothing: no tip stops it.
    it('a wallet account’s "Renew to tip", waiting for the key check: the sheet to renew opens once, as before', async () => {
      const tip = controller()
      const wallet = { ...RENEWING, passkey: false }
      stored()
      render({ live: asked(tip, wallet, 'checking') })
      await flush()
      await holds('finger')
      await passes(300)
      render({ live: asked(tip, wallet) })
      await flush()
      expect(now(tip)).toEqual({
        ...NOTHING,
        sheets: ['quick-tips'],
        button: 'Renew to tip $1',
      })
    })

    it('waiting for the key check, no record is here, and the page learns that one is saved: nothing is begun, now or as that tip goes', async () => {
      const tip = controller()
      render({ live: asked(tip, RENEWING, 'checking') })
      await flush()
      await holds('finger')
      await passes(300)
      isShown()
      await flush()
      render({ live: asked(tip) })
      await flush()
      expect(now(tip)).toMatchObject({
        ...{ keyAsks: 0, pricesRead: 0, sheets: [], tips: 0 },
        firstTip: 'saved',
      })
      wasSent()
      await flush()
      expect(now(tip)).toMatchObject(NOTHING)
      await freshPressIsOneTip(tip)
    })
  })

  // A button that only opens the set-up sends nothing: it asks nothing.
  it('a wallet account’s "Renew to tip", held while that tip gets its result: the sheet to renew opens once, as before', async () => {
    const tip = controller()
    render({ live: asked(tip, { ...RENEWING, passkey: false }) })
    await flush()
    await holds('finger', inOtherTab(READER))
    expect(now(tip)).toEqual({
      ...NOTHING,
      sheets: ['quick-tips'],
      button: 'Renew to tip $1',
    })
  })
})

describe('the key step is handed the press as it began: its two clocks, the reader’s tip number, and whether it waited', () => {
  /** The reader's tip number as the page knows it, and since when on the
   * page's clock; the live part answers as the payments code will. */
  const number = { value: 'a' as string | null, since: -Infinity }
  const learns = (value: string) => {
    number.value = value
    number.since = performance.now()
  }
  const knows = (...of: Parameters<typeof live>): LiveTipValue => ({
    ...live(...of),
    revision: (at) => (number.since < at ? number.value : null),
  })
  const passes = (ms: number) =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  /** Both clocks now, as the record names them. The page's clock runs on
   * the test's clock here, so each case asks for the exact moment. */
  const clocks = () => ({ at: Date.now(), steady: performance.now() })
  /** The button is held for 300 ms, and `between` happens before it is let
   * go. A finger's click says that it is one (`detail`), as in a browser. */
  const holds = async (how: 'finger' | 'Space', between: () => void) => {
    const on = host.querySelector<HTMLButtonElement>(
      '[data-when="held"] button'
    )!
    act(
      () =>
        void on.dispatchEvent(
          how === 'finger'
            ? new PointerEvent('pointerdown', {
                bubbles: true,
                isPrimary: true,
              })
            : new KeyboardEvent('keydown', { bubbles: true, key: ' ' })
        )
    )
    await passes(150)
    between()
    await passes(150)
    act(() => {
      if (how === 'finger') {
        on.dispatchEvent(
          new PointerEvent('pointerup', { bubbles: true, isPrimary: true })
        )
        on.dispatchEvent(
          new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            detail: 1,
          })
        )
      } else {
        on.dispatchEvent(
          new KeyboardEvent('keyup', { bubbles: true, key: ' ' })
        )
        on.click()
      }
    })
    await flush()
  }
  /** The key comes 700 ms later, and another number with it: the bar sends
   * one tip, with the press as it began. It waited for its key. */
  const isOneTip = async (tip: TipController, press: object) => {
    await passes(700)
    learns('c')
    await answerKey({ ok: true })
    await deviceReady(tip)
    expect(vi.mocked(tip.tip).mock.calls).toEqual([
      [{ pressPriceUsd: PRESS_USD, ...press, waited: true }],
    ])
  }
  beforeEach(() => {
    keyStepPress.given.length = 0
    number.value = 'a'
    number.since = -Infinity
  })

  for (const how of ['finger', 'Space'] as const)
    it(`${how} on the button, and a new number comes before it is let go: both clocks as it went down, not as it was let go 300 ms later, and the number the page knew then`, async () => {
      const tip = controller()
      render({ live: knows(tip) })
      await flush()
      const wentDown = clocks()
      await holds(how, () => learns('b'))
      expect(clocks()).toEqual({
        at: wentDown.at + 300,
        steady: wentDown.steady + 300,
      })
      const began = { ...wentDown, seenRevision: 'a' }
      expect(keyStepPress.given).toEqual([
        expect.objectContaining({ press: { ...began, waited: false } }),
      ])
      await isOneTip(tip, began)
    })

  it('pressed before the money layer loaded: both clocks of that press, not of the hand-over 400 ms later, no number, and marked as one that waited', async () => {
    render({ live: null })
    await flush()
    const pressed = clocks()
    await firstPaintPress()
    await passes(400)
    const tip = controller()
    render({ live: knows(tip) })
    await flush()
    expect(clocks().steady).toBe(pressed.steady + 400)
    const began = { ...pressed, seenRevision: null }
    expect(keyStepPress.given).toEqual([
      expect.objectContaining({ press: { ...began, waited: true } }),
    ])
    await isOneTip(tip, began)
  })

  it('the press waits for the key check, and a new number comes meanwhile: both clocks and the number of the press, not of the check’s answer 300 ms later, marked as one that waited', async () => {
    const tip = controller()
    render({ live: knows(tip, RENEWING, 'checking') })
    await flush()
    const pressed = clocks()
    await press(/^Tip this line \$1$/)
    learns('b')
    await passes(300)
    expect(keyStepPress.given).toEqual([])
    render({ live: knows(tip, RENEWING, 'unknown') })
    await flush()
    expect(clocks().steady).toBe(pressed.steady + 300)
    const began = { ...pressed, seenRevision: 'a' }
    expect(keyStepPress.given).toEqual([
      expect.objectContaining({ press: { ...began, waited: true } }),
    ])
    await isOneTip(tip, began)
  })
})
