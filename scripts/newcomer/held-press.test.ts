// @vitest-environment happy-dom
/**
 * One press on the first tip's sheet is one first tip. Another tab of the same
 * reader can make it while a finger is down here, or while this sheet stands
 * open: the server then answers this tab with the same gift, and one more tip
 * would go out that nobody meant.
 */
import { A, A_AGAIN, B, tokenNames, writeToken } from '../payments/sessionToken'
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
import { refreshKey } from '@/lib/auth/rejectedToken'
import type { OutboxEntry } from '@/lib/payments/outbox'
import { forgetResults, noteResult } from '@/lib/payments/pressAfterResult'
import { OUTBOX_KEY } from '@/lib/payments/storedTips'
import {
  FIRST_TIP_SHEET,
  STARTED_KEY,
  firstTip,
  firstTipWriter,
} from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import { giftMark } from '@/components/newcomer/giftMark'
import {
  NewcomerError,
  installNewcomerServices,
  type GiftResult,
  type NewcomerServices,
  type OpenedAccount,
} from '@/components/newcomer/services'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { SELF_CLOSE_HOLD_MS, resetPresses } from '@/system/pressGuard'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('@/components/newcomer/newcomer.css', () => ({}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push() {}, replace() {}, prefetch() {}, back() {} }),
  usePathname: () => '/tomas/ledger',
  useSearchParams: () => new URLSearchParams(),
}))

const READER = 'user-a'
const money = (cents: number) => ({
  cents,
  display: `$${(cents / 100).toFixed(2)}`,
  short: `$${cents / 100}`,
})
const LINE = { text: 'It is the line.', startOffset: 0, endOffset: 15 }
const OTHER = { text: 'Another line.', startOffset: 20, endOffset: 33 }
const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: LINE,
  amount: money(100),
  writer: 'Tomás Reyes',
})!

const GIVEN: GiftResult = { ok: true }
let mode: 'grant' | 'save' = 'grant'
const saveFirstTip = vi.fn(async () => ({ ok: true, endsAt: 1 }) as const)
/** What the server and the passkey answer, one by one; the last one stays. */
let gifts: (() => Promise<GiftResult>)[] = []
let signIn: () => Promise<OpenedAccount>
let openAccount: () => Promise<OpenedAccount>
const next = <T>(answers: T[]) =>
  answers.length > 1 ? answers.shift()! : answers[0]!
const grantGift = vi.fn(() => next(gifts)())
const createPasskey = vi.fn(async () => ({ passkey: 'pk' }))
const signInWithPasskey = vi.fn(() => signIn())
const signInAnyPasskey = vi.fn(async (): Promise<OpenedAccount> => {
  tokenNames(A)
  return { account: 'cred-a', user: READER }
})
const services = {
  support: () => 'yes',
  prepare: async () => ({
    create: 'c',
    mode,
    gift: money(500),
    perTip: money(500),
  }),
  notePress: async () => 0.12,
  createPasskey,
  openAccount: () => openAccount(),
  signInWithPasskey,
  signInAnyPasskey,
  readySignIn: () => {},
  deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
  grantGift,
  saveFirstTip,
  registerGiftKey: async () => ({ ok: true }),
  giftKey: async () => ({ held: false }),
  account: () => READER,
  forgetGiftKey: async () => {},
  nearbyPhone: () => true,
} as unknown as NewcomerServices

let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
beforeAll(async () => {
  installNewcomerServices(services)
  FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody')).default
})

/** The machine's clock, and how far the page's is ahead of it: the time a
 * reader took, with no wait here. The test DOM stamps each event from the
 * same clock, so a press is judged by it as in a browser. */
const machine = performance.now.bind(performance)
let ahead = 0
/** The reader saw the button for a second before the press. The gift's
 * button, and one that sends the tip again, come by themselves, and take no
 * press in their first second (components/newcomer/sheets/StartPress.tsx). */
const seenForASecond = () => {
  ahead += SELF_CLOSE_HOLD_MS
}

