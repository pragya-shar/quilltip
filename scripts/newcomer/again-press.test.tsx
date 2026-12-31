// @vitest-environment happy-dom
/**
 * A view that says what became of the first tip can offer it again. Where
 * that press sends with no prompt between, the button comes by itself and
 * takes no press for a second, by pointer or by keyboard. Where the press
 * opens the system's prompt, it has no hold: the prompt is the reader's own
 * second step. Every other control of the view works at once.
 *
 * The flow's view is given here (a stand-in for `get`), so each view is drawn
 * as it is; the flow's own cases say what a press on each one sends.
 */
import { act, createElement as h, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTipWriter } from '@/shell/firstTip'
import { savedWords } from '@/shell/savedTipWords'
import {
  installNewcomerServices,
  type NewcomerServices,
  type Offer,
} from '@/components/newcomer/services'
import type { View } from '@/components/newcomer/flow'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { words } from '@/components/newcomer/words'
import { SELF_CLOSE_HOLD_MS, resetPresses } from '@/system/pressGuard'
import { tokenNames } from '../payments/sessionToken'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
  usePathname: () => '/tomas/ledger',
  useSearchParams: () => new URLSearchParams(),
}))

const money = (cents: number) => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
  short: `$${cents / 100}`,
})
const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: money(100),
  writer: 'Tomás Reyes',
})!
const GRANT: Offer = { mode: 'grant', gift: money(500), perTip: money(500) }
const SAVE: Offer = { ...GRANT, mode: 'save', days: 7 }
const services = {
  support: () => 'yes',
  prepare: async () => ({ create: 'c', ...GRANT }),
  notePress: async () => 0.12,
  account: () => 'acct',
  pageReader: () => 'acct',
  forgetGiftKey: async () => {},
} as unknown as NewcomerServices

/** The page's clock: still, and moved by the case. */
let clock = 0
const later = (ms: number) => {
  clock += ms
}
/** The frames the page asked for. The browser paints after it ran them. */
let frames = new Map<number, FrameRequestCallback>()
const paints = () =>
  act(async () => {
    const asked = [...frames.values()]
    frames.clear()
    for (const frame of asked) frame(clock)
  })
const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
  })

let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
beforeAll(async () => {
  installNewcomerServices(services)
  FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody')).default
})
let root: Root | null = null
beforeEach(() => {
  clock = 50_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  resetPresses()
  tokenNames(null)
  frames = new Map()
  let asked = 0
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
    frames.set(++asked, frame)
    return asked
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetPresses()
  document.body.innerHTML = ''
})

