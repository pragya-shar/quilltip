// @vitest-environment happy-dom
// The held phase after a throw in the bar's lazy tip code: kept only for
// the same target and the same reader.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  usePathname: () => '/tomas/ledger',
  useRouter: () => ({ push: () => {} }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))
vi.mock('@/components/read/balanceCaption.css', () => ({}))
// The receipt's code never comes here: the bar says it itself.
vi.mock('@/components/read/receiptLoader', () => ({
  loadReceipt: () => new Promise(() => {}),
}))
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

import { SENT_IN_PLACE_MS, TipBar } from '@/components/read/TipBar'
import type { LiveTipValue } from '@/components/read/LiveTip'
import type { ChosenLine } from '@/components/read/LineEngine'
import type { TipController } from '@/hooks/read/payments'
import { formatMoney } from '@/lib/payments/money'
import { tipOutcome } from '@/components/read/tipOutcome'
import { setUpOf } from '@/components/read/setUpWords'
import { sentWords } from '@/components/read/sentWords'
import { useHeldTip } from '@/components/read/useHeldTip'
import { paymentsStore } from '@/lib/payments/store'
import { dockAddMoney } from '@/lib/pocket/addMoneyWay'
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
const L1: ChosenLine = {
  text: 'A line.',
  startOffset: 10,
  endOffset: 17,
  startContainerPath: 'text.10',
  endContainerPath: 'text.17',
  anchor: null,
} as ChosenLine
const L2: ChosenLine = {
  text: 'Another line.',
  startOffset: 30,
  endOffset: 43,
  startContainerPath: 'text.30',
  endContainerPath: 'text.43',
  anchor: null,
} as ChosenLine
const forArticle = { kind: 'article', articleId: ARTICLE_ID } as never
const lineTarget = (line: ChosenLine) =>
  ({ kind: 'passage', articleId: ARTICLE_ID, passage: line }) as never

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
    target: lineTarget(L1),
    ...over,
  }
}
const live = (tip: TipController): LiveTipValue => ({
  tip,
  balance: { status: 'ready', limits: null } as never,
  short: (m) => ({ ...m, display: formatMoney(m.cents, { short: true }) }),
  outcome: tip.state.phase === 'failed' ? tipOutcome(tip.state.code) : null,
  keyHold: 'unknown',
  keyCause: null,
  ways: heldWays,
  setUp: setUpOf(null),
  sent: (m, writer) =>
    sentWords({ ...m, display: formatMoney(m.cents, { short: true }) }, writer),
})

let root: Root
let host: HTMLElement
type Props = Parameters<typeof TipBar>[0]
let props: Props
let locks: boolean[] = []

function render(over: Partial<Props> = {}) {
  props = { ...props, ...over }
  act(() => root.render(createElement(TipBar, props)))
}
const held = () =>
  (host.querySelector('[data-when="held"]') as HTMLElement).textContent ?? ''