let root: Root | null = null
let readied = 0
let stopCount = () => {}
beforeEach(() => {
  ahead = 0
  vi.spyOn(performance, 'now').mockImplementation(() => machine() + ahead)
  mode = 'grant'
  gifts = [async () => GIVEN]
  signIn = async () => ({ account: 'cred-a', user: READER })
  openAccount = async () => ({ account: 'cred-a', user: READER })
  tokenNames(A)
  // The passkey that made this account, as a reloaded page keeps it.
  vi.spyOn(firstTipWriter, 'unaskedCredential').mockReturnValue({
    credentialId: 'cred-a',
    user: READER,
  })
  readied = 0
  stopCount = firstTip.subscribe(() => {
    if (firstTip.get().phase === 'ready') readied++
  })
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  stopCount()
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  vi.restoreAllMocks()
  resetPresses()
  for (const mock of [
    grantGift,
    saveFirstTip,
    createPasskey,
    signInWithPasskey,
  ])
    mock.mockClear()
  forgetResults()
  localStorage.clear()
  tokenNames(null)
  document.body.innerHTML = ''
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
  })
/** The sheet, opened by a press on the bar. */
async function opens(props: Record<string, unknown> = { signedIn: true }) {
  await act(async () => root?.unmount())
  document.body.innerHTML = ''
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () =>
    root!.render(
      h(
        Suspense,
        { fallback: null },
        h(FirstTip, { props: { intent, ...props }, close: vi.fn() })
      )
    )
  )
  await settle()
  // A signed-in start: the gift's button took its placeholder's place.
  if (props.signedIn) seenForASecond()
}
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label
  )
  if (!found)
    throw new Error(`no button "${label}": ${document.body.textContent}`)
  return found
}
const labels = () =>
  [...document.querySelectorAll('button')].map((b) => b.textContent?.trim())

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const pointer = (type: string, isPrimary = true) =>
  new PointerEvent(type, { bubbles: true, isPrimary })
const space = (type: string, repeat = false) =>
  new KeyboardEvent(type, { bubbles: true, key: ' ', repeat })
const click = (how: How) =>
  new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    detail: how === 'finger' ? 1 : 0,
  })
/** These one after the other, the clock going on between them: events for this
 * button, and what happens elsewhere. */
async function goes(label: string, steps: (Event | (() => unknown))[]) {
  const on = button(label)
  await act(async () => {
    for (const step of steps) {
      if (typeof step === 'function') step()
      else on.dispatchEvent(step)
      await wait(2)
    }
  })
  await settle()
}

type How = 'finger' | 'Space'
/** A press that `between` happens under: down, that, then up with its click. */
async function presses(
  label: string,
  between: () => void = () => {},
  how: How = 'finger'
) {
  const on = button(label)
  const event = how === 'finger' ? pointer : space
  await act(async () => {
    on.dispatchEvent(event(how === 'finger' ? 'pointerdown' : 'keydown'))
    // The clock has gone on by the time the other tab acts.
    await wait(2)
    between()
    await wait(2)
    // The browser makes the click as the finger or the key comes up.
    on.dispatchEvent(event(how === 'finger' ? 'pointerup' : 'keyup'))
    on.dispatchEvent(click(how))
  })
  await settle()
}

/** The other tab, as this one can see it: through this browser's storage. */
const elsewhere = {
  /** Its gift came: it holds the key now. */
  gift: () => localStorage.setItem('qt:practice-key-here', READER),
  tipLeaves(passage: OutboxEntry['passage'] = LINE) {
    const entry = {
      requestId: 'req-other',
      userId: READER,
      articleId: 'a1',
      passage,
      amountCents: 100,
      estimate: '1',
      createdAt: Date.now(),
      load: 'other-load',
      pressedFor: A,
      meta: { articleTitle: '', writerName: '', href: null },
    } as OutboxEntry
    localStorage.setItem(OUTBOX_KEY, JSON.stringify([entry]))
  },
  tipEnds: () => localStorage.setItem(OUTBOX_KEY, '[]'),
}
const elsewhereTips = (passage?: OutboxEntry['passage']) => {
  elsewhere.tipLeaves(passage)
  elsewhere.tipEnds()
}

const START = 'Get $5 and tip $1'
const AGAIN = 'Try again: tip $1'
const SIGN_IN = 'Sign in and tip $1'
/** Nothing was asked for and nothing was sent; `asked`: the gifts before. This
 * article's bar says that an earlier tip may have gone through (`told`), or
 * nothing at all. */
