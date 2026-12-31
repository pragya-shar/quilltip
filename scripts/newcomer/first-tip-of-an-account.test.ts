// @vitest-environment happy-dom
/**
 * The first tip's sheet can tell of another press than the one that opened it:
 * the tip under way, by its writer, its article and its amount. That belongs
 * to the account of that tip, so nothing of it stays in the page once that
 * account is signed out here or another one has come. The account that the tip
 * itself makes is its own.
 */
import { act, createElement as h, Suspense } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { flushSync } from 'react-dom'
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
import {
  PrivateView,
  VisiblePair,
  type Visibility,
} from '@/lib/auth/privateView'
import { paymentsStore } from '@/lib/payments/store'
import { firstTipUnderWay, firstTipWriter } from '@/shell/firstTip'
import {
  NewcomerError,
  installNewcomerServices,
  type GiftResult,
  type NewcomerServices,
  type OpenedAccount,
} from '@/components/newcomer/services'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import {
  SELF_CLOSE_HOLD_MS,
  clickPasses,
  resetPresses,
} from '@/system/pressGuard'

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
env.IS_REACT_ACT_ENVIRONMENT = true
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
/** The press whose tip is the first one, and a later one on another article. */
const FIRST = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: money(100),
  writer: 'Tomás Reyes',
})!
const LATER = tipIntent({
  path: '/mara/notes',
  articleId: 'a2',
  passage: null,
  amount: money(1000),
  writer: 'Mara Ito',
})!
/** Another line of the first one's article. */
const LINE_OF_IT = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'And more.', startOffset: 16, endOffset: 25 },
  amount: money(1000),
  writer: 'Tomás Reyes',
})!
/** That line, for the first one's amount. */
const LINE_FOR_THE_SAME = tipIntent({ ...LINE_OF_IT, amount: money(100) })!
/** The first one's own line, for another amount. */
const MORE_FOR_IT = tipIntent({ ...FIRST, amount: money(1000) })!
/** Whatever would tell of the first press. */
const TELLS = /Tomás|The Ledger|\/tomas|It is the line|\$1\b/

const answer = {
  openAccount: (): Promise<OpenedAccount> =>
    Promise.resolve({ account: 'a', user: 'reader-1' }),
  grantGift: (): Promise<GiftResult> => Promise.resolve({ ok: true }),
}
const defaults = { ...answer }
const createPasskey = vi.fn(async () => ({ passkey: 'pk' }))
const services: NewcomerServices = {
  support: () => 'yes',
  prepare: async () => ({
    ...{ create: 'c', mode: 'grant' as const },
    ...{ gift: money(500), perTip: money(1000) },
  }),
  notePress: async () => 0.12,
  createPasskey,
  openAccount: () => answer.openAccount(),
  signInWithPasskey: () => new Promise(() => {}),
  deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
  grantGift: () => answer.grantGift(),
  registerGiftKey: async () => ({ ok: true }),
  giftKey: async () => ({ held: false }) as const,
  account: () => 'a',
  forgetGiftKey: async () => {},
}

let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
beforeAll(async () => {
  installNewcomerServices(services)
  FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody')).default
})

type Page = { view: Visibility; pair: string | null }
const NOBODY: Page = { view: 'signed-out', pair: null }
const as = (user: string, view: Visibility = 'current'): Page => ({
  ...{ view, pair: `${user}|s-${user}` },
})
let root: Root
let page: Page
let sheet: { key: string; intent: unknown; open: boolean } | null
/** As the page's sheets do: a close draws the sheet closing, still there. */
const close = vi.fn(() => {
  if (sheet) sheet = { ...sheet, open: false }
})

const draw = () =>
  root.render(
    h(
      VisiblePair.Provider,
      { value: page.pair },
      h(
        PrivateView.Provider,
        { value: page.view },
        sheet &&
          h(
            Suspense,
            { fallback: null },
            h(FirstTip, {
              key: sheet.key,
              props: { intent: sheet.intent, articleTitle: 'The Ledger' },
              ...{ close, open: sheet.open, openingKey: 1, footer: null },
            } as never)
          )
      )
    )
  )
const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
  })
/** The page's own state, and the sign-in this browser holds. */
const become = async (next: Page, stored = next.pair) => {
  page = next
  paymentsStore.setSession(stored)
  await act(async () => draw())
  await settle()
}
/** One commit and nothing after it: what the browser would draw. */
const inOneCommit = (next: Page, stored = next.pair) => {
  page = next
  paymentsStore.setSession(stored)
  env.IS_REACT_ACT_ENVIRONMENT = false
  flushSync(draw)
  env.IS_REACT_ACT_ENVIRONMENT = true
}
const opens = async (key: string, intent: unknown) => {
  sheet = { key, intent, open: true }
  await act(async () => draw())
  await settle()
}
const said = () => document.body.innerHTML
const words = () => document.body.textContent ?? ''
const view = () =>
  document.querySelector('[data-view]')?.getAttribute('data-view') ?? null