const heldButtons = () =>
  [...host.querySelectorAll('[data-when="held"] button')].map(
    (b) => b.textContent ?? ''
  )
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  locks = []
  reading.value = { auth: 'signed-in', available: null, status: 'ready' }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  props = {
    article: ARTICLE,
    firstPaint: FIRST as never,
    live: null,
    passage: L1,
    keep: noKeep,
    onLockChange: (on) => void locks.push(on),
    onSent: () => {},
  } as Props
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('the held phase after a throw in the tip code', () => {
  let api: ReturnType<typeof useHeldTip>
  function Held() {
    api = useHeldTip(() => {})
    return null
  }
  const heldFrom = (state: TipController['state']) => {
    const r = createRoot(document.createElement('div'))
    act(() => r.render(createElement(Held)))
    act(() => api.onLive(live(controller({ state }))))
    act(() => api.threw())
    return r
  }

  // An amount as the layer may give it in a phase: no short text of its
  // own. The held line must still read in the short form.
  const plain = (cents: number) =>
    ({ cents, display: formatMoney(cents) }) as never
  for (const [cents, words] of [
    [100, '$1'],
    [50, '$0.50'],
    [123456, '$1,234.56'],
  ] as const)
    it(`the held line reads ${words} for ${cents} cents, as before`, () => {
      const r = heldFrom({
        phase: 'sending',
        requestId: 'r1',
        amount: plain(cents),
      })
      render({ live: null, liveFailed: true, heldPhase: api.phase })
      // Exactly that amount, then the sentence's end: never "$1.00".
      expect(held()).toMatch(
        new RegExp(
          `Checking this tip ${words.replace(/[$.]/g, '\\$&')}\\.(\\s|$)`
        )
      )
      act(() => r.unmount())
    })

  it('a throw while sending: Checking, no Try again, no tip button', () => {
    const r = heldFrom({
      phase: 'sending',
      requestId: 'r1',
      amount: money(100),
    })
    render({ live: null, liveFailed: true, heldPhase: api.phase })
    expect(held()).toContain('Checking this tip')
    expect(heldButtons()).toEqual(['Reload tip details'])
    act(() => r.unmount())
  })

  it('a throw while sending for line 1, then line 2 chosen and reloaded: the bar tips line 2, and the first tip is not shown here (a known gap)', () => {
    const r = heldFrom({
      phase: 'sending',
      requestId: 'r1',
      amount: money(100),
    })
    render({ live: null, liveFailed: true, heldPhase: api.phase })
    // Lines are free after the throw, so the reader chooses line 2.
    render({ passage: L2 })
    // Reload tip details: LiveTip mounts for line 2, a new control id; the
    // engine has no phase for it, so it is idle.
    const forL2 = controller({ target: lineTarget(L2) })
    act(() => api.onLive(live(forL2)))
    render({ live: live(forL2), liveFailed: false, heldPhase: api.phase })
    act(() => vi.advanceTimersByTime(60_000))
    render({})
    // A known gap, closed by a quiet row for an earlier tip still being
    // checked: until then the first tip, still not known, is not on the
    // bar for line 2 (Balance lists it).
    expect(held()).not.toContain('Checking this tip')
    act(() => r.unmount())
  })

  it('reader A’s tip held through a throw; reader B signed in after: B is not shown A’s tip', () => {
    act(() => paymentsStore.setSession('userA|s1'))
    const r = heldFrom({
      phase: 'sending',
      requestId: 'rA',
      amount: money(300),
    })
    act(() => paymentsStore.setSession('userB|s2'))
    // Another account now; the reload gives B's own idle control (the engine
    // keys phases by pair at the current head).
    const forB = controller()
    act(() => api.onLive(live(forB)))
    render({ live: live(forB), liveFailed: false, heldPhase: api.phase })
    expect(held()).not.toContain('$3')
    expect(api.phase).toBeNull()
    act(() => r.unmount())
    act(() => paymentsStore.setSession(null))
  })

  it('the same line and reader, reloaded: the tip is still being checked', () => {
    act(() => paymentsStore.setSession('userA|s1'))
    const r = heldFrom({
      phase: 'sending',
      requestId: 'r1',
      amount: money(100),
    })
    const again = controller()
    act(() => api.onLive(live(again)))
    render({ live: live(again), liveFailed: false, heldPhase: api.phase })
    expect(held()).toContain('Checking this tip')
    act(() => r.unmount())
    act(() => paymentsStore.setSession(null))
  })
})

describe('the Keep row and the held line', () => {
  it('signed out, a sending phase left from another account locks nothing: Keep shows', () => {
    const tip = controller({
      state: { phase: 'sending', requestId: 'r1', amount: money(100) },
      unavailable: 'signed-out',
    })
    reading.value = {
      auth: 'signed-out',
      available: null,
      status: 'signed-out',
    }
    render({ live: live(tip), passage: L1 })
    expect(
      [...host.querySelectorAll('button')].some((b) =>
        /Keep/.test(b.getAttribute('aria-label') ?? '')
      )
    ).toBe(true)
  })

  it('the held line states the amount in the short form, as every button does', () => {
    render({
      live: null,
      liveFailed: true,
      heldPhase: { phase: 'sending', requestId: 'r1', amount: money(300) },
    })
    expect(held()).toContain('Checking this tip $3.')
    expect(held()).not.toContain('$3.00')
  })
})