const dropped = (
  closes: { mock: { calls: unknown[][] } },
  asked = 0,
  told = true
) => {
  expect({
    asked: grantGift.mock.calls.length,
    readied,
    bar: firstTip.get(),
    closed: closes.mock.calls.some(([id]) => id === FIRST_TIP_SHEET),
  }).toEqual({
    asked,
    readied: 0,
    bar: told
      ? {
          phase: 'refused',
          id: expect.any(String),
          articleId: intent.articleId,
          notSent: true,
          earlier: true,
        }
      : { phase: 'idle' },
    closed: true,
  })
}
const sentOne = (asked = 1) =>
  expect({
    asked: grantGift.mock.calls.length,
    readied,
    bar: firstTip.get().phase,
  }).toEqual({ asked, readied: 1, bar: 'ready' })
const closing = () => vi.spyOn(sheetStack, 'close')

describe('the signed-in start, and a first tip made in another tab', () => {
  it.each<How>(['finger', 'Space'])(
    'gift and tip both came and went while the %s was down: nothing is asked for',
    async (how) => {
      await opens()
      const closes = closing()
      await presses(
        START,
        () => {
          elsewhere.gift()
          elsewhereTips()
        },
        how
      )
      dropped(closes)
    }
  )

  it('the gift came before the finger went down, and its tip is not on its way yet', async () => {
    await opens()
    elsewhere.gift()
    const closes = closing()
    await presses(START)
    dropped(closes)
  })

  it('a click with no beginning of its own is asked the same', async () => {
    await opens()
    elsewhere.gift()
    const closes = closing()
    await act(async () => button(START).click())
    await settle()
    dropped(closes)
  })

  // The gift was known as the sheet opened: the tip alone stops the press.
  describe('with the gift known before', () => {
    beforeEach(() => elsewhere.gift())

    it.each<How>(['finger', 'Space'])(
      'a tip on its way as the %s went down ended under it',
      async (how) => {
        await opens()
        elsewhere.tipLeaves()
        const closes = closing()
        await presses(START, elsewhere.tipEnds, how)
        dropped(closes)
      }
    )

    it.each([
      ['the held key repeats', space('keydown'), space('keydown', true)],
      [
        'a second finger comes down',
        pointer('pointerdown'),
        pointer('pointerdown', false),
      ],
    ])('it ended, and then %s: no new beginning', async (_, down, more) => {
      await opens()
      elsewhere.tipLeaves()
      const closes = closing()
      const how = down instanceof KeyboardEvent ? 'Space' : 'finger'
      await goes(START, [down, elsewhere.tipEnds, more, click(how)])
      dropped(closes)
    })

    it('it ended after the finger went down, and the page heard of the finger late', async () => {
      await opens()
      const closes = closing()
      const down = pointer('pointerdown')
      await wait(5)
      noteResult(READER, ['req-other'])
      await wait(5)
      await goes(START, [down, click('finger')])
      dropped(closes)
    })

    it('a tip that left under the finger is still on its way', async () => {
      await opens()
      const closes = closing()
      await presses(START, () => elsewhere.tipLeaves())
      dropped(closes)
    })

    it('this page heard of a tip that ended while the finger was down', async () => {
      await opens()
      const closes = closing()
      await presses(START, () => noteResult(READER, ['req-other']))
      dropped(closes)
    })

    it('the reader signed in again under the finger', async () => {
      await opens()
      const closes = closing()
      await presses(START, () => writeToken(A_AGAIN))
      dropped(closes)
    })

    it('the reader signed out under the finger: the bar says nothing of it', async () => {
      await opens()
      const closes = closing()
      await presses(START, () => tokenNames(null))
      dropped(closes, 0, false)
    })

    it.each(['down', 'up'])(
      'the browser refuses its storage as the finger goes %s',
      async (end) => {
        await opens()
        const closes = closing()
        const real = globalThis.localStorage
        const refuses = () =>
          vi.stubGlobal(
            'localStorage',
            new Proxy(real, {
              get: (on, name) =>
                name === 'getItem'
                  ? (key: string) => {
                      if (key === OUTBOX_KEY) throw new Error('refused')
                      return on.getItem(key)
                    }
                  : Reflect.get(on, name),
            })
          )
        try {
          if (end === 'down') refuses()
          await presses(START, end === 'down' ? vi.unstubAllGlobals : refuses)
        } finally {
          vi.unstubAllGlobals()
        }
        dropped(closes)
      }
    )
  })

  describe('what the bar says of a tip pressed before', () => {
    const before = { id: 'before', articleId: 'a2' }

    it('a tip that Quilltip keeps stays on the bar', async () => {
      await opens()
      const kept = {
        ...before,
        phase: 'saved',
        reader: READER,
        path: null,
        passage: null,
        amount: intent.amount,
        about: { amount: '$1', writer: 'Mara Ito', title: null },
        endsAt: Date.now() + 60_000,
      } as const
      firstTipWriter.set(kept)
      elsewhere.gift()
      await presses(START)
      expect(grantGift).not.toHaveBeenCalled()
      expect(firstTip.get()).toEqual(kept)
    })

    it('one with no answer yet is still asked about after a reload', async () => {
      await opens()
      firstTipWriter.set({
        ...before,
        phase: 'opening',
        passage: null,
        amount: intent.amount,
        detail: '',
      })
      firstTipWriter.set({ ...before, phase: 'refused', unanswered: true })
      const record = () => localStorage.getItem('qt:first-tip:started')
      const stood = record()
      expect(stood).toContain('before')
      elsewhere.gift()
      const closes = closing()
      await presses(START)
      dropped(closes)
      expect(record()).toBe(stood)
    })
  })

  it('the sheet closes on what it showed, and the next press sends one tip', async () => {
    await opens()
    const shown = document.body.textContent
    await presses(START, elsewhere.gift)
    expect(document.body.textContent).toBe(shown)
    // A second tap on the button that still shows for a moment: the sheet
    // refuses it itself too, whatever the page still holds.
    resetPresses()
    await presses(START)
    expect(document.body.textContent).toBe(shown)
    expect(grantGift).not.toHaveBeenCalled()
    expect(readied).toBe(0)
    await opens()
    await presses(START)
    sentOne()
  })
})

