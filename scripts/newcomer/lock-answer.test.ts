import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import {
  createFlow,
  DISPOSE_AFTER_MS,
  type TipIntent,
} from '@/components/newcomer/flow'
import {
  installNewcomerServices,
  type CreatedPasskey,
  type GiftKeyResult,
  type GiftResult,
  type NewcomerServices,
  type OpenedAccount,
  type Prepared,
} from '@/components/newcomer/services'
import { HELD_PRESS_MS } from '@/components/newcomer/flowLimit'
import { pressMoment } from '@/components/newcomer/pressMoment'
import { tabLock } from '@/components/newcomer/tabLock'

/**
 * The browser answers a sheet's ask for the tab lock a moment after the
 * sheet opened. Until then this tab does not hold the lock, and no other
 * tab is known to hold it. These cases give that answer by hand, so a press
 * lands before it with no timing guess.
 */

const one = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'Line one.', startOffset: 0, endOffset: 9 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent
const two = tipIntent({
  path: '/ines/harbour',
  articleId: 'a2',
  passage: { text: 'Line two.', startOffset: 20, endOffset: 29 },
  amount: { cents: 200, display: '$2.00', short: '$2' },
  writer: 'Inés Duarte',
}) as TipIntent

const gift = { cents: 500, display: '$5.00', short: '$5' }

type Ask = {
  /** Asked for only if free (the first ask), or waited for. */
  ifAvailable: boolean
  /** The lock is this tab's. */
  grant(): void
  /** Another tab has it. */
  none(): void
  /** The request fails. */
  fail(error: unknown): void
}

/** A lock manager that answers each request when the test says so. */
function handLocks() {
  const asks: Ask[] = []
  const locks: Parameters<typeof tabLock>[3] = () => ({
    request(name, options, callback) {
      return new Promise<unknown>((resolve, reject) => {
        asks.push({
          ifAvailable: options.ifAvailable === true,
          grant: () => resolve(callback({ name })),
          none: () => resolve(callback(null)),
          fail: reject,
        })
        options.signal?.addEventListener('abort', () =>
          reject(new Error('AbortError'))
        )
      })
    },
  })
  return { asks, locks }
}

function memory() {
  const items = new Map<string, string>()
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  }
}

/** The services as the cases read them: every call a mock. */
type Fakes = {
  [K in keyof NewcomerServices]-?: ReturnType<typeof vi.fn>
}

function rig(over: Partial<NewcomerServices> = {}) {
  const { asks, locks } = handLocks()
  const services = {
    support: () => 'yes' as const,
    prepare: vi.fn(
      async (): Promise<Prepared> => ({
        create: 'challenge-1',
        mode: 'grant',
        gift,
        perTip: gift,
      })
    ),
    notePress: async () => 0.12,
    createPasskey: vi.fn(
      async (): Promise<CreatedPasskey> => ({ passkey: 'pk' })
    ),
    openAccount: vi.fn(
      async (): Promise<OpenedAccount> => ({ account: 'acct', user: 'acct' })
    ),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev-1', extractable: false })),
    grantGift: vi.fn(
      async (input: { sent?: () => void }): Promise<GiftResult> => {
        input.sent?.()
        return { ok: true }
      }
    ),
    registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => ({ ok: true })),
    giftKey: vi.fn(async () => ({ held: false }) as const),
    account: () => 'acct',
    pageReader: () => 'acct',
    forgetGiftKey: vi.fn(async () => {}),
    ...over,
  } as unknown as Fakes
  /** The sheet that shows, as the page's sheet stack names it. */
  const sheet = { now: null as object | null }
  const flow = createFlow({
    services: services as unknown as NewcomerServices,
    ui: { open: vi.fn(), close: vi.fn(), shown: () => sheet.now },
    lock: tabLock(memory(), 'tab-a', Date.now, locks),
    sessionUser: () => 'acct',
  })
  /** The sheet opens, as its body does: shown, then opened for its flow. */
  const opens = (tip: TipIntent, signedIn = false) => {
    const body = {}
    sheet.now = body
    flow.sheetShown(body)
    flow.open(tip, signedIn ? { signedIn } : {})
    return body
  }
  /** The reader closes it. */
  const closes = (body: object) => {
    sheet.now = null
    flow.dismiss(body)
  }
  return {
    flow,
    asks,
    opens,
    closes,
    /** Passkey prompts asked for. */
    asked: () => services.createPasskey.mock.calls.length,
    /** Gifts asked of the server (a signed-in start's press sends one). */
    sent: () => services.grantGift.mock.calls.length,
    services,
  }
}