describe('Sent is said', () => {
  /** The receipt's title says it first, when it comes. */
  const wait = () => {
    act(() => vi.advanceTimersByTime(SENT_IN_PLACE_MS))
    act(() => vi.advanceTimersByTime(600))
  }
  it('once, in the status region, with the amount and the writer', () => {
    render({
      live: live(
        controller({
          state: { phase: 'sent', requestId: 'r9', amount: money(100) },
        })
      ),
    })
    wait()
    const said = host.querySelector('.qt-read__said')!
    expect(said.getAttribute('role')).toBe('status')
    expect(said.textContent).toBe('Sent $1. You tipped Tomás.')
  })

  it('a press here that was not sent is not said again once the bar has shown a later Sent: the region is empty, the tip is offered, and one new press is one tip', () => {
    const said = () => host.querySelector('.qt-read__said')!.textContent
    const button = () =>
      host.querySelector('[data-when="held"] .qt-tip__button') as HTMLElement
    // Pressed before the money layer was ready, and dropped at its limit:
    // the reader is told so then.
    render({ live: null, passage: null })
    act(() => button().click())
    act(() => vi.advanceTimersByTime(3100))
    expect(said()).toBe('Nothing was sent. Tap to tip again.')
    expect(button().textContent).toBe('Nothing sent. Tap to tip $1')
    // A tip from elsewhere (another tab) is accepted: shown and said here.
    render({
      live: live(
        controller({
          target: forArticle,
          state: { phase: 'sent', requestId: 'r7', amount: money(100) },
        })
      ),
    })
    expect(button().textContent).toBe('Sent $1')
    wait()
    expect(said()).toBe('Sent $1. You tipped Tomás.')
    // It gives way, and its receipt goes with the next line chosen. The
    // same words right after "Sent $1" would read as if that tip had
    // failed, and would ask for a second one.
    render({ live: live(controller({ target: forArticle })) })
    const tip = controller()
    render({ passage: L1, live: live(tip) })
    expect(said()).toBe('')
    expect(button().textContent).toBe('Tip this line $1')
    // The button came by itself: it takes a press a second later.
    for (let ms = 0; ms < 1_100; ms += 50) act(() => vi.advanceTimersByTime(50))
    expect(said()).toBe('')
    act(() => button().click())
    expect(vi.mocked(tip.tip).mock.calls).toHaveLength(1)
    expect(said()).toBe('')
  })

  for (const [cents, words] of [
    [100, '$1'],
    [50, '$0.50'],
    [123456, '$1,234.56'],
  ] as const)
    it(`Sent reads ${words} for ${cents} cents, as before`, () => {
      render({
        live: live(
          controller({
            state: {
              phase: 'sent',
              requestId: `r${cents}`,
              // As the layer may give it: no short text of its own.
              amount: { cents, display: formatMoney(cents) } as never,
            },
          })
        ),
      })
      wait()
      expect(host.querySelector('.qt-read__said')!.textContent).toBe(
        `Sent ${words}. You tipped Tomás.`
      )
    })

  it('a second tip of the same amount is said again: the region changes', () => {
    const sentAs = (requestId: string) =>
      live(
        controller({
          state: { phase: 'sent', requestId, amount: money(100) },
        })
      )
    const said = () => host.querySelector('.qt-read__said')!.textContent
    render({ live: sentAs('r1') })
    wait()
    expect(said()).toBe('Sent $1. You tipped Tomás.')
    render({ live: live(controller()) })
    render({ live: sentAs('r2') })
    // The first tip's words go with its receipt, so the region changes.
    act(() => vi.advanceTimersByTime(SENT_IN_PLACE_MS))
    expect(said()).toBe('')
    wait()
    expect(said()).toBe('Sent $1. You tipped Tomás.')
  })
})