describe('refused as signed in: the first tip came from the other tab', () => {
  it('the second tap, on the button that came in its place, asks for nothing', async () => {
    // This page has not heard of the sign-in yet.
    tokenNames(null)
    createPasskey.mockImplementationOnce(async () => {
      throw new NewcomerError('signed-in')
    })
    await opens({})
    // The other tab: account, gift and tip, all before this press.
    elsewhere.gift()
    await presses('Create a passkey and tip $1', () => {
      tokenNames(A)
      localStorage.setItem(refreshKey()!, 'refresh')
    })
    expect(labels()).toContain(START)
    const closes = closing()
    // It came by itself where the passkey's button stood: a tap at once is
    // not its press. Nothing is asked for, and the sheet stays.
    await presses(START)
    expect({
      asked: grantGift.mock.calls.length,
      closed: closes.mock.calls.some(([id]) => id === FIRST_TIP_SHEET),
      there: labels().includes(START),
    }).toEqual({ asked: 0, closed: false, there: true })
    seenForASecond()
    await presses(START)
    dropped(closes)
  })
})

describe('Try again, and a tip made in another tab', () => {
  /** The first ask had no answer, and the sheet says so. */
  const unanswered = async () => {
    gifts = [
      async () => ({ ok: false, reason: 'unanswered' }) as never,
      async () => GIVEN,
    ]
    await opens()
    await presses(START)
    await opens()
    expect(labels()).toContain(AGAIN)
  }

  it.each([
    ['the same line', LINE],
    ['another line', OTHER],
  ])('it was for %s, and ended under the finger', async (_name, passage) => {
    await unanswered()
    elsewhere.tipLeaves(passage)
    const closes = closing()
    await presses(AGAIN, elsewhere.tipEnds)
    dropped(closes, 1)
  })

  it('the gift came to the other tab since the first ask', async () => {
    await unanswered()
    elsewhere.gift()
    const closes = closing()
    await presses(AGAIN)
    dropped(closes, 1)
  })

  it('on the sheet that said it: the bar lets that refusal go too', async () => {
    gifts = [async () => ({ ok: false, reason: 'unanswered' }) as never]
    await opens()
    await presses(START)
    expect(labels()).toContain(AGAIN)
    expect(firstTip.get().phase).toBe('refused')
    elsewhere.gift()
    const closes = closing()
    // "Try again" came by itself in the sheet the reader was looking at.
    seenForASecond()
    await presses(AGAIN)
    dropped(closes, 1)
  })

  it('the reader signed out under the finger: that refusal goes, and nothing is said', async () => {
    await unanswered()
    const closes = closing()
    await presses(AGAIN, () => tokenNames(null))
    dropped(closes, 1, false)
  })

  it('its gift had landed after all, and no other tip was made: one tip', async () => {
    await unanswered()
    await presses(AGAIN)
    sentOne(2)
  })
})