const flush = () => vi.advanceTimersByTimeAsync(0)
const settle = async () => {
  for (let i = 0; i < 4; i++) await flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    localStorage: memory(),
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  vi.stubGlobal('navigator', {})
  firstTipWriter.set({ phase: 'idle' })
})
afterEach(() => {
  installNewcomerServices(null)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const HELD = { name: 'preparing', held: true }
const START = { name: 'start', note: null }

describe('a press before the lock has answered is held for that answer', () => {
  /** The sheet is open, its offer is here, and the lock's first ask is out. */
  const inTheWindow = async () => {
    const r = rig()
    const body = r.opens(one)
    await flush()
    expect({ view: r.flow.get(), asks: r.asks.length }).toEqual({
      view: START,
      asks: 1,
    })
    return { ...r, body }
  }

  it('the lock is then this tab’s: the passkey is asked for, once, for the tip that was pressed', async () => {
    const r = await inTheWindow()
    r.flow.create()
    const pressed = { view: r.flow.get(), asked: r.asked() }
    r.asks[0]!.grant()
    await flush()
    const answered = { view: r.flow.get().name, asked: r.asked() }
    await settle()
    const ready = firstTip.get()
    expect({
      pressed,
      answered,
      later: r.asked(),
      challenge: r.services.createPasskey.mock.calls[0]?.[0],
      tip: r.flow.intent(),
      goes:
        ready.phase === 'ready'
          ? { article: ready.articleId, cents: ready.amount.cents }
          : ready.phase,
      lockAsks: r.asks.length,
    }).toEqual({
      pressed: { view: HELD, asked: 0 },
      // The stand-in passkey answers at once: made, and the bar has the tip.
      answered: { view: 'away', asked: 1 },
      later: 1,
      challenge: 'challenge-1',
      tip: one,
      goes: { article: 'a1', cents: 100 },
      lockAsks: 1,
    })
  })

  it('another tab has the lock: "another tab", once, and no press by itself when that tab lets go', async () => {
    const r = await inTheWindow()
    r.flow.create()
    const pressed = r.flow.get()
    r.asks[0]!.none()
    await flush()
    const told = r.flow.get()
    // This tab waits for the lock now; the other tab lets it go.
    const waits = r.asks.map((ask) => ask.ifAvailable)
    r.asks[1]!.grant()
    await settle()
    expect({
      pressed,
      told,
      waits,
      after: r.flow.get(),
      asked: r.asked(),
    }).toEqual({
      pressed: HELD,
      told: { name: 'other-tab' },
      waits: [true, false],
      after: START,
      asked: 0,
    })
  })

  it.each([120, 300])(
    'a second tap %i ms after the first, both before the answer: one prompt',
    async (gap) => {
      const r = await inTheWindow()
      r.flow.create()
      await vi.advanceTimersByTimeAsync(gap)
      r.flow.create()
      const pressed = r.flow.get()
      r.asks[0]!.grant()
      await settle()
      expect({ pressed, asked: r.asked() }).toEqual({ pressed: HELD, asked: 1 })
    }
  )

  it('the sheet is closed while the press waits: nothing is asked for, then or later', async () => {
    const r = await inTheWindow()
    r.flow.create()
    const pressed = r.flow.get()
    r.closes(r.body)
    r.asks[0]!.grant()
    await settle()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS + 100)
    expect({ pressed, asked: r.asked() }).toEqual({ pressed: HELD, asked: 0 })
  })

  it('the sheet opens for another article while the press waits: that press is gone, and the sheet shows the new tip', async () => {
    const r = await inTheWindow()
    r.flow.create()
    const pressed = r.flow.get()
    r.closes(r.body)
    r.opens(two)
    r.asks[0]!.grant()
    await settle()
    expect({
      pressed,
      asked: r.asked(),
      view: r.flow.get(),
      tip: r.flow.intent(),
    }).toEqual({ pressed: HELD, asked: 0, view: START, tip: two })
  })

  it('the answer comes after the press has aged: "tap again", and nothing asked for', async () => {
    const r = await inTheWindow()
    r.flow.create()
    const pressed = r.flow.get()
    await vi.advanceTimersByTimeAsync(HELD_PRESS_MS + 1)
    r.asks[0]!.grant()
    await settle()
    expect({ pressed, view: r.flow.get(), asked: r.asked() }).toEqual({
      pressed: HELD,
      view: { name: 'start', note: 'tap-again' },
      asked: 0,
    })
  })

  it('the answer comes at the edge of the press’s time: the prompt', async () => {
    const r = await inTheWindow()
    r.flow.create()
    await vi.advanceTimersByTimeAsync(HELD_PRESS_MS)
    r.asks[0]!.grant()
    await settle()
    expect(r.asked()).toBe(1)
  })
})

describe('a held press that waits a second time keeps the time of the finger', () => {
  const offer: Prepared = {
    create: 'challenge-1',
    mode: 'grant',
    gift,
    perTip: gift,
  }
  /** An answer that the case gives by hand. */
  function byHand<T>() {
    let give: (value: T) => void = () => {}
    const answer = new Promise<T>((resolve) => {
      give = resolve
    })
    return { answer, give }
  }
  beforeEach(() => {
    // The browser counts the press throughout: only the clock guards it.
    vi.stubGlobal('navigator', { userActivation: { isActive: true } })
  })
  /** Save is pressed while the sheet prepares: no offer yet, and the lock's
   * first ask is out. */
  const pressedBeforeTheOffer = (
    over: Partial<NewcomerServices> = {},
    /** The finger went down this long before its click. */
    held = 0
  ) => {
    const prepared = byHand<Prepared>()
    const r = rig({ prepare: vi.fn(() => prepared.answer), ...over })
    r.opens(one)
    r.flow.pressBegan(pressMoment(Date.now() - held, performance.now() - held))
    r.flow.create()
    expect({ view: r.flow.get(), asks: r.asks.length }).toEqual({
      view: HELD,
      asks: 1,
    })
    return { ...r, offerComes: () => prepared.give(offer) }
  }

  it('the offer after 3,000 ms and the lock 3,000 ms later: "tap again", and no prompt', async () => {
    const r = pressedBeforeTheOffer()
    await vi.advanceTimersByTimeAsync(3_000)
    r.offerComes()
    await flush()
    // The offer is here in time, the lock's answer is not: held once more.
    const between = { view: r.flow.get(), asked: r.asked() }
    await vi.advanceTimersByTimeAsync(3_000)
    r.asks[0]!.grant()
    await settle()
    expect({ between, view: r.flow.get(), asked: r.asked() }).toEqual({
      between: { view: HELD, asked: 0 },
      view: { name: 'start', note: 'tap-again' },
      asked: 0,
    })
  })

  it('the offer after 1,000 ms and the lock 1,000 ms later: one prompt', async () => {
    const r = pressedBeforeTheOffer()
    await vi.advanceTimersByTimeAsync(1_000)
    r.offerComes()
    await flush()
    const between = { view: r.flow.get(), asked: r.asked() }
    await vi.advanceTimersByTimeAsync(1_000)
    r.asks[0]!.grant()
    await settle()
    expect({ between, asked: r.asked(), lockAsks: r.asks.length }).toEqual({
      between: { view: HELD, asked: 0 },
      asked: 1,
      lockAsks: 1,
    })
  })

  it('the two waits end together at the edge of the press’s time: the prompt', async () => {
    const r = pressedBeforeTheOffer()
    await vi.advanceTimersByTimeAsync(HELD_PRESS_MS - 1_000)
    r.offerComes()
    await flush()
    await vi.advanceTimersByTimeAsync(1_000)
    r.asks[0]!.grant()
    await settle()
    expect(r.asked()).toBe(1)
  })

  it.each([
    ['nothing else is pressed', false],
    ['another button of the page is pressed in the second wait', true],
  ])(
    'the tip carries the time and the price of the press: %s',
    async (_, more) => {
      // XLM's price at the press, then at each later read.
      const prices = [0.2]
      const r = pressedBeforeTheOffer(
        { notePress: async () => prices.shift() ?? 0.3 },
        90
      )
      const down = Date.now() - 90
      await vi.advanceTimersByTimeAsync(1_000)
      r.offerComes()
      await flush()
      await vi.advanceTimersByTimeAsync(500)
      if (more) r.flow.pressBegan(pressMoment())
      await vi.advanceTimersByTimeAsync(500)
      r.asks[0]!.grant()
      await settle()
      const tip = firstTip.get()
      expect({
        phase: tip.phase,
        ...(tip.phase === 'ready'
          ? { price: tip.priceUsd, after: (tip.pressedAt ?? 0) - down }
          : {}),
      }).toEqual({ phase: 'ready', price: 0.2, after: 0 })
    }
  )

  describe('held the second time for the next challenge, with the lock this tab’s', () => {
    /** The challenge after the offer's is on its way until the case gives it. */
    const withNextChallenge = async () => {
      let next = byHand<void>()
      let coming: Promise<void> | null = next.answer
      const r = pressedBeforeTheOffer({ nextChallenge: vi.fn(() => coming) })
      r.asks[0]!.grant()
      await flush()
      return {
        ...r,
        challengeComes: () => {
          coming = null
          next.give()
        },
        /** One more challenge is asked for, and is on its way. */
        challengeIsOutAgain: () => {
          next = byHand<void>()
          coming = next.answer
        },
      }
    }

    it('the offer after 3,000 ms and the challenge 3,000 ms later: "tap again", and no prompt', async () => {
      const r = await withNextChallenge()
      await vi.advanceTimersByTimeAsync(3_000)
      r.offerComes()
      await flush()
      const between = { view: r.flow.get(), asked: r.asked() }
      await vi.advanceTimersByTimeAsync(3_000)
      r.challengeComes()
      await settle()
      expect({ between, view: r.flow.get(), asked: r.asked() }).toEqual({
        between: { view: HELD, asked: 0 },
        view: { name: 'start', note: 'tap-again' },
        asked: 0,
      })
    })

    it('the offer after 1,000 ms and the challenge 1,000 ms later: one prompt', async () => {
      const r = await withNextChallenge()
      await vi.advanceTimersByTimeAsync(1_000)
      r.offerComes()
      await flush()
      const between = { view: r.flow.get(), asked: r.asked() }
      await vi.advanceTimersByTimeAsync(1_000)
      r.challengeComes()
      await settle()
      expect({ between, asked: r.asked() }).toEqual({
        between: { view: HELD, asked: 0 },
        asked: 1,
      })
    })

    it('the tap that "tap again" asked for is a press of its own: held for a challenge, it counts from that tap', async () => {
      const r = await withNextChallenge()
      await vi.advanceTimersByTimeAsync(3_000)
      r.offerComes()
      await flush()
      await vi.advanceTimersByTimeAsync(3_000)
      r.challengeComes()
      await settle()
      const late = { view: r.flow.get(), asked: r.asked() }
      // The reader taps again, 500 ms later, and one more challenge is out.
      await vi.advanceTimersByTimeAsync(500)
      r.challengeIsOutAgain()
      r.flow.create()
      const tapped = { view: r.flow.get(), asked: r.asked() }
      await vi.advanceTimersByTimeAsync(500)
      r.challengeComes()
      await settle()
      expect({ late, tapped, asked: r.asked() }).toEqual({
        late: { view: { name: 'start', note: 'tap-again' }, asked: 0 },
        tapped: { view: HELD, asked: 0 },
        asked: 1,
      })
    })
  })
})

describe('the wait for the lock’s answer always ends', () => {
  let hand = handLocks()
  beforeEach(() => {
    hand = handLocks()
  })

  it('the request fails: the press ends as with no lock, and is not held for the next ask', async () => {
    const r = rig()
    r.opens(one)
    await flush()
    r.flow.create()
    const pressed = r.flow.get()
    r.asks[0]!.fail(new DOMException('no', 'SecurityError'))
    await settle()
    const told = r.flow.get()
    // The press asked again by itself; that one fails too.
    const asks = r.asks.length
    r.asks[1]!.fail(new DOMException('no', 'SecurityError'))
    await settle()
    expect({
      pressed,
      told,
      asks,
      after: r.flow.get(),
      lockAsks: r.asks.length,
      asked: r.asked(),
    }).toEqual({
      pressed: HELD,
      told: { name: 'other-tab' },
      asks: 2,
      after: { name: 'other-tab' },
      lockAsks: 2,
      asked: 0,
    })
  })

  it('the request is answered with no lock: the wait ends, and the lock says that another tab has it', async () => {
    const lock = tabLock(memory(), 'tab-a', Date.now, hand.locks)
    const first = lock.prime()
    const out = lock.asking()
    hand.asks[0]!.none()
    await flush()
    await expect(first).resolves.toBeUndefined()
    expect({
      out: out === first,
      after: lock.asking(),
      mine: lock.take(),
    }).toEqual({ out: true, after: null, mine: false })
  })

  it('the request fails: the wait ends, with no lock', async () => {
    const lock = tabLock(memory(), 'tab-a', Date.now, hand.locks)
    const first = lock.prime()
    hand.asks[0]!.fail(new DOMException('no', 'SecurityError'))
    await flush()
    await expect(first).resolves.toBeUndefined()
    expect(lock.asking()).toBeNull()
  })

  it('the first ask is granted: whoever was told "another tab" meanwhile hears it', async () => {
    const lock = tabLock(memory(), 'tab-a', Date.now, hand.locks)
    const heard = vi.fn()
    lock.onHeld(heard)
    void lock.prime()
    const before = lock.take()
    hand.asks[0]!.grant()
    await flush()
    expect({
      before,
      heard: heard.mock.calls.length,
      mine: lock.take(),
    }).toEqual({ before: false, heard: 1, mine: true })
  })
})

describe('a press that was told "another tab" before the lock answered', () => {
  it('Try again in a sheet opened again, then the lock is this tab’s: back where it was pressed, with no new passkey', async () => {
    const r = rig({
      grantGift: vi.fn(
        async (): Promise<GiftResult> => ({ ok: false, reason: 'network' })
      ),
    })
    const body = r.opens(one)
    r.asks[0]!.grant()
    await flush()
    r.flow.create()
    await settle()
    const refused = r.flow.get()
    // Closed for a moment: the lock goes. Opened again: asked for anew.
    r.closes(body)
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS)
    r.opens(one)
    await flush()
    r.flow.retry()
    const told = r.flow.get()
    r.asks[1]!.grant()
    await settle()
    expect({
      refused,
      told,
      after: r.flow.get(),
      asked: r.asked(),
      lockAsks: r.asks.length,
    }).toEqual({
      refused: { name: 'refused', reason: 'network' },
      told: { name: 'other-tab' },
      after: { name: 'refused', reason: 'network' },
      asked: 1,
      lockAsks: 2,
    })
  })
})