describe('words that guard a rule', () => {
  it('an approval that ended: "Renew to tip", and the sheet opens to renew', async () => {
    const { sheetStack } = await import('@/shell/sheetStack')
    const opened: { id: string; props: Record<string, unknown> }[] = []
    vi.spyOn(sheetStack, 'open').mockImplementation(((
      id: string,
      props: Record<string, unknown>
    ) => {
      opened.push({ id, props })
      return true
    }) as never)
    render({
      live: {
        ...live(controller({ unavailable: 'device' })),
        balance: {
          status: 'ready',
          limits: null,
          deviceKind: 'expired',
        } as never,
        setUp: setUpOf('expired'),
      },
    })
    const button = [...host.querySelectorAll('[data-when="held"] button')].find(
      (b) => b.textContent?.startsWith('Renew to tip')
    ) as HTMLElement
    expect(button).toBeDefined()
    act(() => button.click())
    expect(opened[0]).toMatchObject({
      id: 'quick-tips',
      props: { verb: 'renew' },
    })
    vi.restoreAllMocks()
  })

  it("Add money names the server's offer when the layer states no amount", () => {
    render({
      live: live(
        controller({ unavailable: 'no-balance', amount: null as never })
      ),
    })
    const button = [...host.querySelectorAll('[data-when="held"] button')].find(
      (b) => b.textContent?.startsWith('Add money')
    )
    expect(button?.textContent).toBe('Add money to tip $1')
  })

  describe('an account at $0, by how it can add money', () => {
    const noBalance = (
      balance: Record<string, unknown>,
      passkey?: boolean | null
    ): LiveTipValue => ({
      ...live(controller({ unavailable: 'no-balance' })),
      balance: { status: 'ready', limits: null, ...balance } as never,
      // As the lazy layer works it out; absent, a wallet account.
      ...(passkey === undefined
        ? {}
        : { addMoney: dockAddMoney(balance as never, passkey) }),
    })
    const SPENT = {
      holds: 'practice',
      available: money(0),
      practice: {
        started: true,
        keyHere: true,
        grantsOn: true,
        grantWaiting: false,
      },
    }

    it('a passkey account whose practice money is spent: one line, no Add money', () => {
      for (const passage of [null, L1]) {
        render({ passage, live: noBalance(SPENT, true) })
        expect(heldButtons().filter((b) => b.includes('Add money'))).toEqual([])
        expect(held()).toBe(
          'Your practice money is spent. Adding your own money comes later.'
        )
      }
    })

    it('a few cents of practice money left: not spent, only the line', () => {
      for (const passage of [null, L1]) {
        render({
          passage,
          live: noBalance({ ...SPENT, available: money(40) }, true),
        })
        expect(heldButtons()).toEqual([])
        expect(held()).toBe('Adding your own money comes later.')
      }
    })

    it('only practice money says so before the account kind is known', () => {
      render({ passage: null, live: noBalance(SPENT, null) })
      expect(heldButtons()).toEqual([])
      expect(held()).toContain('Adding your own money comes later.')
    })

    it('a passkey account with no practice money: the same line, no Add money', () => {
      render({ passage: null, live: noBalance({ holds: 'own' }, true) })
      expect(heldButtons()).toEqual([])
      expect(held()).toBe('Adding your own money comes later.')
    })

    it('practice money on its way: said, with no Add money', () => {
      render({
        passage: null,
        live: noBalance(
          { ...SPENT, practice: { ...SPENT.practice, grantWaiting: true } },
          true
        ),
      })
      expect(heldButtons()).toEqual([])
      expect(held()).toBe('Your practice money is on its way.')
    })

    it('the account kind not known yet: no control that may change, an empty line in its place', () => {
      render({ passage: null, live: noBalance({ holds: 'own' }, null) })
      expect(heldButtons()).toEqual([])
      expect(held()).toBe('')
      expect(
        host.querySelector('[data-when="held"] .qt-read__dock-line')
      ).not.toBeNull()
    })

    it('a wallet account keeps Add money with the need', () => {
      for (const passage of [null, L1]) {
        render({ passage, live: noBalance({ holds: 'own' }, false) })
        expect(heldButtons()).toEqual(['Add money to tip $1'])
      }
    })

    describe('practice money again, for a passkey account', () => {
      const presses: number[] = []
      const refill = (
        state: 'offer' | 'asking' | 'on-its-way' | 'said',
        line?: string
      ): LiveTipValue => ({
        ...noBalance(SPENT),
        addMoney: {
          refill: {
            state,
            line,
            fine: 'Adding your own money comes later.',
            onPress: () => presses.push(1),
          },
        },
      })
      const slot = () => host.querySelector('[data-when="held"]') as HTMLElement
      beforeEach(() => void (presses.length = 0))

      it('one button in the slot, never Add money, with a line chosen too', () => {
        for (const passage of [null, L1]) {
          render({ passage, live: refill('offer') })
          expect(heldButtons()).toEqual(['Get practice money'])
          expect(slot().querySelector('.qt-read__dock-line')).toBeNull()
        }
        act(() => slot().querySelector('button')!.click())
        expect(presses).toEqual([1])
      })

      it('while it asks: the same button, busy, still in the tab order', () => {
        render({ passage: null, live: refill('offer') })
        const button = slot().querySelector('button')!
        render({ live: refill('asking') })
        expect(slot().querySelector('button')).toBe(button)
        expect(button.textContent).toBe('Get practice money')
        expect(button.getAttribute('aria-busy')).toBe('true')
        expect(button.disabled).toBe(false)
      })

      it('an answer that is not the money: one line that can take focus, no button', () => {
        for (const [state, line] of [
          ['on-its-way', 'Your practice money is on its way.'],
          ['said', "You have had today's practice money."],
        ] as const) {
          render({ passage: null, live: refill(state, line) })
          expect(heldButtons()).toEqual([])
          const said = slot().querySelector('.qt-read__dock-line')!
          expect(said.textContent).toBe(line)
          expect(said.getAttribute('role')).toBe('status')
          expect(said.getAttribute('tabindex')).toBe('-1')
          expect(said.hasAttribute('data-focus-main')).toBe(true)
        }
      })
    })
  })

  it('away from the article with no note given, the note is the testnet line', async () => {
    const { TESTNET_SENTENCE } = await import('@/components/read/testnet')
    render({ away: true, note: null })
    expect(host.querySelector('.qt-read__dock-note')?.textContent).toBe(
      TESTNET_SENTENCE
    )
  })
})

