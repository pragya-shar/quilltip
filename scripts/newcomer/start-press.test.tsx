// @vitest-environment happy-dom
/**
 * A signed-in start's primary sends the gift and the tip with no prompt
 * between. When it comes by itself, or its words change by themselves, a
 * press the reader did not aim at it does nothing for a second. The clock
 * here stands still and is moved by hand, so the edge is exact.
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
import { VisiblePair } from '@/lib/auth/privateView'
import { firstTipWriter } from '@/shell/firstTip'
import {
  installNewcomerServices,
  type NewcomerServices,
  type Prepared,
} from '@/components/newcomer/services'
import { pageFlow, resetPageFlow } from '@/components/newcomer/pageFlow'
import { LOCK_KEY } from '@/components/newcomer/tabLock'
import { StartPress } from '@/components/newcomer/sheets/StartPress'
import { SELF_CLOSE_HOLD_MS, resetPresses } from '@/system/pressGuard'
import { createWebLocks } from '../browser/webLocks'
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

const GIFT = 'Get $5 and tip $1'
const AGAIN = 'Try again'
const PASSKEY = 'Create a passkey and tip $1'

/** The page's clock: still, and moved by the case. */
let clock = 0
const later = (ms: number) => {
  clock += ms
}

let root: Root | null = null
beforeEach(() => {
  clock = 50_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  resetPresses()
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = null
  // After the sheet has gone: its leaving asks for the page's flow.
  resetPageFlow()
  firstTipWriter.set({ phase: 'idle' })
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetPresses()
  document.body.innerHTML = ''
  // A case's own Web Locks (happy-dom has none).
  Reflect.deleteProperty(navigator, 'locks')
})

const button = (words: string) => {
  const found = [...document.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === words
  )
  if (!found) throw new Error(`no "${words}": ${document.body.textContent}`)
  return found
}
/** A click, pressed at `at` on the page's clock (now, if not given). */
const click = (by: 'pointer' | 'key', at = clock) => {
  const event = new MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    detail: by === 'pointer' ? 1 : 0,
  })
  Object.defineProperty(event, 'timeStamp', { value: at })
  return event
}
const press = (words: string, by: 'pointer' | 'key', at?: number) =>
  act(async () => {
    button(words).dispatchEvent(click(by, at))
  })