describe('the bar’s own press before the lock has answered', () => {
  it('opens the sheet as before, and holds no press with no sheet', async () => {
    const r = rig()
    void r.flow.arm()
    await flush()
    const taken = r.flow.pressNow(one)
    const pressed = r.flow.get()
    r.asks[0]!.grant()
    await settle()
    expect({
      taken,
      pressed,
      after: r.flow.get(),
      asked: r.asked(),
    }).toEqual({
      taken: false,
      pressed: { name: 'preparing' },
      after: { name: 'preparing' },
      asked: 0,
    })
  })

  it('with the answer here, the bar’s press asks for the passkey at once', async () => {
    const r = rig()
    void r.flow.arm()
    r.asks[0]!.grant()
    await flush()
    expect({ taken: r.flow.pressNow(one), asked: r.asked() }).toEqual({
      taken: true,
      asked: 1,
    })
  })
})

describe('a signed-in start shows its button once the offer and the lock’s answer are both here', () => {
  it('the offer first, the lock later: no button, then the button, and one press sends once', async () => {
    const r = rig()
    r.opens(one, true)
    await flush()
    const waits = { view: r.flow.get(), button: r.flow.canCreate() }
    // A press where the button will be is no press: nothing is held.
    r.flow.create()
    await vi.advanceTimersByTimeAsync(HELD_PRESS_MS + 1)
    const pressedEarly = { view: r.flow.get(), sent: r.sent() }
    r.asks[0]!.grant()
    await flush()
    const shows = { view: r.flow.get(), button: r.flow.canCreate() }
    await settle()
    const untouched = r.sent()
    r.flow.create()
    await settle()
    expect({
      waits,
      pressedEarly,
      shows,
      untouched,
      sent: r.sent(),
      asked: r.asked(),
    }).toEqual({
      waits: { view: { name: 'preparing' }, button: false },
      pressedEarly: { view: { name: 'preparing' }, sent: 0 },
      shows: { view: START, button: true },
      untouched: 0,
      sent: 1,
      asked: 0,
    })
  })

  it('the lock first, the offer later: the button comes with the offer, as before', async () => {
    let offer: (answer: Prepared) => void = () => {}
    const r = rig({
      prepare: vi.fn(
        () => new Promise<Prepared>((resolve) => (offer = resolve))
      ),
    })
    r.opens(one, true)
    r.asks[0]!.grant()
    await flush()
    const waits = r.flow.get()
    offer({ create: 'challenge-1', mode: 'grant', gift, perTip: gift })
    await flush()
    const shows = r.flow.get()
    r.flow.create()
    await settle()
    expect({ waits, shows, sent: r.sent() }).toEqual({
      waits: { name: 'preparing' },
      shows: START,
      sent: 1,
    })
  })

  it('another tab has the lock: the button comes, and its press says "another tab"', async () => {
    const r = rig()
    r.opens(one, true)
    await flush()
    const waits = r.flow.get()
    r.asks[0]!.none()
    await flush()
    const shows = r.flow.get()
    r.flow.create()
    await settle()
    expect({ waits, shows, told: r.flow.get(), sent: r.sent() }).toEqual({
      waits: { name: 'preparing' },
      shows: START,
      told: { name: 'other-tab' },
      sent: 0,
    })
  })

  it('the request for the lock fails: the button comes', async () => {
    const r = rig()
    r.opens(one, true)
    await flush()
    const waits = r.flow.get()
    r.asks[0]!.fail(new DOMException('no', 'SecurityError'))
    await flush()
    expect({ waits, shows: r.flow.get(), button: r.flow.canCreate() }).toEqual({
      waits: { name: 'preparing' },
      shows: START,
      button: true,
    })
  })

  it('the sheet is closed while it waits: nothing comes back, and nothing is sent', async () => {
    const r = rig()
    const body = r.opens(one, true)
    await flush()
    const waits = r.flow.get()
    r.closes(body)
    r.asks[0]!.grant()
    await settle()
    const after = r.flow.get()
    await vi.advanceTimersByTimeAsync(DISPOSE_AFTER_MS + 100)
    expect({
      waits,
      after,
      later: r.flow.get(),
      sent: r.sent(),
      asked: r.asked(),
    }).toEqual({
      waits: { name: 'preparing' },
      after: { name: 'preparing' },
      later: { name: 'preparing' },
      sent: 0,
      asked: 0,
    })
  })

  it('no view of it ever says "tap again"', async () => {
    const r = rig()
    const seen: unknown[] = []
    r.flow.subscribe(() => seen.push(r.flow.get()))
    r.opens(one, true)
    await flush()
    r.flow.create()
    await vi.advanceTimersByTimeAsync(HELD_PRESS_MS + 1)
    r.flow.create()
    r.asks[0]!.grant()
    await settle()
    expect(seen.filter((view) => JSON.stringify(view).includes('tap'))).toEqual(
      []
    )
    expect(r.flow.get()).toEqual(START)
  })
})