const button = (name: string) =>
  [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === name
  )
/** Its passkey is made; the sheet closes for the wait. */
const firstTip = async () => {
  await opens('first', FIRST)
  await act(async () => pageFlow(services).create())
  await settle()
  sheet = null
  await act(async () => draw())
  close.mockClear()
}
const never = () => new Promise<never>(() => {})
/** Whether the page under the sheet takes a finger's press, and a key's. */
const taken = () =>
  [true, false].map((finger) =>
    clickPasses(document.body, performance.now(), finger)
  )
let clock = 0
const passes = (ms: number) => void (clock += ms)

beforeEach(() => {
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  sheet = null
  page = NOBODY
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
  paymentsStore.setSession(null)
  const now = performance.now.bind(performance)
  clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now() + clock)
})
afterEach(async () => {
  await act(async () => root.unmount())
  Object.assign(answer, defaults)
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  resetPresses()
  vi.restoreAllMocks()
  close.mockClear()
  createPasskey.mockClear()
  paymentsStore.setSession(null)
  document.body.innerHTML = ''
})

/** The two ways it tells of the first press, for its account. */
const WAYS = {
  'while its money is on its way': () => (answer.grantGift = never),
  'once it was not sent': () =>
    (answer.grantGift = async () => ({ ok: false, reason: 'network' })),
}
const opensLater = async (way: keyof typeof WAYS, later = LATER) => {
  WAYS[way]()
  answer.openAccount = async () => {
    paymentsStore.setSession('reader-1|s-reader-1')
    return { account: 'a', user: 'reader-1' }
  }
  await firstTip()
  await become(as('reader-1'))
  await opens('later', later)
  expect(said()).toMatch(TELLS)
  expect(close).not.toHaveBeenCalled()
}