describe('the primary of a signed-in start, drawn by itself', () => {
  const sent = vi.fn()
  const closed = vi.fn()
  beforeEach(() => {
    sent.mockClear()
    closed.mockClear()
  })
  type Shown = {
    gift?: boolean
    notReady?: boolean
    words?: string
    /** The sheet was drawn before this drawing. */
    drawn?: boolean
  }
  /** The button as the sheet draws it, with the sheet's Close beside it. */
  const draws = ({
    gift = true,
    notReady = false,
    words = GIFT,
    drawn = false,
  }: Shown) =>
    act(async () =>
      root!.render(
        h(
          'div',
          null,
          h(StartPress, {
            gift,
            notReady,
            sheetDrawn: { current: drawn },
            loading: false,
            onPress: sent,
            children: words,
          }),
          h('button', { type: 'button', onClick: closed }, 'Close')
        )
      )
    )

  describe('it takes the placeholder’s place', () => {
    const comes = async () => {
      await draws({ notReady: true })
      expect(document.querySelector('button')?.textContent).toBe('Close')
      await draws({})
    }

    it.each([
      [SELF_CLOSE_HOLD_MS - 1, 0],
      [SELF_CLOSE_HOLD_MS, 1],
    ])(
      'a tap pressed %i ms after it came sends %i time(s)',
      async (after, times) => {
        await comes()
        later(after)
        await press(GIFT, 'pointer')
        expect(sent).toHaveBeenCalledTimes(times)
      }
    )

    it('a tap pressed before the second ended and handled after it sends nothing', async () => {
      await comes()
      const pressedAt = clock + SELF_CLOSE_HOLD_MS - 1
      later(SELF_CLOSE_HOLD_MS + 300)
      await press(GIFT, 'pointer', pressedAt)
      expect(sent).toHaveBeenCalledTimes(0)
    })

    it('the keyboard and a screen reader press it at once', async () => {
      await comes()
      await press(GIFT, 'key')
      expect(sent).toHaveBeenCalledTimes(1)
    })

    it('a held tap is not kept: the next press after the second sends once', async () => {
      await comes()
      later(120)
      await press(GIFT, 'pointer')
      later(180)
      await press(GIFT, 'pointer')
      const held = sent.mock.calls.length
      later(SELF_CLOSE_HOLD_MS)
      const waited = sent.mock.calls.length
      await press(GIFT, 'pointer')
      expect({ held, waited, sent: sent.mock.calls.length }).toEqual({
        held: 0,
        waited: 0,
        sent: 1,
      })
    })

    it('Close works at once', async () => {
      await comes()
      await press('Close', 'pointer')
      expect([closed.mock.calls.length, sent.mock.calls.length]).toEqual([1, 0])
    })
  })

  it('there in the sheet’s first drawing: a tap presses it at once', async () => {
    await draws({})
    await press(GIFT, 'pointer')
    expect(sent).toHaveBeenCalledTimes(1)
  })

  // Another view of the open sheet turns into the start by itself (another
  // tab let the first tip go): the part is new, and the sheet is not.
  describe('it is new in a sheet that was drawn before, where another view’s button stood', () => {
    const KEEP = 'Keep reading'
    /** The other view's button stands; then the start takes its place. */
    const takesItsPlace = async (shown: Shown = {}) => {
      await act(async () =>
        root!.render(
          h(
            'div',
            null,
            h('button', { type: 'button', onClick: closed }, KEEP),
            h('button', { type: 'button', onClick: closed }, 'Close')
          )
        )
      )
      later(5_000)
      await draws({ drawn: true, ...shown })
    }

    it.each([
      ['pointer', SELF_CLOSE_HOLD_MS - 1, 0],
      ['pointer', SELF_CLOSE_HOLD_MS, 1],
      ['key', SELF_CLOSE_HOLD_MS - 1, 0],
      ['key', SELF_CLOSE_HOLD_MS, 1],
    ] as const)(
      'a click by %s pressed %i ms after it came sends %i time(s)',
      async (by, after, times) => {
        await takesItsPlace()
        later(after)
        await press(GIFT, by)
        expect(sent).toHaveBeenCalledTimes(times)
      }
    )

    it('Close works at once', async () => {
      await takesItsPlace()
      await press('Close', 'pointer')
      expect([closed.mock.calls.length, sent.mock.calls.length]).toEqual([1, 0])
    })

    it('as a placeholder first: then as where it takes a placeholder’s place', async () => {
      await takesItsPlace({ notReady: true })
      await draws({ drawn: true })
      later(SELF_CLOSE_HOLD_MS - 1)
      await press(GIFT, 'pointer')
      const tapped = sent.mock.calls.length
      await press(GIFT, 'key')
      expect({ tapped, sent: sent.mock.calls.length }).toEqual({
        tapped: 0,
        sent: 1,
      })
    })

    it.each([AGAIN, PASSKEY])(
      'a button that sends nothing has no hold there: "%s"',
      async (words) => {
        await takesItsPlace({ gift: false, words })
        await press(words, 'pointer')
        await press(words, 'key')
        expect(sent).toHaveBeenCalledTimes(2)
      }
    )
  })

  /** The button that stands there now, whatever its words. */
  const primary = () =>
    document.querySelector<HTMLButtonElement>('button[data-variant="primary"]')!
  const stamped = <T extends Event>(event: T) =>
    Object.defineProperty(event, 'timeStamp', { value: clock })
  const pointer = (type: string, isPrimary = true) =>
    stamped(new PointerEvent(type, { bubbles: true, isPrimary }))
  const key = (type: string, name: 'Enter' | ' ', repeat = false) =>
    stamped(
      new KeyboardEvent(type, {
        key: name,
        repeat,
        bubbles: true,
        cancelable: true,
      })
    )
  /** These, one after the other, on the button that stands there now. */
  const does = (...events: Event[]) =>
    act(async () => {
      for (const event of events) primary().dispatchEvent(event)
    })
  /** A whole press, begun and ended now. */
  const pressesNow = (by: 'pointer' | 'Enter' | 'Space') =>
    by === 'pointer'
      ? does(pointer('pointerdown'), pointer('pointerup'), click('pointer'))
      : by === 'Enter'
        ? does(key('keydown', 'Enter'), click('key'), key('keyup', 'Enter'))
        : does(key('keydown', ' '), key('keyup', ' '), click('key'))

  describe('it becomes the gift’s button where "Try again" stood', () => {
    const becomes = async () => {
      await draws({ gift: false, words: AGAIN })
      later(5_000)
      await draws({})
    }

    it.each([
      ['pointer', SELF_CLOSE_HOLD_MS - 1, 0],
      ['pointer', SELF_CLOSE_HOLD_MS, 1],
      ['key', SELF_CLOSE_HOLD_MS - 1, 0],
      ['key', SELF_CLOSE_HOLD_MS, 1],
    ] as const)(
      'a click by %s pressed %i ms after the change sends %i time(s)',
      async (by, after, times) => {
        await becomes()
        later(after)
        await press(GIFT, by)
        expect(sent).toHaveBeenCalledTimes(times)
      }
    )

    it('Enter twice, 120 and 300 ms after the change: nothing; once more after the second: one', async () => {
      await becomes()
      later(120)
      await press(GIFT, 'key')
      later(180)
      await press(GIFT, 'key')
      const held = sent.mock.calls.length
      later(SELF_CLOSE_HOLD_MS - 300)
      await press(GIFT, 'key')
      expect({ held, sent: sent.mock.calls.length }).toEqual({
        held: 0,
        sent: 1,
      })
    })

    it('Close works at once', async () => {
      await becomes()
      await press('Close', 'key')
      expect([closed.mock.calls.length, sent.mock.calls.length]).toEqual([1, 0])
    })
  })

  describe('it becomes the gift’s button under the same words', () => {
    // No gift's button before, and one now: the words say nothing of it.
    it.each([
      ['pointer', SELF_CLOSE_HOLD_MS - 1, 0],
      ['key', SELF_CLOSE_HOLD_MS - 1, 0],
      ['key', SELF_CLOSE_HOLD_MS, 1],
    ] as const)(
      'a click by %s pressed %i ms after the change sends %i time(s)',
      async (by, after, times) => {
        await draws({ gift: false })
        later(5_000)
        await draws({})
        later(after)
        await press(GIFT, by)
        expect(sent).toHaveBeenCalledTimes(times)
      }
    )
  })

  describe('its words change while it is the gift’s button', () => {
    it('another offer changes them: held as well', async () => {
      await draws({})
      later(5_000)
      await draws({ words: 'Save this $1' })
      await press('Save this $1', 'key')
      const held = sent.mock.calls.length
      later(SELF_CLOSE_HOLD_MS)
      await press('Save this $1', 'key')
      expect({ held, sent: sent.mock.calls.length }).toEqual({
        held: 0,
        sent: 1,
      })
    })

    it('the same words drawn again change nothing: a press sends at once', async () => {
      await draws({})
      later(5_000)
      await draws({})
      await press(GIFT, 'pointer')
      expect(sent).toHaveBeenCalledTimes(1)
    })
  })

  // "Try again" sends nothing: its press asks for the offer again (`sent`
  // counts the presses that reach the sheet, whatever they do there).
  describe('"Try again" takes its press at once', () => {
    it('where it took the placeholder’s place: a tap', async () => {
      await draws({ notReady: true })
      await draws({ gift: false, words: AGAIN })
      await pressesNow('pointer')
      expect(sent).toHaveBeenCalledTimes(1)
    })

    it.each(['pointer', 'Enter', 'Space'] as const)(
      'where the gift’s words became "Try again": %s',
      async (by) => {
        await draws({})
        later(5_000)
        await draws({ gift: false, words: AGAIN })
        await pressesNow(by)
        expect(sent).toHaveBeenCalledTimes(1)
      }
    )
  })

  describe('a press that began on "Try again", and the gift’s button comes under it', () => {
    /** "Try again" stands; the press goes down; the offer comes 50 ms on. */
    const comesUnder = async (down: Event) => {
      await draws({ gift: false, words: AGAIN })
      later(5_000)
      await does(down)
      later(50)
      await draws({})
    }

    it.each([200, 1_500])(
      'a finger that comes up %i ms after the change sends nothing, and the next press sends once',
      async (after) => {
        await comesUnder(pointer('pointerdown'))
        later(after)
        await does(pointer('pointerup'), click('pointer'))
        const under = sent.mock.calls.length
        later(SELF_CLOSE_HOLD_MS)
        await pressesNow('pointer')
        expect({ under, sent: sent.mock.calls.length }).toEqual({
          under: 0,
          sent: 1,
        })
      }
    )

    it.each([200, 1_500])(
      'Space that comes up %i ms after the change sends nothing, and the next press sends once',
      async (after) => {
        await comesUnder(key('keydown', ' '))
        later(after)
        await does(key('keyup', ' '), click('key'))
        const under = sent.mock.calls.length
        // The page has let the key go (a task later).
        await act(async () => {
          await new Promise((r) => setTimeout(r, 0))
        })
        later(SELF_CLOSE_HOLD_MS)
        await pressesNow('Space')
        expect({ under, sent: sent.mock.calls.length }).toEqual({
          under: 0,
          sent: 1,
        })
      }
    )

    it('Enter held from "Try again" for more than a second sends nothing, and the next press of Enter sends once', async () => {
      await draws({ gift: false, words: AGAIN })
      later(5_000)
      // Its own press: it asks for the offer again.
      await does(key('keydown', 'Enter'), click('key'))
      const asked = sent.mock.calls.length
      later(50)
      await draws({})
      // The key repeats for 1,200 ms: each repeat is stopped. A browser
      // that clicks all the same gets nothing sent either.
      const stopped: boolean[] = []
      for (let at = 0; at < 1_200; at += 100) {
        later(100)
        const repeat = key('keydown', 'Enter', true)
        await does(repeat)
        stopped.push(repeat.defaultPrevented)
      }
      await does(click('key'))
      const held = sent.mock.calls.length
      await does(key('keyup', 'Enter'))
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
      await pressesNow('Enter')
      expect({
        asked,
        stopped: stopped.every(Boolean),
        held,
        sent: sent.mock.calls.length,
      }).toEqual({ asked: 1, stopped: true, held: 1, sent: 2 })
    })
  })

  // Only the press under way counts as a beginning: one that ended, was
  // taken back or lost the button holds no later click.
  describe('a press on "Try again" that is over holds no later click', () => {
    /** "Try again" stands, `press` happens on it, and the offer comes. */
    const after = async (...press: Event[]) => {
      await draws({ gift: false, words: AGAIN })
      later(5_000)
      await does(...press)
      const asked = sent.mock.calls.length
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0))
      })
      later(50)
      await draws({})
      later(SELF_CLOSE_HOLD_MS)
      return asked
    }

    it('a whole tap: a click with no press of its own, a second after the change, sends', async () => {
      const asked = await after(
        pointer('pointerdown'),
        pointer('pointerup'),
        click('pointer')
      )
      await press(GIFT, 'pointer')
      expect({ asked, sent: sent.mock.calls.length }).toEqual({
        asked: 1,
        sent: 2,
      })
    })

    it('a whole press of Enter: a screen reader’s click, a second after the change, sends', async () => {
      const asked = await after(
        key('keydown', 'Enter'),
        click('key'),
        key('keyup', 'Enter')
      )
      await press(GIFT, 'key')
      expect({ asked, sent: sent.mock.calls.length }).toEqual({
        asked: 1,
        sent: 2,
      })
    })

    it('a finger the browser took back: a click with no press of its own sends', async () => {
      await after(pointer('pointerdown'), pointer('pointercancel'))
      await press(GIFT, 'pointer')
      expect(sent).toHaveBeenCalledTimes(1)
    })

    it('Space down, and the button loses the focus: a screen reader’s click sends', async () => {
      await after(key('keydown', ' '), new FocusEvent('blur'))
      await press(GIFT, 'key')
      expect(sent).toHaveBeenCalledTimes(1)
    })

    it('a second finger is no new beginning: the first one, up after the change, sends nothing', async () => {
      await draws({ gift: false, words: AGAIN })
      later(5_000)
      await does(pointer('pointerdown'))
      later(50)
      await draws({})
      later(1_200)
      await does(pointer('pointerdown', false))
      later(300)
      await does(pointer('pointerup'), click('pointer'))
      expect(sent).toHaveBeenCalledTimes(0)
    })
  })

  describe('a press that began on the gift’s button, and "Try again" comes under it', () => {
    it.each(['pointer', 'Space'] as const)(
      '%s: it asks once at most, and the hold starts again when the gift’s button is back',
      async (by) => {
        await draws({})
        later(5_000)
        await does(
          by === 'pointer' ? pointer('pointerdown') : key('keydown', ' ')
        )
        later(50)
        await draws({ gift: false, words: AGAIN })
        later(100)
        await (by === 'pointer'
          ? does(pointer('pointerup'), click('pointer'))
          : does(key('keyup', ' '), click('key')))
        // That press is "Try again"'s: one ask.
        const asked = sent.mock.calls.length
        await act(async () => {
          await new Promise((r) => setTimeout(r, 0))
        })
        later(400)
        await draws({})
        await pressesNow(by)
        const held = sent.mock.calls.length
        later(SELF_CLOSE_HOLD_MS)
        await pressesNow(by)
        expect({ asked, held, sent: sent.mock.calls.length }).toEqual({
          asked: 1,
          held: 1,
          sent: 2,
        })
      }
    )
  })

  describe('a held key', () => {
    const keydown = (key: string, repeat: boolean) => {
      const event = new KeyboardEvent('keydown', {
        key,
        repeat,
        bubbles: true,
        cancelable: true,
      })
      button(GIFT).dispatchEvent(event)
      return event.defaultPrevented
    }

    it('never presses it a second time: its repeats are stopped, the first is not', async () => {
      await draws({})
      expect({
        first: keydown('Enter', false),
        enter: keydown('Enter', true),
        space: keydown(' ', true),
        // An arrow that scrolls is no press.
        arrow: keydown('ArrowDown', true),
      }).toEqual({ first: false, enter: true, space: true, arrow: false })
    })

    it('on the passkey start it repeats as before', async () => {
      await draws({ gift: false, words: PASSKEY })
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        repeat: true,
        bubbles: true,
        cancelable: true,
      })
      button(PASSKEY).dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
    })
  })

  describe('the passkey start has no hold', () => {
    it('its words change: a press goes to the prompt at once', async () => {
      await draws({ gift: false, words: AGAIN })
      await draws({ gift: false, words: PASSKEY })
      await press(PASSKEY, 'pointer')
      await press(PASSKEY, 'key')
      expect(sent).toHaveBeenCalledTimes(2)
    })
  })
})