/** What the flow answers about the view, where the sheet asks it. */
type Says = {
  offer?: Offer
  retrySignsIn?: boolean
  canSignInAgain?: boolean
  renewal?: { looked: boolean; found: boolean; busy: boolean }
}
type Shown = {
  view: View
  /** The button that asks again, and another control beside it. */
  again: string
  other: string
  says?: Says
}
const TIP = '$1'
/** The press sends again with no prompt between. */
const SENDS: Record<string, Shown> = {
  'the account did not answer': {
    view: { name: 'account-failed', reason: 'unknown' },
    again: words.tryAgain,
    other: words.keepReading,
  },
  'nothing answered, and the tip was not sent': {
    view: { name: 'refused', reason: 'network' },
    again: words.tryTip(TIP),
    other: words.notNow,
  },
  'the gift did not answer': {
    view: { name: 'refused', reason: 'unanswered' },
    again: words.tryTip(TIP),
    other: words.notNow,
  },
  'the account is not open yet': {
    view: { name: 'refused', reason: 'not-open' },
    again: words.tryTip(TIP),
    other: words.notNow,
  },
  'practice money could not be checked': {
    view: { name: 'refused', reason: 'retry-later' },
    again: words.tryTip(TIP),
    other: words.keepReading,
  },
  'the fee is above what Quilltip pays': {
    view: { name: 'refused', reason: 'fee' },
    again: words.tryTip(TIP),
    other: words.keepReading,
  },
  'the account was not made': {
    view: { name: 'refused', reason: 'account-failed' },
    again: words.tryAgain,
    other: words.keepReading,
  },
  'the account’s fee was too high': {
    view: { name: 'refused', reason: 'account-fee' },
    again: words.tryAgain,
    other: words.keepReading,
  },
  'a tip to save, and nothing answered': {
    view: { name: 'refused', reason: 'network' },
    again: words.tryAgain,
    other: words.keepReading,
    says: { offer: SAVE },
  },
  'a tip to save, and the network is cheap again': {
    view: { name: 'refused', reason: 'save-closed' },
    again: words.getGift('$5', TIP),
    other: words.keepReading,
  },
  'too expensive now, and the tip can be saved': {
    view: { name: 'refused', reason: 'fee' },
    again: savedWords.save(TIP),
    other: words.notNow,
    says: { offer: SAVE },
  },
}
/** The press opens the system's prompt (a passkey sign-in). */
const PROMPTS: Record<string, Shown> = {
  'the account’s time to be asked for has come': {
    view: { name: 'account-wait', retryAt: 0 },
    again: words.signInAndTip(TIP),
    other: words.keepReading,
  },
  'the passkey was not used': {
    view: { name: 'account-elsewhere' },
    again: words.tryAgain,
    other: words.keepReading,
  },
  'the account did not answer twice': {
    view: { name: 'account-failed', reason: 'unknown' },
    again: words.signInAndTip(TIP),
    other: words.keepReading,
    says: { retrySignsIn: true },
  },
  'the tip needs a new sign-in': {
    view: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
    again: words.signInAndTip(TIP),
    other: words.keepReading,
    says: { canSignInAgain: true },
  },
  'the key is past its time': {
    view: { name: 'refused', reason: 'sign-in-again', why: 'renewal' },
    again: words.confirmPasskey,
    other: words.keepReading,
    says: { renewal: { looked: true, found: true, busy: false } },
  },
  'a tip to save needs a new sign-in': {
    view: { name: 'refused', reason: 'sign-in-again', why: 'signed-out' },
    again: words.confirmPasskey,
    other: words.keepReading,
    says: { offer: SAVE, canSignInAgain: true },
  },
}
/** A view with nothing to ask again: "Keep reading" alone. */
const NOTHING: Shown = {
  view: { name: 'refused', reason: 'other-account' },
  again: '',
  other: words.keepReading,
}

const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === name
  )
  if (!found) throw new Error(`no "${name}": ${document.body.textContent}`)
  return found
}
/** A click, pressed now on the page's clock. */
const press = (name: string, by: 'pointer' | 'key') =>
  act(async () => {
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: by === 'pointer' ? 1 : 0,
    })
    Object.defineProperty(event, 'timeStamp', { value: clock })
    button(name).dispatchEvent(event)
  })
const primaries = () =>
  [
    ...document.querySelectorAll(
      '.qt-newcomer__actions button[data-variant="primary"]'
    ),
  ].map((b) => b.textContent?.trim())

/** The flow says `shown` from now on. */
const says = ({ view, says: answers = {} }: Shown) => {
  const flow = pageFlow(services)
  vi.spyOn(flow, 'get').mockReturnValue(view)
  vi.spyOn(flow, 'offer').mockReturnValue(answers.offer ?? GRANT)
  vi.spyOn(flow, 'retryEnded').mockReturnValue(false)
  vi.spyOn(flow, 'accountRetried').mockReturnValue(false)
  vi.spyOn(flow, 'retrySignsIn').mockReturnValue(answers.retrySignsIn === true)
  vi.spyOn(flow, 'canSignInAgain').mockReturnValue(
    answers.canSignInAgain === true
  )
  vi.spyOn(flow, 'renewal').mockReturnValue(answers.renewal ?? null)
}
/** The sheet with the view the flow says. `byItself`: the first tip opened
 * it. `painted`: the browser has drawn this opening. */
const draws = async ({ byItself = false, painted = true } = {}) => {
  const flow = pageFlow(services)
  const retry = vi.spyOn(flow, 'retry').mockImplementation(() => {})
  const close = vi.fn()
  const sheet = () =>
    h(
      Suspense,
      { fallback: null },
      h(FirstTip, {
        // A new object each time: the same sheet, drawn again.
        props: { intent, signedIn: true, byItself },
        close,
      } as never)
    )
  await act(async () => root!.render(sheet()))
  await settle()
  if (painted) await paints()
  const again = async () => {
    await act(async () => root!.render(sheet()))
    await settle()
  }
  return { retry, close, again }
}