describe('a sign-in before the gift is asked for again', () => {
  const asksForSignIn = async () => {
    gifts = [
      async () => ({ ok: false, reason: 'sign-in-again' }),
      async () => GIVEN,
    ]
    await opens()
    await presses(START)
    await opens()
    expect(labels()).toContain(SIGN_IN)
  }

  it('one tip, in the new session that the sign-in makes', async () => {
    await asksForSignIn()
    signIn = async () => {
      tokenNames(A_AGAIN)
      return { account: 'cred-a', user: READER }
    }
    await presses(SIGN_IN)
    sentOne(2)
  })

  it('a tip had ended under the finger: no prompt opens', async () => {
    await asksForSignIn()
    elsewhere.tipLeaves()
    const closes = closing()
    await presses(SIGN_IN, elsewhere.tipEnds)
    expect(signInWithPasskey).not.toHaveBeenCalled()
    dropped(closes, 1)
  })

  it.each([
    ['the gift comes to the other tab', elsewhere.gift],
    ['the other tab sends a tip', () => elsewhere.tipLeaves()],
    [
      'this page hears of a tip that ended',
      () => noteResult(READER, ['req-other']),
    ],
  ])('%s while the prompt is up: nothing more is asked for', async (_, act) => {
    await asksForSignIn()
    signIn = async () => {
      act()
      return { account: 'cred-a', user: READER }
    }
    const closes = closing()
    await presses(SIGN_IN)
    expect(signInWithPasskey).toHaveBeenCalledTimes(1)
    dropped(closes, 1)
  })

  it('signed out on this page: whoever pressed hears of the tip on its way', async () => {
    await asksForSignIn()
    tokenNames(null)
    elsewhere.tipLeaves()
    const closes = closing()
    await presses(SIGN_IN)
    expect(signInWithPasskey).not.toHaveBeenCalled()
    dropped(closes, 1)
  })

  it('and another reader signs in meanwhile: they hear nothing of it', async () => {
    await asksForSignIn()
    signIn = async () => {
      elsewhere.gift()
      tokenNames(B)
      return { account: 'cred-a', user: READER }
    }
    const closes = closing()
    await presses(SIGN_IN)
    dropped(closes, 1, false)
  })

  describe('tapped before its challenge is here', () => {
    /** The first tap finds no challenge; `ready` brings it. */
    const early = async () => {
      await asksForSignIn()
      let ready = () => {}
      const challenge = new Promise<void>((resolve) => (ready = resolve))
      const answers = [
        async () => {
          throw new NewcomerError('not-ready', undefined, {
            ready: challenge,
          } as never)
        },
        async () => ({ account: 'cred-a', user: READER }),
      ] as (() => Promise<OpenedAccount>)[]
      signIn = () => next(answers)()
      return async () => {
        await act(async () => {
          ready()
          await challenge
        })
        await settle()
      }
    }

    it('the same tap goes on, and sends one tip', async () => {
      const comes = await early()
      await presses(SIGN_IN)
      await comes()
      expect(signInWithPasskey).toHaveBeenCalledTimes(2)
      sentOne(2)
    })

    it('a tip ended meanwhile: the tap is judged by when it was made', async () => {
      const comes = await early()
      await presses(SIGN_IN)
      await wait(5)
      noteResult(READER, ['req-other'])
      await wait(5)
      const closes = closing()
      await comes()
      dropped(closes, 1)
    })
  })

  describe('"Sign in with a passkey", with the account elsewhere', () => {
    const accountElsewhere = async () => {
      tokenNames(null)
      openAccount = async () => {
        throw new NewcomerError('network')
      }
      signIn = async () => {
        throw new NewcomerError('account-elsewhere')
      }
      await opens({})
      await presses('Create a passkey and tip $1')
      // "Try again", then its sign-in.
      for (let i = 0; i < 2; i++) {
        await opens({})
        await presses(labels().find((label) => label !== 'Keep reading')!)
      }
      await opens({})
      expect(pageFlow(services).get().name).toBe('account-elsewhere')
    }
    const here = () => labels().find((l) => /^Sign in with/.test(l ?? ''))!

    it.each([
      ['with no mark of a gift', () => {}],
      ['whose old gift this browser knew of from the start', elsewhere.gift],
    ])('one tip for the reader who signed in, %s', async (_name, before) => {
      before()
      await accountElsewhere()
      await presses(here())
      sentOne()
    })

    it('the gift had come to the other tab: nothing is asked for', async () => {
      await accountElsewhere()
      const closes = closing()
      await presses(here(), elsewhere.gift)
      expect(signInAnyPasskey).toHaveBeenCalled()
      dropped(closes)
    })
  })
})