describe('away from the article (the writer page dock)', () => {
  const signedOutLive = () =>
    live(
      controller({
        unavailable: 'signed-out',
        amount: null,
        signedOut: {
          signedOut: true,
          amount: money(100),
          amounts: [money(100)],
        } as never,
      })
    )
  const signIn = () =>
    act(() =>
      (
        [
          ...host.querySelectorAll(
            '[data-when="held"] a, [data-when="held"] button'
          ),
        ].find((el) => /Tip/.test(el.textContent ?? '')) as HTMLElement
      ).click()
    )
  beforeEach(() => {
    reading.value = {
      auth: 'signed-out',
      available: null,
      status: 'signed-out',
    }
  })

  it('sign-in carries no intent away from the article, and one on it', async () => {
    const { sheetStack } = await import('@/shell/sheetStack')
    const opened: Record<string, unknown>[] = []
    vi.spyOn(sheetStack, 'open').mockImplementation(((
      id: string,
      props: Record<string, unknown>
    ) => {
      if (id === 'sign-in') opened.push(props)
      return true
    }) as never)
    // The intent code loads on the press: real time.
    vi.useRealTimers()
    render({ live: signedOutLive(), passage: null, away: false })
    signIn()
    await vi.waitFor(() => expect(opened).toHaveLength(1))
    expect((opened[0]!.intent as { kind: string }).kind).toBe('tip')
    render({ away: true })
    await new Promise((done) => setTimeout(done, 450))
    signIn()
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    expect(opened[1]!.intent).toBeUndefined()
    vi.restoreAllMocks()
  })

  it("the bar's testnet line is not drawn, and the note is", () => {
    reading.value = { auth: 'signed-in', available: null, status: 'ready' }
    render({ away: true, note: 'Tips go to Tomás.' })
    expect(host.querySelector('.qt-read__testnet-first')).toBeNull()
    expect(host.querySelector('.qt-read__dock-note')?.textContent).toBe(
      'Tips go to Tomás.'
    )
    render({ away: false, note: null })
    expect(host.querySelector('.qt-read__testnet-first')).not.toBeNull()
    expect(host.querySelector('.qt-read__dock-note')).toBeNull()
  })
})