describe('in the first tip’s sheet, signed in', () => {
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
  const offer: Prepared = {
    create: 'c',
    mode: 'grant',
    gift: money(500),
    perTip: money(500),
  }
  /** Each ask for the offer, answered by the case. */
  let asks: {
    give(answer: Prepared): void
    fail(error: unknown): void
    answer: Promise<Prepared>
  }[] = []
  const grantGift = vi.fn()
  const saveFirstTip = vi.fn()
  /** The live answer "a first tip with practice money is available". */
  let available: (now: boolean) => void = () => {}
  /** The reader who is signed in on the page. */
  let reader = 'acct'
  const services = {
    support: () => 'yes',
    watchAvailable: (onChange: (now: boolean) => void) => {
      available = onChange
      return () => {}
    },
    prepare: () => {
      let give!: (answer: Prepared) => void
      let fail!: (error: unknown) => void
      const answer = new Promise<Prepared>((yes, no) => {
        give = yes
        fail = no
      })
      asks.push({ give, fail, answer })
      return answer
    },
    grantGift,
    saveFirstTip,
    notePress: async () => 0.12,
    account: () => 'acct',
    pageReader: () => reader,
    // What a press that reaches the flow asks for (one case lets it).
    deviceKey: async () => ({ publicKey: 'dev', extractable: false }),
    registerGiftKey: async () => ({ ok: true }),
    giftKey: async () => ({ held: false }),
    forgetGiftKey: async () => {},
  } as unknown as NewcomerServices
  /** The frames the page asked for. The browser paints after it ran them. */
  let frames = new Map<number, FrameRequestCallback>()
  const paints = () =>
    act(async () => {
      const asked = [...frames.values()]
      frames.clear()
      for (const frame of asked) frame(clock)
    })

  let FirstTip: (typeof import('@/components/newcomer/sheets/FirstTipBody'))['default']
  beforeAll(async () => {
    installNewcomerServices(services)
    FirstTip = (await import('@/components/newcomer/sheets/FirstTipBody'))
      .default
  })
  beforeEach(() => {
    asks = []
    reader = 'acct'
    grantGift.mockReset()
    saveFirstTip.mockClear()
    tokenNames(null)
    frames = new Map()
    let asked = 0
    vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => {
      frames.set(++asked, frame)
      return asked
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  })
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
    })
  /** The sheet opens for a signed-in reader; `create` counts its presses
   * that reach the flow (the flow's own cases say what one press sends).
   * `painted`: the browser has drawn the opening. `page`: as the page's
   * sheets draw it, open, with the sign-in the page shows. */
  const opens = async ({
    more = {},
    painted = true,
    page,
  }: {
    more?: object
    painted?: boolean
    page?: { key: string; pair: string }
  } = {}) => {
    const flow = pageFlow(services)
    const create = vi.spyOn(flow, 'create').mockImplementation(() => {})
    const close = vi.fn()
    const sheet = h(
      Suspense,
      { fallback: null },
      h(FirstTip, {
        key: page?.key,
        props: { intent, signedIn: true, ...more },
        close,
        ...(page ? { open: true } : {}),
      } as never)
    )
    await act(async () =>
      root!.render(
        page ? h(VisiblePair.Provider, { value: page.pair }, sheet) : sheet
      )
    )
    await settle()
    if (painted) await paints()
    return { flow, create, close }
  }
  const words = () =>
    [
      ...document.querySelectorAll(
        '.qt-newcomer__actions button[data-variant="primary"]'
      ),
    ].map((b) => b.textContent?.trim())

  /** The hold of a button that became the gift's: no click for a second,
   * by pointer or by keyboard. */
  const takesNoPressForASecond = async (
    reached: { mock: { calls: unknown[] } },
    by: 'pointer' | 'key'
  ) => {
    await press(GIFT, 'pointer')
    await press(GIFT, 'key')
    later(SELF_CLOSE_HOLD_MS - 1)
    await press(GIFT, by)
    const held = reached.mock.calls.length
    later(1)
    await press(GIFT, by)
    return { held, reached: reached.mock.calls.length }
  }

  it('the button takes the placeholder’s place when the offer comes: a tap 120 and 300 ms later reaches nothing, one after the second does', async () => {
    const { create } = await opens()
    const before = words()
    await act(async () => asks[0]!.give(offer))
    await settle()
    const after = words()
    later(120)
    await press(GIFT, 'pointer')
    later(180)
    await press(GIFT, 'pointer')
    const held = create.mock.calls.length
    later(SELF_CLOSE_HOLD_MS - 300)
    await press(GIFT, 'pointer')
    expect({ before, after, held, reached: create.mock.calls.length }).toEqual({
      before: [],
      after: [GIFT],
      held: 0,
      reached: 1,
    })
  })

  it('"Try again" takes the placeholder’s place when the offer does not come: a tap at once asks again', async () => {
    const { flow, create } = await opens()
    await act(async () => asks[0]!.fail(new Error('offline')))
    await settle()
    const drawn = words()
    create.mockRestore()
    await press(AGAIN, 'pointer')
    expect({ drawn, view: flow.get(), asked: asks.length }).toEqual({
      drawn: [AGAIN],
      view: { name: 'preparing', again: true },
      asked: 2,
    })
  })

  it('"Try again" becomes the gift’s button when the answer comes: Enter at once reaches nothing, Enter after the second does', async () => {
    const { flow, create } = await opens()
    await act(async () => asks[0]!.fail(new Error('offline')))
    await settle()
    const first = words()
    // Enter on "Try again": the flow asks again, and the button stays, busy.
    create.mockRestore()
    later(SELF_CLOSE_HOLD_MS)
    await press(AGAIN, 'key')
    const asking = { view: flow.get(), words: words(), asked: asks.length }
    const reached = vi.spyOn(flow, 'create').mockImplementation(() => {})
    await act(async () => asks[1]!.give(offer))
    await settle()
    const answered = words()
    await press(GIFT, 'key')
    const held = reached.mock.calls.length
    later(SELF_CLOSE_HOLD_MS)
    await press(GIFT, 'key')
    expect({
      first,
      asking,
      answered,
      held,
      reached: reached.mock.calls.length,
    }).toEqual({
      first: [AGAIN],
      asking: {
        view: { name: 'preparing', again: true },
        words: [AGAIN],
        asked: 2,
      },
      answered: [GIFT],
      held: 0,
      reached: 1,
    })
  })

  // Closed and opened again at once, the flow still has its offer: the
  // button is in the sheet's first drawing, with the opening's holds and
  // none of this kind.
  it('opened a second time with the offer still there: the button is in the first drawing, and a tap and the keyboard press it at once', async () => {
    await opens()
    await act(async () => asks[0]!.give(offer))
    await settle()
    await act(async () => root!.render(null))
    later(5_000)
    const { create } = await opens()
    const again = words()
    await press(GIFT, 'pointer')
    await press(GIFT, 'key')
    expect({
      again,
      asked: asks.length,
      reached: create.mock.calls.length,
    }).toEqual({ again: [GIFT], asked: 1, reached: 2 })
  })

  // The sheet that the first tip opens by itself came by itself, with all
  // that it shows first.
  it.each(['pointer', 'key'] as const)(
    'opened by the first tip itself with the offer still there: the button takes no press for a second (%s)',
    async (by) => {
      await opens()
      await act(async () => asks[0]!.give(offer))
      await settle()
      await act(async () => root!.render(null))
      later(5_000)
      const { create, close } = await opens({ more: { byItself: true } })
      expect({
        again: words(),
        asked: asks.length,
        ...(await takesNoPressForASecond(create, by)),
        closed: close.mock.calls.length,
      }).toEqual({ again: [GIFT], asked: 1, held: 0, reached: 1, closed: 0 })
    }
  )

  // The start's part is new here, in a sheet that the reader saw long before.
  it('another tab lets the first tip go: the gift’s button comes where "Keep reading" stood, and takes no press for a second', async () => {
    const locks = createWebLocks()
    Object.defineProperty(navigator, 'locks', {
      value: locks,
      configurable: true,
    })
    // Another tab has the first tip.
    let letGo = () => {}
    void locks.request(
      LOCK_KEY,
      {},
      () => new Promise<void>((done) => (letGo = done))
    )
    await settle()
    const { flow, create } = await opens()
    await act(async () => asks[0]!.give(offer))
    await settle()
    const first = words()
    create.mockRestore()
    later(SELF_CLOSE_HOLD_MS)
    await press(GIFT, 'pointer')
    const told = { view: flow.get().name, words: words() }
    const reached = vi.spyOn(flow, 'create').mockImplementation(() => {})
    later(5_000)
    await act(async () => letGo())
    await settle()
    expect({
      first,
      told,
      back: { view: flow.get().name, words: words() },
      ...(await takesNoPressForASecond(reached, 'key')),
      gifts: grantGift.mock.calls.length + saveFirstTip.mock.calls.length,
    }).toEqual({
      first: [GIFT],
      told: { view: 'other-tab', words: ['Keep reading'] },
      back: { view: 'start', words: [GIFT] },
      held: 0,
      reached: 1,
      gifts: 0,
    })
  })

  // No service gives this answer today (`watchAvailable`); the flow takes it.
  it('practice money comes back while the sheet says there is none: the gift’s button comes where the wallet’s stood, and takes no press for a second', async () => {
    const { flow, create } = await opens()
    await act(async () => asks[0]!.give({ ...offer, mode: 'none' }))
    await settle()
    const none = { view: flow.get().name, words: words() }
    later(5_000)
    await act(async () => available(true))
    await settle()
    expect({
      none,
      back: { view: flow.get().name, words: words() },
      ...(await takesNoPressForASecond(create, 'pointer')),
    }).toEqual({
      none: { view: 'no-gift', words: ['Create account, then wallet'] },
      back: { view: 'start', words: [GIFT] },
      held: 0,
      reached: 1,
    })
  })

  // The same, all before the browser has painted the opening: the reader saw
  // no other button there. The gift's button is in the first drawing they
  // see, with the opening's holds and none of this kind.
  it('the first-paint rule: the same before the opening was painted, and a tap and the keyboard press the gift’s button at once', async () => {
    const { flow, create } = await opens({ painted: false })
    await act(async () => asks[0]!.give({ ...offer, mode: 'none' }))
    await settle()
    const none = { view: flow.get().name, words: words() }
    await act(async () => available(true))
    await settle()
    const back = { view: flow.get().name, words: words() }
    await press(GIFT, 'pointer')
    await press(GIFT, 'key')
    expect({ none, back, reached: create.mock.calls.length }).toEqual({
      none: { view: 'no-gift', words: ['Create account, then wallet'] },
      back: { view: 'start', words: [GIFT] },
      reached: 2,
    })
  })

  // A new press meets a first tip that ended for another account: the sheet
  // draws nothing of it, the flow forgets it, and the start comes in a second
  // drawing before the first paint (./OwnFirstTip). That start is this
  // reader's first: its placeholder, then the button in its place. So the
  // placeholder's hold decides here, and the sheet's word on what the reader
  // has seen is not asked.
  it('the placeholder’s rule, not the first paint’s: pressed anew where another account’s first tip ended, the keyboard presses the button at once and a tap after a second', async () => {
    grantGift.mockImplementation(async (input: { sent?: () => void }) => {
      input.sent?.()
      return { ok: false, reason: 'retry-later' }
    })
    tokenNames('acct|s-1')
    const first = await opens({ page: { key: 'first', pair: 'acct|s-1' } })
    await act(async () => asks[0]!.give(offer))
    await settle()
    first.create.mockRestore()
    later(SELF_CLOSE_HOLD_MS)
    await press(GIFT, 'pointer')
    await settle()
    const ended = {
      view: first.flow.get(),
      owner: first.flow.owner(),
      gifts: grantGift.mock.calls.length,
    }
    // Another account is here now, and presses the same tip.
    reader = 'other'
    tokenNames('other|s-2')
    later(5_000)
    const { flow, create, close } = await opens({
      page: { key: 'second', pair: 'other|s-2' },
      painted: false,
    })
    const start = {
      view: flow.get().name,
      owner: flow.owner(),
      words: words(),
      asked: asks.length,
    }
    await paints()
    await act(async () => asks[1]!.give(offer))
    await settle()
    const came = words()
    await press(GIFT, 'pointer')
    const tapped = create.mock.calls.length
    await press(GIFT, 'key')
    const keyed = create.mock.calls.length
    later(SELF_CLOSE_HOLD_MS)
    await press(GIFT, 'pointer')
    expect({
      ended,
      start,
      came,
      tapped,
      keyed,
      reached: create.mock.calls.length,
      closed: close.mock.calls.length,
      gifts: grantGift.mock.calls.length,
    }).toEqual({
      ended: {
        view: { name: 'refused', reason: 'retry-later' },
        owner: 'acct',
        gifts: 1,
      },
      start: { view: 'preparing', owner: null, words: [], asked: 2 },
      came: [GIFT],
      tapped: 0,
      keyed: 1,
      reached: 2,
      closed: 0,
      gifts: 1,
    })
  })

  // The flow has the offer a moment before the sheet draws its words: its
  // answer sets it, and the start is shown some steps of the same task
  // later. A press on the button still drawn as "Try again" in that moment
  // sends nothing and asks for nothing more.
  it('drawn as "Try again" with the offer already in the flow: a press sends nothing and asks for no second offer', async () => {
    const { flow, create } = await opens()
    await act(async () => asks[0]!.fail(new Error('offline')))
    await settle()
    create.mockRestore()
    later(SELF_CLOSE_HOLD_MS)
    await press(AGAIN, 'key')
    const reached = vi.spyOn(flow, 'create')
    let then: Record<string, unknown> | null = null
    // After the flow's own step on this answer, which was there first.
    void asks[1]!.answer.then(() => {
      const drawn = words()
      button(AGAIN).dispatchEvent(click('key'))
      button(AGAIN).dispatchEvent(click('pointer'))
      then = {
        drawn,
        view: flow.get().name,
        reached: reached.mock.calls.length,
        asked: asks.length,
        gifts: grantGift.mock.calls.length + saveFirstTip.mock.calls.length,
      }
    })
    await act(async () => asks[1]!.give(offer))
    await settle()
    expect({
      then,
      after: words(),
      asked: asks.length,
      gifts: grantGift.mock.calls.length + saveFirstTip.mock.calls.length,
    }).toEqual({
      then: {
        drawn: [AGAIN],
        view: 'preparing',
        reached: 0,
        asked: 2,
        gifts: 0,
      },
      after: [GIFT],
      asked: 2,
      gifts: 0,
    })
  })
})