describe('after the sheet closed by itself, on the button in its place', () => {
  /** One press there, `ms` after the sheet closed: whether it is taken. The
   * hold begins somewhere between the press on the sheet and its close, so
   * its last moments are counted from the one, and its end from the other. */
  async function taken(how: 'finger' | 'Enter' | 'Space', ms: number) {
    await opens()
    elsewhere.gift()
    const closes = closing()
    let closed = 0
    closes.mockImplementation(() => void (closed = performance.now()))
    const pressed = performance.now()
    await presses(START, () => {}, how === 'finger' ? how : 'Space')
    dropped(closes)
    const at = (ms < SELF_CLOSE_HOLD_MS ? pressed : closed) + ms
    const bar = document.createElement('button')
    const tip = vi.fn()
    bar.addEventListener('click', tip)
    document.body.append(bar)
    vi.spyOn(performance, 'now').mockReturnValue(at)
    const now = <T extends Event>(event: T) =>
      Object.defineProperty(event, 'timeStamp', { value: at })
    const key = (type: string) =>
      new KeyboardEvent(type, {
        bubbles: true,
        key: how === 'Enter' ? 'Enter' : ' ',
      })
    const events =
      how === 'finger'
        ? [pointer('pointerdown'), pointer('pointerup'), click('finger')]
        : how === 'Enter'
          ? [key('keydown'), click('Space'), key('keyup')]
          : [key('keydown'), key('keyup'), click('Space')]
    for (const event of events) bar.dispatchEvent(now(event))
    return tip.mock.calls.length === 1
  }

  describe.each(['finger', 'Enter', 'Space'] as const)('%s', (how) => {
    it.each([0, 120, 300, 600, SELF_CLOSE_HOLD_MS - 1])(
      'at %i ms: no tip',
      async (ms) => {
        expect(await taken(how, ms)).toBe(false)
      }
    )

    it('after a full second: a tip', async () => {
      expect(await taken(how, SELF_CLOSE_HOLD_MS)).toBe(true)
    })
  })
})