const [ON_ITS_WAY, NOT_SENT] = Object.keys(WAYS) as (keyof typeof WAYS)[]
describe.each([
  [`another article ${ON_ITS_WAY}`, ON_ITS_WAY!, LATER],
  [`another article ${NOT_SENT}`, NOT_SENT!, LATER],
  [`another line of its article ${ON_ITS_WAY}`, ON_ITS_WAY!, LINE_OF_IT],
  [`another line of its article ${NOT_SENT}`, NOT_SENT!, LINE_OF_IT],
  [`its own line, for more, ${NOT_SENT}`, NOT_SENT!, MORE_FOR_IT],
])('opened from %s', (_name, way, later) => {
  it.each<[string, Page, string | null]>([
    ['signed out in another tab', NOBODY, null],
    [
      'the server ended the sign-in, and this browser still holds it',
      ...([NOBODY, as('reader-1').pair] as const),
    ],
    ['another account came', as('reader-2'), as('reader-2').pair],
  ])(
    '%s: nothing of the tip is in the page in the same commit, the sheet closes once, and the page takes no press for a second',
    async (_, next, stored) => {
      await opensLater(way, later)
      inOneCommit(next, stored)
      expect(said()).not.toMatch(TELLS)
      await settle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(taken()).toEqual([false, false])
      // Also in the closing sheet, and whoever comes next.
      await become(as('reader-1'))
      expect(said()).not.toMatch(TELLS)
      expect(close).toHaveBeenCalledTimes(1)
      passes(SELF_CLOSE_HOLD_MS + 1)
      expect(taken()).toEqual([true, true])
    }
  )

  it('while the page asks again whether the sign-in stands: nothing of the tip; then it is as it was, and takes no press for a second', async () => {
    await opensLater(way, later)
    const before = words()
    inOneCommit(as('reader-1', 'checking'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    await become(as('reader-1'))
    expect(words()).toBe(before)
    const leaves = () => button('Keep reading') ?? button('Not now')
    const press = () => act(async () => leaves()!.click())
    passes(SELF_CLOSE_HOLD_MS - 100)
    await press()
    expect(close).not.toHaveBeenCalled()
    passes(101)
    await press()
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('the account that the first tip makes', () => {
  it('is its own: the page hears of it first, then the flow, and the sheet stays open', async () => {
    let made!: (account: OpenedAccount) => void
    answer.openAccount = () => new Promise((done) => (made = done))
    answer.grantGift = never
    await firstTip()
    await opens('later', LATER)
    expect(view()).toBe('still-opening')
    const before = words()
    // Whose it is, nobody knows yet: it may be another tab's sign-in.
    await become(as('reader-1'))
    expect(said()).not.toMatch(TELLS)
    expect(close).not.toHaveBeenCalled()
    await act(async () => made({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(words()).toBe(before)
    expect(close).not.toHaveBeenCalled()
  })

  it('is its own: the flow hears of it first, then the page, and the sheet stays open', async () => {
    let made!: (account: OpenedAccount) => void
    answer.openAccount = () => new Promise((done) => (made = done))
    answer.grantGift = never
    await firstTip()
    await opens('later', LATER)
    const before = words()
    paymentsStore.setSession('reader-1|s-reader-1')
    await act(async () => made({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(close).not.toHaveBeenCalled()
    // Stored here, and the server has not answered yet.
    await become(as('reader-1', 'signed-out'))
    await become(as('reader-1', 'checking'))
    await become(as('reader-1'))
    expect(words()).toBe(before)
    expect(close).not.toHaveBeenCalled()
  })

  it('is not known yet, and the same tip was pressed again: nothing of it beside a sign-in of nobody knows whom, then the sheet goes on', async () => {
    let made!: (account: OpenedAccount) => void
    answer.openAccount = () => new Promise((done) => (made = done))
    answer.grantGift = never
    await firstTip()
    await opens('again', FIRST)
    expect(view()).toBe('still-opening')
    expect(said()).toMatch(TELLS)
    inOneCommit(as('reader-1'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).not.toHaveBeenCalled()
    await act(async () => made({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(said()).toMatch(TELLS)
    expect(close).not.toHaveBeenCalled()
  })

  it('is another one than the one the page has by then: nothing of the tip, and the sheet closes', async () => {
    let made!: (account: OpenedAccount) => void
    answer.openAccount = () => new Promise((done) => (made = done))
    answer.grantGift = never
    await firstTip()
    await opens('later', LATER)
    await become(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
    await act(async () => made({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(said()).not.toMatch(TELLS)
    expect(close).toHaveBeenCalled()
  })

  it('was never confirmed, and nobody is signed in: the sheet tells the reader who pressed', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    await firstTip()
    await opens('later', LATER)
    expect(view()).toBe('account-failed')
    expect(said()).toMatch(TELLS)
    // Another tab signs somebody in.
    inOneCommit(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe('a new press after the account has left', () => {
  it('on another article than a first tip that was not sent: its own start, with nothing of that tip', async () => {
    await opensLater('once it was not sent')
    sheet = null
    await become(NOBODY)
    close.mockClear()
    await opens('newest', LATER)
    expect(close).not.toHaveBeenCalled()
    expect(view()).toBe('start')
    expect(button('Create a passkey and tip $10')).toBeDefined()
    expect(said()).not.toMatch(TELLS)
    expect(createPasskey).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['another line', LINE_OF_IT, 'And more.', /It is the line|\$1\b/],
    ['another amount on its line', MORE_FOR_IT, 'It is the line.', /\$1\b/],
    [
      'another line, for the same amount',
      ...([LINE_FOR_THE_SAME, 'And more.', /It is the line/] as const),
    ],
  ])(
    'on the article of a first tip that was not sent, with %s: its own start, never that tip',
    async (_, next, line, earlier) => {
      await opensLater('once it was not sent')
      sheet = null
      await become(NOBODY)
      close.mockClear()
      await opens('newest', next)
      expect(close).not.toHaveBeenCalled()
      expect(view()).toBe('start')
      const amount = next.amount.short
      expect(button(`Create a passkey and tip ${amount}`)).toBeDefined()
      expect(words()).toContain(line)
      expect(said()).not.toMatch(earlier)
      await act(async () => pageFlow(services).create())
      expect(pageFlow(services).intent()).toEqual(next)
    }
  )

  it('while the first tip is still on its way: nothing of it, and that tip goes on', async () => {
    await opensLater('while its money is on its way')
    sheet = null
    await become(NOBODY)
    close.mockClear()
    await opens('newest', LATER)
    expect(said()).not.toMatch(TELLS)
    expect(close).toHaveBeenCalledTimes(1)
    expect(taken()).toEqual([true, true])
    expect(pageFlow(services).intent()).toEqual(FIRST)
    expect(firstTipUnderWay()).toBe(true)
  })
})

describe('on the first tip’s own article', () => {
  it('a sign-out leaves the sheet as it was: it tells of this press', async () => {
    answer.openAccount = async () => {
      paymentsStore.setSession('reader-1|s-reader-1')
      return { account: 'a', user: 'reader-1' }
    }
    answer.grantGift = async () => ({ ok: false, reason: 'network' })
    await firstTip()
    await become(as('reader-1'))
    await opens('again', FIRST)
    const before = words()
    expect(view()).toBe('refused')
    await become(NOBODY)
    expect(words()).toBe(before)
    expect(close).not.toHaveBeenCalled()
  })
})
