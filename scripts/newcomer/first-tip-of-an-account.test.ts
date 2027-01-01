// @vitest-environment happy-dom
/**
 * The first tip's sheet can tell of an earlier press: the tip under way, or how
 * it ended. That belongs to the account of that tip, so nothing of it stays in
 * the page once that account is signed out here or another one has come, also
 * when the next reader presses the very same tip. The account that the tip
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
import {
  FIRST_TIP_SHEET,
  firstTipUnderWay,
  firstTipWriter,
} from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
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
  signIn: (): Promise<OpenedAccount> => new Promise(() => {}),
}
const defaults = { ...answer }
const createPasskey = vi.fn(async () => ({ passkey: 'pk' }))
const signInWithPasskey = vi.fn(() => answer.signIn())
const grantGift = vi.fn(() => answer.grantGift())
const services: NewcomerServices = {
  support: () => 'yes',
  prepare: async () => ({
    ...{ create: 'c', mode: 'grant' as const },
    ...{ gift: money(500), perTip: money(1000) },
  }),
  notePress: async () => 0.12,
  createPasskey,
  openAccount: () => answer.openAccount(),
  signInWithPasskey,
  deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
  grantGift,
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
let sheet: { key: string; props: object; open: boolean } | null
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
              props: sheet.props,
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
const opens = async (key: string, intent: unknown, more: object = {}) => {
  const props = { intent, articleTitle: 'The Ledger', ...more }
  sheet = { key, props, open: true }
  await act(async () => draw())
  await settle()
}
/** The sheet that the first tip opened by itself, with what it gave it. */
const opensItself = async (key = 'itself') => {
  const entry = sheetStack.get().find(({ open }) => open)
  expect(entry?.id).toBe(FIRST_TIP_SHEET)
  sheet = { key, props: entry!.props as object, open: true }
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
  // Only the case moves it: real time would use up the room before a hold ends.
  const start = performance.now()
  clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => start + clock)
})
afterEach(async () => {
  await act(async () => root.unmount())
  Object.assign(answer, defaults)
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  resetPresses()
  sheetStack.closeAll()
  vi.restoreAllMocks()
  close.mockClear()
  createPasskey.mockClear()
  signInWithPasskey.mockClear()
  grantGift.mockClear()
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

/** How a first tip can have ended, and whose it is by then. */
const signedIn = async (): Promise<OpenedAccount> => {
  paymentsStore.setSession('reader-1|s-reader-1')
  return { account: 'a', user: 'reader-1' }
}
const ENDS = {
  'that was not sent': async () => {
    answer.openAccount = signedIn
    answer.grantGift = async () => ({ ok: false, reason: 'network' })
    await firstTip()
    return 'refused'
  },
  'that was refused for that moment': async () => {
    answer.openAccount = signedIn
    answer.grantGift = async () => ({ ok: false, reason: 'rate-limited' })
    await firstTip()
    return 'refused'
  },
  'whose account did not open': async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('network'))
    await firstTip()
    return 'account-failed'
  },
  'whose account may still open': async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('expired'))
    answer.signIn = () =>
      Promise.reject(
        new NewcomerError('not-yet', undefined, { retryAt: Date.now() })
      )
    await firstTip()
    await act(async () => pageFlow(services).retry())
    await settle()
    return 'account-wait'
  },
  'whose account is on another phone': async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('expired'))
    answer.signIn = () => Promise.reject(new NewcomerError('account-elsewhere'))
    await firstTip()
    await act(async () => pageFlow(services).retry())
    await settle()
    return 'account-elsewhere'
  },
  'on a page that is out of date': async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('page-retired'))
    await firstTip()
    return 'page-retired'
  },
}
type End = keyof typeof ENDS
const OF_READER_1 = Object.keys(ENDS).slice(0, 2) as End[]
const OF_NOBODY_KNOWN = Object.keys(ENDS).slice(2) as End[]
/** It ended, and its own reader, where one is known, is here. */
const ended = async (how: End) => {
  const stopped = await ENDS[how]()
  if (OF_READER_1.includes(how)) await become(as('reader-1'))
  expect(pageFlow(services).get().name).toBe(stopped)
  close.mockClear()
  signInWithPasskey.mockClear()
  grantGift.mockClear()
  return stopped
}
/** The sheet has its own start for the tip, with nothing of a run before. */
const itsOwnStart = () => {
  expect(close).not.toHaveBeenCalled()
  expect(view()).toBe('start')
  expect(button('Create a passkey and tip $1')).toBeDefined()
  expect(words()).not.toContain('Try again')
  expect(words()).not.toMatch(/not sent|did not answer|not open|Sign in and/)
}