describe.each(Object.entries(SENDS))(
  'asked again with no prompt between: %s',
  (_, shown) => {
    it.each(['pointer', 'key'] as const)(
      'in the sheet that the first tip opened by itself, it takes no press for a second (%s), and the other control works at once',
      async (by) => {
        says(shown)
        const { retry, close } = await draws({ byItself: true })
        const first = primaries()
        await press(shown.again, 'pointer')
        await press(shown.again, 'key')
        later(SELF_CLOSE_HOLD_MS - 1)
        await press(shown.again, by)
        const held = retry.mock.calls.length
        await press(shown.other, by)
        const closed = close.mock.calls.length
        later(1)
        await press(shown.again, by)
        expect({ first, held, closed, sent: retry.mock.calls.length }).toEqual({
          first: [shown.again],
          held: 0,
          closed: 1,
          sent: 1,
        })
      }
    )

    it('where it comes in a sheet that the reader has seen, it takes no press for a second', async () => {
      says(NOTHING)
      const { retry, again } = await draws()
      const before = primaries()
      later(5_000)
      says(shown)
      await again()
      await press(shown.again, 'pointer')
      await press(shown.again, 'key')
      later(SELF_CLOSE_HOLD_MS - 1)
      await press(shown.again, 'key')
      const held = retry.mock.calls.length
      later(1)
      await press(shown.again, 'key')
      expect({ before, held, sent: retry.mock.calls.length }).toEqual({
        before: [NOTHING.other],
        held: 0,
        sent: 1,
      })
    })

    it('in the first drawing of a sheet that the reader’s own press opened, a tap and the keyboard press it at once', async () => {
      says(shown)
      const { retry } = await draws({ painted: false })
      await press(shown.again, 'pointer')
      await press(shown.again, 'key')
      expect(retry).toHaveBeenCalledTimes(2)
    })
  }
)

describe.each(Object.entries(PROMPTS))(
  'asked again through the system’s prompt: %s',
  (_, shown) => {
    it('has no hold, also in the sheet that the first tip opened by itself', async () => {
      says(shown)
      const { retry, close } = await draws({ byItself: true })
      const first = primaries()
      await press(shown.again, 'pointer')
      await press(shown.again, 'key')
      await press(shown.other, 'pointer')
      expect({
        first,
        asked: retry.mock.calls.length,
        closed: close.mock.calls.length,
      }).toEqual({ first: [shown.again], asked: 2, closed: 1 })
    })
  }
)

it.each([
  [
    'practice money could not be checked',
    'nothing answered, and the tip was not sent',
  ],
  ['the account was not made', 'the account’s fee was too high'],
  // Two views of the sheet, each with its "Try again".
  ['the account did not answer', 'the account was not made'],
  ['a tip to save, and nothing answered', 'the account was not made'],
])(
  'one view’s button is not kept as the next one’s: "%s", then "%s" with the same words in the same place, each has its own hold',
  async (first, second) => {
    const [one, two] = [SENDS[first]!, SENDS[second]!]
    says(one)
    const { retry, again } = await draws({ byItself: true })
    later(SELF_CLOSE_HOLD_MS)
    says(two)
    await again()
    await press(two.again, 'key')
    const held = retry.mock.calls.length
    later(SELF_CLOSE_HOLD_MS)
    await press(two.again, 'key')
    expect({
      sameWords: one.again === two.again,
      held,
      sent: retry.mock.calls.length,
    }).toEqual({ sameWords: true, held: 0, sent: 1 })
  }
)

it('the account opens late, and "Try again" becomes "Try again: tip $1" under the reader: it takes no press for a second', async () => {
  // The flow does this by itself when the account's late answer comes.
  says(SENDS['the account did not answer']!)
  const { retry, again } = await draws({ byItself: true })
  later(5_000)
  const next = SENDS['nothing answered, and the tip was not sent']!
  says(next)
  await again()
  await press(next.again, 'pointer')
  await press(next.again, 'key')
  later(SELF_CLOSE_HOLD_MS - 1)
  await press(next.again, 'key')
  const held = retry.mock.calls.length
  later(1)
  await press(next.again, 'key')
  expect({ held, sent: retry.mock.calls.length }).toEqual({ held: 0, sent: 1 })
})