describe('a true first tip goes out, once', () => {
  it.each([
    ['no mark of a gift', () => {}],
    ['an old mark of a gift that never came, or a reload', elsewhere.gift],
    [
      "the mark of this browser's last reader",
      () => localStorage.setItem('qt:practice-key-here', 'user-z'),
    ],
  ])('the signed-in start with %s', async (_name, before) => {
    before()
    await opens()
    await presses(START)
    sentOne()
    expect(giftMark.had(READER)).toBe(true)
  })

  it("another reader's tip ended under the finger", async () => {
    await opens()
    elsewhere.tipLeaves()
    const other = localStorage.getItem(OUTBOX_KEY)!.replace(READER, 'user-b')
    localStorage.setItem(OUTBOX_KEY, other)
    await presses(START, elsewhere.tipEnds)
    sentOne()
  })

  it('a tip that ended before the finger went down', async () => {
    elsewhere.gift()
    await opens()
    noteResult(READER, ['req-other'])
    await wait(5)
    await presses(START)
    sentOne()
  })

  describe('a click whose press the page did not see begin', () => {
    /** A tip was on its way, `earlier` came, and only then did it end. */
    const after = async (...earlier: (Event | (() => unknown))[]) => {
      elsewhere.gift()
      await opens()
      elsewhere.tipLeaves()
      await goes(START, [...earlier, elsewhere.tipEnds])
    }

    it('after a finger that the browser took back', async () => {
      await after(pointer('pointerdown'), pointer('pointercancel'))
      await goes(START, [click('finger')])
      sentOne()
    })

    it('after a finger whose own click the page did not take', async () => {
      const stop = (event: Event) => event.stopPropagation()
      await after(
        () => document.addEventListener('click', stop, true),
        pointer('pointerdown'),
        click('finger'),
        () => document.removeEventListener('click', stop, true)
      )
      await goes(START, [click('finger')])
      sentOne()
    })

    it('after a finger on another button', async () => {
      await after(() => {
        const other = document.createElement('button')
        document.body.append(other)
        other.dispatchEvent(pointer('pointerdown'))
      })
      await goes(START, [click('finger')])
      sentOne()
    })

    it('after a key that came up with no click', async () => {
      await after(space('keydown'), space('keyup'))
      await goes(START, [click('Space')])
      sentOne()
    })
  })

  // The bar's button takes no press while a first tip of its reader is being
  // saved (lib/payments/pressAfterResult.ts). The sheet's own press is that
  // tip going on, not another one: its own record stops nothing.
  describe('its own tip was being saved, with no answer', () => {
    const being = (more: object = {}) =>
      localStorage.setItem(
        STARTED_KEY,
        JSON.stringify({
          ...{ id: 'press-1', articleId: 'a1', at: Date.now(), user: READER },
          ...{ credentialId: 'cred-a', unopened: true },
          ...{ saving: 'request-1', savingSince: Date.now() },
          ...more,
        })
      )
    const record = () => JSON.parse(localStorage.getItem(STARTED_KEY) ?? 'null')
    const primary = () => labels().find((label) => label !== 'Keep reading')!

    it('"Try again" asks for the same tip, and it is saved', async () => {
      mode = 'save'
      saveFirstTip.mockImplementationOnce(
        async () => ({ ok: 'unknown' }) as never
      )
      await opens()
      await presses(primary())
      expect(saveFirstTip).toHaveBeenCalledTimes(1)
      const asked = record()
      expect(asked).toMatchObject({ user: READER, saving: expect.any(String) })
      await opens()
      await presses('Try again')
      expect(saveFirstTip).toHaveBeenCalledTimes(2)
      const [first, second] = saveFirstTip.mock.calls as unknown as [
        [{ tip: { requestId: string } }],
        [{ tip: { requestId: string } }],
      ]
      expect(second[0].tip).toEqual(first[0].tip)
      expect(first[0].tip.requestId).toBe(asked.saving)
      expect(firstTip.get()).toMatchObject({
        phase: 'saved',
        id: asked.saving,
      })
    })

    it.each<How>(['finger', 'Space'])(
      'the gift is offered now, and pressed by %s while its record stands: one tip',
      async (how) => {
        being()
        await opens()
        await presses(START, () => {}, how)
        sentOne()
      }
    )

    it('the server said that it is not saved, and its record still stands: the gift, and one tip', async () => {
      being()
      noteResult(READER, ['request-1'])
      await wait(2)
      await opens()
      await presses(START)
      sentOne()
    })
  })

  it('a tip that is only saved: no gift is asked for, and the server judges it', async () => {
    mode = 'save'
    await opens()
    elsewhere.gift()
    await presses(labels().find((label) => label !== 'Keep reading')!)
    expect(saveFirstTip).toHaveBeenCalledTimes(1)
    expect(grantGift).not.toHaveBeenCalled()
  })
})