describe('the very same tip, pressed after a first tip', () => {
  it.each([...OF_READER_1, ...OF_NOBODY_KNOWN])(
    '%s, by another reader: their own start, and nothing goes on for the reader before',
    async (how) => {
      await ended(how)
      await become(as('reader-2'))
      await opens('newest', FIRST)
      itsOwnStart()
      expect(pageFlow(services).owner()).toBeNull()
      expect(createPasskey).toHaveBeenCalledTimes(1)
      answer.openAccount = never
      await act(async () => button('Create a passkey and tip $1')!.click())
      expect(createPasskey).toHaveBeenCalledTimes(2)
      expect(signInWithPasskey).not.toHaveBeenCalled()
      expect(grantGift).not.toHaveBeenCalled()
    }
  )

  it.each(OF_READER_1)(
    '%s, by somebody nobody knows, after its reader signed out: their own start',
    async (how) => {
      await ended(how)
      await become(NOBODY)
      await opens('newest', FIRST)
      itsOwnStart()
      expect(signInWithPasskey).not.toHaveBeenCalled()
    }
  )

  it.each(OF_NOBODY_KNOWN)(
    '%s, with nobody signed in: how that ended, as before',
    async (how) => {
      const stopped = await ended(how)
      await opens('again', FIRST)
      expect(view()).toBe(stopped)
      expect(close).not.toHaveBeenCalled()
    }
  )

  it('that was not sent, by its own reader: how that ended, and Try again sends it for them', async () => {
    await ended('that was not sent')
    await opens('again', FIRST)
    expect(view()).toBe('refused')
    answer.grantGift = never
    await act(async () => button('Try again: tip $1')!.click())
    expect(grantGift).toHaveBeenCalledTimes(1)
    expect(pageFlow(services).owner()).toBe('reader-1')
  })

  it.each([
    ['another reader', as('reader-2')],
    ['somebody nobody knows', NOBODY],
  ])(
    'that is still on its way, by %s: nothing of it, and it goes on, sent once',
    async (_, next) => {
      let sent!: (result: GiftResult) => void
      answer.openAccount = signedIn
      answer.grantGift = () => new Promise((done) => (sent = done))
      await firstTip()
      await become(as('reader-1'))
      await become(next)
      await opens('newest', FIRST)
      expect(said()).not.toMatch(TELLS)
      expect(close).toHaveBeenCalledTimes(1)
      expect(taken()).toEqual([true, true])
      expect(pageFlow(services).intent()).toEqual(FIRST)
      expect(firstTipUnderWay()).toBe(true)
      await act(async () => sent({ ok: true }))
      await settle()
      expect(grantGift).toHaveBeenCalledTimes(1)
      expect(createPasskey).toHaveBeenCalledTimes(1)
    }
  )

  it('whose account did not open, while the page asks who is signed in: nothing of it; then their own start is a new press', async () => {
    await ended('whose account did not open')
    await become(as('reader-2', 'checking'))
    await opens('newest', FIRST)
    expect(said()).not.toMatch(TELLS)
    expect(words()).not.toMatch(/not open/)
    expect(close).not.toHaveBeenCalled()
    await become(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
  })
})

describe('an open sheet that tells how the very same tip ended', () => {
  const WAYS_IN = {
    'opened by the tip itself': () => opensItself(),
    'opened by a press': () => opens('again', FIRST),
  }
  const opened = Object.keys(WAYS_IN) as (keyof typeof WAYS_IN)[]
  const after = (ends: End[]) =>
    ends.flatMap((how) => opened.map((by) => [how, by] as const))

  it.each(
    after(OF_READER_1).flatMap(([how, by]) => [
      [how, by, 'another account came', as('reader-2'), undefined] as const,
      [how, by, 'signed out in another tab', NOBODY, undefined] as const,
      [
        how,
        by,
        'the server ended the sign-in, and this browser still holds it',
        NOBODY,
        as('reader-1').pair,
      ] as const,
    ])
  )(
    '%s, %s; %s: nothing of it in the same commit, the sheet closes once, and the page takes no press for a second',
    async (how, by, _, next, stored) => {
      await ended(how)
      await WAYS_IN[by]()
      expect(view()).toBe('refused')
      inOneCommit(next, stored)
      expect(said()).not.toMatch(TELLS)
      await settle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(taken()).toEqual([false, false])
      await become(as('reader-1'))
      expect(said()).not.toMatch(TELLS)
      passes(SELF_CLOSE_HOLD_MS + 1)
      expect(taken()).toEqual([true, true])
    }
  )

  it.each(after(OF_NOBODY_KNOWN))(
    '%s, %s: it stays while nobody is signed in, and closes once an account comes that is not the tip’s',
    async (how, by) => {
      const stopped = await ended(how)
      await WAYS_IN[by]()
      expect(view()).toBe(stopped)
      inOneCommit(as('reader-2'))
      expect(said()).not.toMatch(TELLS)
      await settle()
      expect(close).toHaveBeenCalledTimes(1)
      expect(taken()).toEqual([false, false])
      expect(signInWithPasskey).not.toHaveBeenCalled()
    }
  )

  it.each(opened)(
    '%s, while the page asks again whether the sign-in stands: nothing of it; then it is as it was, and takes no press for a second',
    async (by) => {
      await ended('that was not sent')
      await WAYS_IN[by]()
      const before = words()
      inOneCommit(as('reader-1', 'checking'))
      expect(said()).not.toMatch(TELLS)
      await settle()
      await become(as('reader-1'))
      expect(words()).toBe(before)
      const press = () => act(async () => button('Not now')!.click())
      passes(SELF_CLOSE_HOLD_MS - 100)
      await press()
      expect(close).not.toHaveBeenCalled()
      passes(101)
      await press()
      expect(close).toHaveBeenCalledTimes(1)
    }
  )

  it('that the tip opened after another account came: nothing of it, no start that nobody pressed for, and the page takes the next press', async () => {
    await ended('that was not sent')
    await become(as('reader-2'))
    await opensItself()
    expect(said()).not.toMatch(TELLS)
    expect(view()).toBeNull()
    expect(close).toHaveBeenCalledTimes(1)
    expect(taken()).toEqual([true, true])
  })
})

describe('the sheet of the reader who pressed', () => {
  /** The body on the screen now: the same element, never taken out. */
  const body = () => document.querySelector('.qt-newcomer')
  const throughItsOwnSignIn = async (check: () => void) => {
    for (const visibility of ['signed-out', 'checking', 'current'] as const) {
      inOneCommit(as('reader-1', visibility))
      check()
      await settle()
      check()
    }
  }

  it('stays in the page through the tip’s own sign-in, whoever hears of it first', async () => {
    let made!: (account: OpenedAccount) => void
    answer.openAccount = () => new Promise((done) => (made = done))
    answer.grantGift = never
    await opens('first', FIRST)
    await act(async () => pageFlow(services).create())
    const drawn = body()
    expect(drawn?.isConnected).toBe(true)
    await throughItsOwnSignIn(() => expect(body()).toBe(drawn))
    await act(async () => made({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(body()).toBe(drawn)
    expect(close).not.toHaveBeenCalled()
  })

  it.each([
    ['another account came', as('reader-2')],
    ['its reader signed out', NOBODY],
  ])(
    'stays in the page as well where its own start came after a first tip that was not sent, and %s',
    async (_, next) => {
      await ended('that was not sent')
      await become(next)
      await opens('newest', FIRST)
      itsOwnStart()
      await become(NOBODY)
      const drawn = body()
      expect(drawn?.isConnected).toBe(true)
      let made!: (account: OpenedAccount) => void
      answer.openAccount = () => new Promise((done) => (made = done))
      answer.grantGift = never
      await act(async () => pageFlow(services).create())
      await throughItsOwnSignIn(() => expect(body()).toBe(drawn))
      await act(async () => made({ account: 'a', user: 'reader-1' }))
      await settle()
      expect(body()).toBe(drawn)
      expect(close).not.toHaveBeenCalled()
    }
  )

  it('is that of whoever presses in it: an account that was here before the press, and left, had no part in it', async () => {
    page = as('reader-2')
    paymentsStore.setSession(page.pair)
    await opens('first', FIRST)
    itsOwnStart()
    await become(NOBODY)
    let made!: () => void
    createPasskey.mockImplementationOnce(
      () => new Promise((done) => (made = () => done({ passkey: 'pk' })))
    )
    const drawn = body()
    await act(async () => pageFlow(services).create())
    await settle()
    expect(pageFlow(services).get().name).toBe('prompting')
    expect(body()).toBe(drawn)
    expect(drawn?.isConnected).toBe(true)
    expect(close).not.toHaveBeenCalled()
    await act(async () => made())
  })

  it('is not one that still closes as another tip goes on: that one tells nothing of it', async () => {
    await opens('before', LATER)
    sheet = { ...sheet!, open: false }
    await act(async () => draw())
    answer.openAccount = never
    // The bar's own press, with no sheet.
    await act(async () => {
      pageFlow(services).open(FIRST)
      pageFlow(services).create()
    })
    await settle()
    expect(pageFlow(services).intent()).toEqual(FIRST)
    inOneCommit(as('reader-1'))
    expect(said()).not.toMatch(TELLS)
  })

  it('says at once that the tip was not sent, also before the page has the new sign-in, and takes the next press at once', async () => {
    await ENDS['that was not sent']()
    close.mockClear()
    await opensItself()
    const drawn = body()
    expect(view()).toBe('refused')
    await throughItsOwnSignIn(() => expect(body()).toBe(drawn))
    await act(async () => button('Not now')!.click())
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('asks to sign in again where the new sign-in is not here, and stays for the reader who comes back', async () => {
    // The account opened, and this browser holds no sign-in.
    await firstTip()
    await opensItself()
    expect(button('Sign in and tip $1')).toBeDefined()
    const drawn = body()
    await become(as('reader-1'))
    expect(body()).toBe(drawn)
    expect(close).not.toHaveBeenCalled()
    // Another one is not that reader.
    inOneCommit(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
  })

  it('asks to sign in again where the passkey named nobody, beside the sign-in that it made, until that one goes', async () => {
    answer.openAccount = async () => {
      paymentsStore.setSession('reader-1|s-reader-1')
      return { account: 'a' }
    }
    await firstTip()
    await opensItself()
    expect(button('Sign in and tip $1')).toBeDefined()
    const drawn = body()
    await throughItsOwnSignIn(() => expect(body()).toBe(drawn))
    expect(close).not.toHaveBeenCalled()
    inOneCommit(NOBODY)
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('where the passkey named nobody, and another account takes the place of the one that stood by, with no sign-out between: nothing of it, and it closes', async () => {
    answer.openAccount = async () => {
      paymentsStore.setSession('reader-1|s-reader-1')
      return { account: 'a' }
    }
    await firstTip()
    await opensItself()
    await become(as('reader-1'))
    expect(said()).toMatch(TELLS)
    inOneCommit(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).toHaveBeenCalledTimes(1)
    expect(taken()).toEqual([false, false])
    // Nor for the one that stood by, once the sheet has closed.
    await become(as('reader-1'))
    expect(said()).not.toMatch(TELLS)
    expect(signInWithPasskey).not.toHaveBeenCalled()
  })

  it('where another account takes the place of the one that stood by while its own Try again signs in: nothing of it until the flow knows whose it is', async () => {
    answer.openAccount = async () => {
      paymentsStore.setSession('reader-1|s-reader-1')
      return { account: 'a' }
    }
    let signs!: (account: OpenedAccount) => void
    answer.signIn = () => new Promise((done) => (signs = done))
    answer.grantGift = never
    await firstTip()
    await opensItself()
    await become(as('reader-1'))
    await act(async () => button('Sign in and tip $1')!.click())
    expect(said()).toMatch(TELLS)
    inOneCommit(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).not.toHaveBeenCalled()
    // The passkey was that account's: the tip is theirs.
    await act(async () => signs({ account: 'a', user: 'reader-2' }))
    await settle()
    expect(pageFlow(services).owner()).toBe('reader-2')
    expect(said()).toMatch(TELLS)
  })

  it('where the passkey named nobody, and the page asks again whether the sign-in stands: nothing of it, then it is as it was', async () => {
    answer.openAccount = async () => {
      paymentsStore.setSession('reader-1|s-reader-1')
      return { account: 'a' }
    }
    await firstTip()
    await opensItself()
    await become(as('reader-1'))
    const before = words()
    inOneCommit(as('reader-1', 'checking'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).not.toHaveBeenCalled()
    await become(as('reader-1'))
    expect(words()).toBe(before)
    expect(close).not.toHaveBeenCalled()
  })

  it('where the passkey named nobody, and the same tip is pressed anew by the account that is here: its own start', async () => {
    answer.openAccount = async () => {
      paymentsStore.setSession('reader-1|s-reader-1')
      return { account: 'a' }
    }
    await firstTip()
    await become(as('reader-1'))
    await opens('newest', FIRST)
    itsOwnStart()
  })

  it('stays while its own Try again signs in, and the page has that sign-in first', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('expired'))
    let signs!: (account: OpenedAccount) => void
    answer.signIn = () => new Promise((done) => (signs = done))
    answer.grantGift = never
    await firstTip()
    await opensItself()
    await act(async () => button('Sign in and tip $1')!.click())
    const drawn = body()
    expect(pageFlow(services).get().name).toBe('prompting')
    await throughItsOwnSignIn(() => expect(body()).toBe(drawn))
    await act(async () => signs({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(close).not.toHaveBeenCalled()
    expect(pageFlow(services).owner()).toBe('reader-1')
    expect(grantGift).toHaveBeenCalledTimes(1)
  })

  it('opened by a second press, and its Try again signs in: nothing beside a sign-in of nobody knows whom, then it goes on', async () => {
    answer.openAccount = () => Promise.reject(new NewcomerError('expired'))
    let signs!: (account: OpenedAccount) => void
    answer.signIn = () => new Promise((done) => (signs = done))
    answer.grantGift = never
    await firstTip()
    await opens('again', FIRST)
    await act(async () => button('Sign in and tip $1')!.click())
    inOneCommit(as('reader-1'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).not.toHaveBeenCalled()
    await act(async () => signs({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(close).not.toHaveBeenCalled()
    expect(grantGift).toHaveBeenCalledTimes(1)
  })

  it('signs in at its own Try again, and the same tip is pressed anew meanwhile: that press opens nothing, and the sign-in goes on', async () => {
    // The account opened, and this browser holds no sign-in.
    await firstTip()
    let signs!: (account: OpenedAccount) => void
    answer.signIn = () => new Promise((done) => (signs = done))
    answer.grantGift = never
    await opensItself()
    await act(async () => button('Sign in and tip $1')!.click())
    await opens('again', FIRST)
    expect(said()).not.toMatch(TELLS)
    expect(close).toHaveBeenCalledTimes(1)
    expect(pageFlow(services).get().name).toBe('prompting')
    expect(pageFlow(services).intent()).toEqual(FIRST)
    paymentsStore.setSession('reader-1|s-reader-1')
    await act(async () => signs({ account: 'a', user: 'reader-1' }))
    await settle()
    expect(signInWithPasskey).toHaveBeenCalledTimes(1)
    expect(createPasskey).toHaveBeenCalledTimes(1)
    expect(grantGift).toHaveBeenCalledTimes(1)
  })

  it('signed in as somebody else at its own Try again: nothing of the tip while the flow does not know, then its words for the reader who is here', async () => {
    // The account opened, and this browser holds no sign-in.
    await firstTip()
    let signs!: (account: OpenedAccount) => void
    answer.signIn = () => new Promise((done) => (signs = done))
    await opensItself()
    await act(async () => button('Sign in and tip $1')!.click())
    inOneCommit(as('reader-2'))
    expect(said()).not.toMatch(TELLS)
    await settle()
    expect(close).not.toHaveBeenCalled()
    await act(async () => signs({ account: 'b', user: 'reader-2' }))
    await settle()
    expect(pageFlow(services).get()).toEqual({
      ...{ name: 'refused', reason: 'reader-changed' },
    })
    // The tip closed that sheet as it went on, and opened one for these words.
    expect(said()).not.toMatch(TELLS)
    close.mockClear()
    await opensItself('next')
    expect(view()).toBe('refused')
    expect(words()).toContain('another account')
    expect(close).not.toHaveBeenCalled()
    expect(grantGift).not.toHaveBeenCalled()
  })
})
