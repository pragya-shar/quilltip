import { MAX_KEY_DAYS } from '@/convex/lib/practiceKeyDays'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { FIRST_TIP_FOR_MS } from '@/lib/payments/firstTipRequest'
import { paymentsStore } from '@/lib/payments/store'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import {
  RENEW_EVERY_MS,
  renewPracticeKeyQuietly,
  resetQuietRenewal,
  tipFromPracticeHere as pressOnThisPhone,
} from '@/shell/firstTipBar'
import { sheetStack } from '@/shell/sheetStack'
import { giftMark } from '@/components/newcomer/giftMark'
import { FLOW_LIMIT_MS, type TipIntent } from '@/components/newcomer/flow'
import {
  LATE_CAP_MS,
  RENEW_AHEAD_MS,
  practiceHereAfterSignIn,
  renewQuietly,
  resetKeyAsks,
  tipFromPracticeHere,
} from '@/components/newcomer/practiceHere'
import {
  installNewcomerServices,
  type GiftKeyResult,
  type NewcomerServices,
} from '@/components/newcomer/services'
import { firstTipTitle } from '@/components/newcomer/title'
import { words } from '@/components/newcomer/words'

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: { text: 'It is the line.', startOffset: 0, endOffset: 15 },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent

const P3 =
  'You are signed in. Your practice money is ready to tip on this phone.'

/** A clock the test moves: `wait` resolves at once and moves time on;
 * one ask's bound never fires unless `hang` is set. */
function fakeClock(hang = false) {
  let t = 0
  return {
    now: () => t,
    wait: (ms: number) => {
      t += ms
      return Promise.resolve()
    },
    after: (ms: number) => {
      if (!hang) return new Promise<void>(() => {})
      t += ms
      return Promise.resolve()
    },
  }
}

const ACCT = 'acct-1'
const account = () => ACCT

const answers = (...list: GiftKeyResult[]) => {
  const registerGiftKey = vi.fn(
    async (): Promise<GiftKeyResult> => list.shift() ?? { ok: true }
  )
  return { registerGiftKey, account }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

/** The browser's storage, for the mark. */
function memoryStorage() {
  const items = new Map<string, string>()
  return {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
    get length() {
      return items.size
    },
    key: (i: number) => [...items.keys()][i] ?? null,
  }
}

beforeEach(() => {
  vi.stubGlobal('window', {
    localStorage: memoryStorage(),
    addEventListener: () => {},
    removeEventListener: () => {},
  })
  firstTipWriter.set({ phase: 'idle' })
})
afterEach(() => {
  resetKeyAsks()
  installNewcomerServices(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const opening = (id: string) =>
  firstTipWriter.set({
    phase: 'opening',
    id,
    articleId: 'a1',
    passage: intent.passage,
    amount: intent.amount,
    detail: '',
  })

describe('after a passkey sign-in on a new phone', () => {
  it('registers the key with no prompt and says it once', async () => {
    const services = answers({ ok: true })
    const step = practiceHereAfterSignIn(services, fakeClock())
    expect(await step.run()).toBe(P3)
    expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
  })

  it('says nothing on a phone that had the key before, and keeps the mark', async () => {
    giftMark.set(ACCT)
    const step = practiceHereAfterSignIn(answers({ ok: true }), fakeClock())
    expect(await step.run()).toBeNull()
    expect(giftMark.had(ACCT)).toBe(true)
  })

  it('marks this browser once the key is live', async () => {
    expect(giftMark.had(ACCT)).toBe(false)
    await practiceHereAfterSignIn(answers({ ok: true }), fakeClock()).run()
    expect(giftMark.had(ACCT)).toBe(true)
  })

  it('says nothing when the account has no practice money left', async () => {
    const step = practiceHereAfterSignIn(answers({ ok: 'none' }), fakeClock())
    expect(await step.run()).toBeNull()
  })

  it('says nothing when it fails: the press asks again', async () => {
    const refused = practiceHereAfterSignIn(
      answers({ ok: false, reason: 'paused' }),
      fakeClock()
    )
    expect(await refused.run()).toBeNull()
    const thrown = practiceHereAfterSignIn(
      { account, registerGiftKey: () => Promise.reject(new Error('offline')) },
      fakeClock()
    )
    expect(await thrown.run()).toBeNull()
  })

  it('asks again while the answer is pending', async () => {
    const services = answers({ ok: 'pending' }, { ok: 'pending' }, { ok: true })
    const step = practiceHereAfterSignIn(services, fakeClock())
    expect(await step.run()).toBe(P3)
    expect(services.registerGiftKey).toHaveBeenCalledTimes(3)
  })

  it('stops at the limit when it stays pending', async () => {
    const clock = fakeClock()
    const services = {
      account,
      registerGiftKey: vi.fn(async () => ({ ok: 'pending' }) as const),
    }
    const step = practiceHereAfterSignIn(services, clock)
    expect(await step.run()).toBeNull()
    expect(clock.now()).toBeLessThanOrEqual(FLOW_LIMIT_MS)
  })

  it('stops at the limit when an ask never answers', async () => {
    const clock = fakeClock(true)
    const step = practiceHereAfterSignIn(
      { account, registerGiftKey: () => new Promise<GiftKeyResult>(() => {}) },
      clock
    )
    expect(await step.run()).toBeNull()
    expect(clock.now()).toBe(FLOW_LIMIT_MS)
  })
})

describe('a signed-in press on a new phone, practice money covering it', () => {
  it('shows Sending at once, then hands the bar exactly this tip', async () => {
    let land!: (answer: GiftKeyResult) => void
    installNewcomerServices({
      account,
      registerGiftKey: () => new Promise<GiftKeyResult>((r) => (land = r)),
    } as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    expect(pressOnThisPhone(intent)).toBe(true)
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      articleId: 'a1',
      amount: intent.amount,
      detail: '',
    })
    await vi.waitFor(() => expect(land).toBeTypeOf('function'))
    land({ ok: true })
    await vi.waitFor(() =>
      expect(firstTip.get()).toMatchObject({
        phase: 'ready',
        amount: intent.amount,
        passage: intent.passage,
        // Said once, with the Sent result.
        note: 'Your practice money is ready to tip on this phone.',
      })
    )
  })

  it("the key request is for the reader who pressed, never whoever is signed in once the press's code has loaded", async () => {
    const readers: unknown[] = []
    const services = {
      // Another reader is signed in by the time the code has loaded.
      account: () => 'reader-now',
      registerGiftKey: vi.fn(async (input?: { reader?: string | null }) => {
        readers.push(input?.reader)
        return { ok: true } as GiftKeyResult
      }),
    }
    opening('p-who')
    await tipFromPracticeHere(intent, services, {
      id: 'p-who',
      user: 'reader-pressed',
      clock: fakeClock(),
    })
    expect(readers).toEqual(['reader-pressed'])
  })

  it('the ready tip carries the price read at the press, before the key request; with none known it carries none', async () => {
    const order: string[] = []
    const priced = {
      account: () => 'reader-1',
      notePress: vi.fn(async () => {
        order.push('price')
        return 0.1234
      }),
      registerGiftKey: vi.fn(async () => {
        order.push('key')
        return { ok: true } as GiftKeyResult
      }),
    }
    opening('p-price')
    await tipFromPracticeHere(intent, priced, {
      id: 'p-price',
      user: 'reader-1',
      clock: fakeClock(),
    })
    expect(order).toEqual(['price', 'key'])
    expect(firstTip.get()).toMatchObject({ phase: 'ready', priceUsd: 0.1234 })
    // The price could not be read: no price on the tip, so the bar never
    // hands it (FirstTipHandoff ends it unsent).
    const unpriced = {
      ...priced,
      notePress: vi.fn(async () => null),
    }
    opening('p-none')
    await tipFromPracticeHere(intent, unpriced, {
      id: 'p-none',
      user: 'reader-1',
      clock: fakeClock(),
    })
    expect(firstTip.get()).toMatchObject({ phase: 'ready', id: 'p-none' })
    expect(firstTip.get()).not.toHaveProperty('priceUsd')
  })

  it('a press, and the step after a sign-in, never ask for a renewal only: a new phone keeps its own way', async () => {
    const press = answers({ ok: true })
    opening('p1')
    await tipFromPracticeHere(intent, press, { id: 'p1', clock: fakeClock() })
    const step = answers({ ok: true })
    await practiceHereAfterSignIn(step, fakeClock()).run()
    const renewOnly = (calls: unknown[][]) =>
      calls.map((c) => (c[0] as { renewOnly?: boolean } | undefined)?.renewOnly)
    expect({
      press: renewOnly(press.registerGiftKey.mock.calls),
      step: renewOnly(step.registerGiftKey.mock.calls),
    }).toEqual({ press: [false], step: [false] })
  })

  it('is off when the path is off', () => {
    firstTip.setEnabled(false)
    expect(pressOnThisPhone(intent)).toBe(false)
    expect(firstTip.get()).toEqual({ phase: 'idle' })
  })

  it("practice money spent or today's out: refused, and the first tip's refusal opens", async () => {
    const open = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    for (const [answer, reason] of [
      [{ ok: false, reason: 'had-today' }, 'had-today'],
      [{ ok: 'none' }, 'run-out'],
    ] as [GiftKeyResult, string][]) {
      opening('p1')
      await tipFromPracticeHere(intent, answers(answer), {
        id: 'p1',
        clock: fakeClock(),
      })
      expect(firstTip.get()).toEqual({
        phase: 'refused',
        id: 'p1',
        articleId: 'a1',
      })
      expect(open).toHaveBeenLastCalledWith('first-tip', {
        intent,
        title: firstTipTitle(intent),
        refused: reason,
      })
    }
  })

  it('no answer: refused, the bar says so, and no sheet opens', async () => {
    const open = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    opening('p1')
    await tipFromPracticeHere(
      intent,
      answers({ ok: false, reason: 'network' }),
      {
        id: 'p1',
        clock: fakeClock(),
      }
    )
    expect(firstTip.get().phase).toBe('refused')
    expect(open).not.toHaveBeenCalled()
  })

  describe('the phone slept while the key was asked for', () => {
    /** The key's answer is heard `ms` after the press; the limits of the
     * wait slept with the phone. */
    const heardAfter = (ms: number) => {
      const clock = fakeClock()
      const registerGiftKey = vi.fn(async (): Promise<GiftKeyResult> => {
        await clock.wait(ms)
        return { ok: true }
      })
      return { clock, services: { account, registerGiftKey } }
    }

    it('the press is a second under four minutes old: the bar gets its tip', async () => {
      const { clock, services } = heardAfter(FIRST_TIP_FOR_MS - 1_000)
      opening('p1')
      await tipFromPracticeHere(intent, services, { id: 'p1', clock })
      expect(firstTip.get()).toMatchObject({ phase: 'ready', id: 'p1' })
    })

    it('the press is four minutes old: nothing is sent, the bar says so, and the next press sends', async () => {
      const open = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
      const { clock, services } = heardAfter(FIRST_TIP_FOR_MS)
      opening('p1')
      await tipFromPracticeHere(intent, services, { id: 'p1', clock })
      expect(firstTip.get()).toEqual({
        phase: 'refused',
        id: 'p1',
        articleId: 'a1',
        notSent: true,
        unconfirmed: true,
      })
      expect(open).not.toHaveBeenCalled()
      // The key is this phone's all the same.
      expect(giftMark.had(ACCT)).toBe(true)
      opening('p2')
      await tipFromPracticeHere(intent, answers({ ok: true }), {
        id: 'p2',
        clock,
      })
      expect(firstTip.get()).toMatchObject({ phase: 'ready', id: 'p2' })
    })

    it.each([
      ['a second under four minutes', FIRST_TIP_FOR_MS - 1_000, 'ready', 1],
      ['four minutes', FIRST_TIP_FOR_MS, 'refused', 0],
      ['set back: made after the time the clock shows', -1, 'refused', 0],
    ])(
      'the step began late, and the press counts: %s old',
      async (_, ms, phase, asked) => {
        const { clock, services } = heardAfter(0)
        const at = clock.now() - ms
        opening('p1')
        const press = { at, steady: 7, seenRevision: 'a', waited: true }
        await tipFromPracticeHere(intent, services, { id: 'p1', press, clock })
        expect(firstTip.get()).toMatchObject(
          phase === 'ready'
            ? { phase, pressedAt: at, steady: 7, seenRevision: 'a' }
            : { phase, notSent: true, unconfirmed: true }
        )
        // An old press asks for no key either.
        expect(services.registerGiftKey).toHaveBeenCalledTimes(asked)
      }
    )

    it('the price came last, four minutes after the press: nothing is sent either', async () => {
      const clock = fakeClock()
      const services = {
        ...answers({ ok: true }),
        notePress: async () => {
          await tick()
          await clock.wait(FIRST_TIP_FOR_MS)
          return 0.1234
        },
      }
      opening('p1')
      await tipFromPracticeHere(intent, services, { id: 'p1', clock })
      expect(firstTip.get()).toMatchObject({ phase: 'refused', notSent: true })
    })
  })

  it('a renewal at the press says nothing', async () => {
    giftMark.set(ACCT)
    opening('p1')
    await tipFromPracticeHere(intent, answers({ ok: true }), {
      id: 'p1',
      clock: fakeClock(),
    })
    const now = firstTip.get()
    expect(now.phase).toBe('ready')
    expect('note' in now).toBe(false)
  })

  it('an answer for an older press changes nothing', async () => {
    firstTipWriter.set({
      phase: 'opening',
      id: 'p2',
      articleId: 'a1',
      passage: intent.passage,
      amount: intent.amount,
      detail: '',
    })
    await tipFromPracticeHere(intent, answers({ ok: true }), {
      id: 'p1',
      clock: fakeClock(),
    })
    expect(firstTip.get()).toMatchObject({ phase: 'opening', id: 'p2' })
    await tick()
  })
})

describe('the practice key kept live out of sight', () => {
  /** This browser's key: ends in `ms` from now (negative: ended), or none
   * held (null). */
  const ends = (ms: number | null) => ({
    account,
    forgetGiftKey: async () => {},
    registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => ({ ok: true })),
    giftKey: vi.fn(async () =>
      ms === null
        ? ({ held: false } as const)
        : ({ held: true, endsAt: ms } as const)
    ),
  })

  it('leaves a phone that never had the key to the sign-in and the press', async () => {
    const services = ends(null)
    expect(await renewQuietly(services, fakeClock())).toBe('never-had')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it('does nothing for a key this browser does not hold: a new phone is a visible step', async () => {
    giftMark.set(ACCT)
    const services = ends(null)
    expect(await renewQuietly(services, fakeClock())).toBe('not-held')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it('does nothing for another account than the one whose key this browser held', async () => {
    giftMark.set('acct-2')
    const services = ends(-60_000)
    expect(await renewQuietly(services, fakeClock())).toBe('never-had')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it('asks nothing while the key has more than a day left', async () => {
    giftMark.set(ACCT)
    const services = ends(RENEW_AHEAD_MS + 60_000)
    expect(await renewQuietly(services, fakeClock())).toBe('fresh')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it('renews a key held here that ends within a day, or has ended', async () => {
    for (const left of [2 * 60 * 60_000, -60_000]) {
      giftMark.set(ACCT)
      const services = ends(left)
      expect(await renewQuietly(services, fakeClock())).toBe('renewed')
      expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
    }
  })

  it('a press during a quiet renewal waits for the same ask', async () => {
    giftMark.set(ACCT)
    let land!: (answer: GiftKeyResult) => void
    const services = {
      registerGiftKey: vi.fn(
        () => new Promise<GiftKeyResult>((r) => (land = r))
      ),
      account,
      forgetGiftKey: async () => {},
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
    }
    const renewal = renewQuietly(services, fakeClock())
    await vi.waitFor(() => expect(land).toBeTypeOf('function'))
    opening('p1')
    const press = tipFromPracticeHere(intent, services, {
      id: 'p1',
      clock: fakeClock(),
    })
    land({ ok: true })
    expect(await renewal).toBe('renewed')
    await press
    expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
    expect(firstTip.get().phase).toBe('ready')
  })

  it('a press that joined a quiet renewal which failed asks once itself', async () => {
    giftMark.set(ACCT)
    let fail!: (answer: GiftKeyResult) => void
    const services = {
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (fail = r)))
        .mockResolvedValueOnce({ ok: true }),
      account,
      forgetGiftKey: async () => {},
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
    }
    const renewal = renewQuietly(services, fakeClock())
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
    opening('p1')
    const press = tipFromPracticeHere(intent, services, {
      id: 'p1',
      clock: fakeClock(),
    })
    fail({ ok: false, reason: 'network' })
    expect(await renewal).toBe('not-renewed')
    await press
    expect(services.registerGiftKey).toHaveBeenCalledTimes(2)
    expect(firstTip.get().phase).toBe('ready')
  })

  it('a refusal changes nothing now', async () => {
    giftMark.set(ACCT)
    const services = {
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({ ok: false, reason: 'run-out' })
      ),
      account,
      forgetGiftKey: async () => {},
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
    }
    expect(await renewQuietly(services, fakeClock())).toBe('not-renewed')
    expect(firstTip.get()).toEqual({ phase: 'idle' })
  })

  it('a key that ended longer ago than a key lives is not renewed quietly: nothing is asked (only a visible step takes the new-phone way)', async () => {
    giftMark.set(ACCT)
    const DAY = 24 * 60 * 60_000
    const longAgo = ends(-(MAX_KEY_DAYS * DAY + 60_000))
    const lately = ends(-(MAX_KEY_DAYS * DAY - 60_000))
    expect({
      longAgo: await renewQuietly(longAgo, fakeClock()),
      longAgoAsks: longAgo.registerGiftKey.mock.calls.length,
      lately: await renewQuietly(lately, fakeClock()),
    }).toEqual({
      longAgo: 'ended-long-ago',
      longAgoAsks: 0,
      lately: 'renewed',
    })
  })

  it('readers taking turns keep their own wait: A, then B, then A again asks nothing for A', async () => {
    resetQuietRenewal()
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    let reader = 'reader-a'
    const asked: string[] = []
    const services = {
      account: () => reader,
      forgetGiftKey: async () => {},
      registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => {
        asked.push(reader)
        return { ok: true }
      }),
      giftKey: vi.fn(
        async () => ({ held: true, endsAt: Date.now() - 60_000 }) as const
      ),
    }
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    giftMark.set('reader-a')
    const as = async (who: string, at: number) => {
      reader = who
      giftMark.set(who)
      paymentsStore.setSession(`${who}|s1`)
      renewPracticeKeyQuietly(at)
      await new Promise((r) => setTimeout(r, 20))
    }
    try {
      await as('reader-a', 0)
      await as('reader-b', 1_000)
      await as('reader-a', 2_000)
      expect(asked).toEqual(['reader-a', 'reader-b'])
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('asks at most once in RENEW_EVERY_MS, however often it is called', async () => {
    resetQuietRenewal()
    giftMark.set(ACCT)
    // Ended a minute ago, by the real clock this call reads.
    const services = ends(Date.now() - 60_000)
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession(`${ACCT}|s1`)
    try {
      renewPracticeKeyQuietly(0)
      renewPracticeKeyQuietly(1_000)
      await vi.waitFor(() =>
        expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
      )
      renewPracticeKeyQuietly(RENEW_EVERY_MS + 1)
      await vi.waitFor(() =>
        expect(services.registerGiftKey).toHaveBeenCalledTimes(2)
      )
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('another reader on this page renews at once: the throttle and the ask are per reader', async () => {
    resetQuietRenewal()
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    let reader = 'reader-a'
    const asked: string[] = []
    const services = {
      account: () => reader,
      forgetGiftKey: async () => {},
      // Reader A's ask is still open when B signs in.
      registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => {
        asked.push(reader)
        return reader === 'reader-a'
          ? new Promise<GiftKeyResult>(() => {})
          : { ok: true }
      }),
      giftKey: vi.fn(
        async () => ({ held: true, endsAt: Date.now() - 60_000 }) as const
      ),
    }
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    giftMark.set('reader-a')
    paymentsStore.setSession('reader-a|s1')
    renewPracticeKeyQuietly(0)
    await vi.waitFor(() => expect(asked).toEqual(['reader-a']))
    // Reader B signs in on the same page, a moment later.
    reader = 'reader-b'
    giftMark.set('reader-b')
    paymentsStore.setSession('reader-b|s2')
    renewPracticeKeyQuietly(1_000)
    await vi.waitFor(() => expect(asked).toEqual(['reader-a', 'reader-b']))
    paymentsStore.setSession(null)
  })

  it('a reader change while the key is read: nothing is asked, for either reader', async () => {
    let reader = 'reader-a'
    giftMark.set('reader-a')
    const services = {
      account: () => reader,
      forgetGiftKey: async () => {},
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({ ok: true })
      ),
      giftKey: vi.fn(async () => {
        // Reader B signs in while A's key is read.
        reader = 'reader-b'
        return { held: true, endsAt: -1 } as const
      }),
    }
    expect(await renewQuietly(services, fakeClock(), 'reader-a')).toBe(
      'reader-changed'
    )
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it("the renewal asks for the reader its caller read, not the session's at a later step", async () => {
    giftMark.set('reader-a')
    // The caller read reader A. The session says B until the key is read,
    // and A again after: only the caller's reader holds the mark.
    let keyRead = false
    const services = {
      ...ends(-1),
      account: () => (keyRead ? 'reader-a' : 'reader-b'),
      giftKey: vi.fn(async () => {
        keyRead = true
        return { held: true, endsAt: -1 } as const
      }),
    }
    expect(await renewQuietly(services, fakeClock(), 'reader-a')).toBe(
      'renewed'
    )
    expect(services.registerGiftKey).toHaveBeenCalledWith(
      expect.objectContaining({ reader: 'reader-a', renewOnly: true })
    )
  })

  it('a press that joined a failed renewal asks once itself, and no more if that fails too', async () => {
    giftMark.set(ACCT)
    let fail!: (answer: GiftKeyResult) => void
    const services = {
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (fail = r)))
        .mockResolvedValue({ ok: false, reason: 'network' }),
      account,
      forgetGiftKey: async () => {},
      giftKey: vi.fn(async () => ({ held: true, endsAt: -1 }) as const),
    }
    const renewal = renewQuietly(services, fakeClock())
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'))
    opening('p1')
    const press = tipFromPracticeHere(intent, services, {
      id: 'p1',
      clock: fakeClock(),
    })
    fail({ ok: false, reason: 'network' })
    await renewal
    await press
    expect(services.registerGiftKey).toHaveBeenCalledTimes(2)
    expect(firstTip.get().phase).toBe('refused')
  })

  it("a request past its bound is waited for: the reader's next ask sends nothing until it ends", async () => {
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    // The sign-in step's wait ends at its bound; its request is still out.
    expect(
      await practiceHereAfterSignIn(services, fakeClock(true)).run()
    ).toBeNull()
    opening('p1')
    const press = tipFromPracticeHere(intent, services, {
      id: 'p1',
      clock: fakeClock(),
    })
    await tick()
    const whileOut = services.registerGiftKey.mock.calls.length
    land({ ok: 'pending' })
    await press
    expect({
      whileOut,
      after: services.registerGiftKey.mock.calls.length,
      phase: firstTip.get().phase,
    }).toEqual({ whileOut: 1, after: 2, phase: 'ready' })
  })

  it("the press's time left is read after that wait: a wait that used it up asks nothing", async () => {
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, fakeClock(true)).run()
    let t = 0
    const clock = {
      now: () => t,
      wait: async () => {},
      after: () => new Promise<void>(() => {}),
    }
    opening('p1')
    const press = tipFromPracticeHere(intent, services, { id: 'p1', clock })
    await tick()
    t = FLOW_LIMIT_MS + 1
    land({ ok: 'pending' })
    await press
    expect({
      asks: services.registerGiftKey.mock.calls.length,
      phase: firstTip.get().phase,
    }).toEqual({ asks: 1, phase: 'refused' })
  })

  it("keeps this tab's last renewals of eight readers; the browser's own start still holds the oldest to its ten minutes", async () => {
    resetQuietRenewal()
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    let reader = ''
    const asked: string[] = []
    const services = {
      account: () => reader,
      forgetGiftKey: async () => {},
      registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => {
        asked.push(reader)
        return { ok: true }
      }),
      giftKey: vi.fn(
        async () => ({ held: true, endsAt: Date.now() - 60_000 }) as const
      ),
    }
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    const as = async (who: string, at: number) => {
      reader = who
      giftMark.set(who)
      paymentsStore.setSession(`${who}|s1`)
      renewPracticeKeyQuietly(at)
      await new Promise((r) => setTimeout(r, 20))
    }
    try {
      const readers = Array.from({ length: 9 }, (_, i) => `reader-${i}`)
      for (const [i, who] of readers.entries()) await as(who, i * 1_000)
      // Reader 0's entry here went with the ninth, but the start this
      // browser keeps still holds it; reader 2's is kept here too.
      await as('reader-0', 9_000)
      await as('reader-2', 10_000)
      const within = [...asked]
      await as('reader-0', RENEW_EVERY_MS + 1)
      expect({ within, after: asked.slice(within.length) }).toEqual({
        within: readers,
        after: ['reader-0'],
      })
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('one tab at a time: a tab that finds the renewal under way in another asks nothing, and keeps no wait of its own', async () => {
    resetQuietRenewal()
    giftMark.set(ACCT)
    const services = ends(Date.now() - 60_000)
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    const names: string[] = []
    let heldElsewhere = true
    vi.stubGlobal('navigator', {
      locks: {
        // Another tab holds the lock at first, and does not let it go: a
        // request that would wait for it waits for ever; one with
        // ifAvailable gets none.
        request: async (
          name: string,
          options: { ifAvailable?: boolean },
          work: (lock: object | null) => unknown
        ) => {
          names.push(name)
          if (heldElsewhere && !options.ifAvailable)
            return new Promise(() => {})
          return work(heldElsewhere ? null : {})
        },
      },
    })
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession(`${ACCT}|s1`)
    try {
      renewPracticeKeyQuietly(0)
      await new Promise((r) => setTimeout(r, 20))
      const skipped = services.registerGiftKey.mock.calls.length
      // The other tab is done: this tab's next call, a moment later, takes
      // the lock and renews.
      heldElsewhere = false
      renewPracticeKeyQuietly(1_000)
      await vi.waitFor(() =>
        expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
      )
      expect({ names, skipped }).toEqual({
        names: [
          `quilltip:practice-renewal:${ACCT}`,
          `quilltip:practice-renewal:${ACCT}`,
        ],
        skipped: 0,
      })
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('tabs opened one after another: one renewal in ten minutes for the reader, across them', async () => {
    resetQuietRenewal()
    giftMark.set(ACCT)
    const services = ends(Date.now() - 60_000)
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession(`${ACCT}|s1`)
    // Each tab: its own memory, this browser's storage.
    const tab = async (at: number) => {
      resetQuietRenewal()
      renewPracticeKeyQuietly(at)
      await new Promise((r) => setTimeout(r, 20))
      return services.registerGiftKey.mock.calls.length
    }
    try {
      expect([
        await tab(0),
        await tab(60_000),
        await tab(RENEW_EVERY_MS + 1),
      ]).toEqual([1, 1, 2])
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it("the bar's renewal is for the reader its session names, read once, even if the services name another first", async () => {
    resetQuietRenewal()
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    let keyRead = false
    const services = {
      ...ends(-1),
      // Another reader until the key is read, then this session's.
      account: () => (keyRead ? 'reader-p' : 'reader-q'),
      giftKey: vi.fn(async () => {
        keyRead = true
        return { held: true, endsAt: Date.now() - 60_000 } as const
      }),
    }
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    giftMark.set('reader-p')
    paymentsStore.setSession('reader-p|s1')
    try {
      renewPracticeKeyQuietly(0)
      await vi.waitFor(() =>
        expect(services.registerGiftKey).toHaveBeenCalledWith(
          expect.objectContaining({ reader: 'reader-p', renewOnly: true })
        )
      )
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('a late request that registered the key answers the next ask: no second request, and the mark is set', async () => {
    giftMark.clear()
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, fakeClock(true)).run()
    land({ ok: true })
    await tick()
    const marked = giftMark.had(ACCT)
    opening('p1')
    await tipFromPracticeHere(intent, services, {
      id: 'p1',
      clock: fakeClock(),
    })
    expect({
      marked,
      asks: services.registerGiftKey.mock.calls.length,
      phase: firstTip.get().phase,
    }).toEqual({ marked: true, asks: 1, phase: 'ready' })
  })

  it("the sign-in step's time is counted from its start: a wait for a late request that used it up asks nothing", async () => {
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, fakeClock(true)).run()
    let t = 0
    const clock = {
      now: () => t,
      wait: async () => {},
      after: () => new Promise<void>(() => {}),
    }
    const step = practiceHereAfterSignIn(services, clock).run()
    await tick()
    t = FLOW_LIMIT_MS + 1
    land({ ok: 'pending' })
    expect({
      said: await step,
      asks: services.registerGiftKey.mock.calls.length,
    }).toEqual({ said: null, asks: 1 })
  })

  it('a late request out for longer than its cap is given up on: the next ask goes ahead', async () => {
    let t = 0
    const clock = (late: boolean) => ({
      now: () => t,
      wait: async (ms: number) => void (t += ms),
      after: (ms: number) =>
        late
          ? Promise.resolve().then(() => void (t += ms))
          : new Promise<void>(() => {}),
    })
    const services = {
      account,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        // Never answers.
        .mockImplementationOnce(() => new Promise(() => {}))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, clock(true)).run()
    t += LATE_CAP_MS + 1
    expect(await practiceHereAfterSignIn(services, clock(false)).run()).toBe(
      words.practiceHere
    )
    expect(services.registerGiftKey).toHaveBeenCalledTimes(2)
  })

  it('a key read that never answers ends the quiet renewal, with nothing asked', async () => {
    giftMark.set(ACCT)
    const services = {
      ...ends(-1),
      giftKey: vi.fn(() => new Promise<never>(() => {})),
    }
    expect(await renewQuietly(services, fakeClock(true))).toBe('not-renewed')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it("the quiet renewal's time is counted from its start: a key read that used it up asks nothing", async () => {
    giftMark.set(ACCT)
    let t = 0
    const clock = {
      now: () => t,
      wait: async () => {},
      after: () => new Promise<void>(() => {}),
    }
    const services = {
      ...ends(-1),
      giftKey: vi.fn(async () => {
        t = FLOW_LIMIT_MS + 1
        return { held: true, endsAt: -1 } as const
      }),
    }
    expect(await renewQuietly(services, clock)).toBe('not-renewed')
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it('a stored renewal start later than now (the clock went back) does not hold the renewal off', async () => {
    resetQuietRenewal()
    giftMark.set(ACCT)
    const services = ends(Date.now() - 60_000)
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    vi.spyOn(paymentsStore, 'readSession').mockImplementation(() => {})
    paymentsStore.setSession(`${ACCT}|s1`)
    window.localStorage.setItem(
      `qt:practice-renewal-start:${ACCT}`,
      String(10 * RENEW_EVERY_MS)
    )
    try {
      renewPracticeKeyQuietly(1_000)
      await vi.waitFor(() =>
        expect(services.registerGiftKey).toHaveBeenCalledTimes(1)
      )
    } finally {
      paymentsStore.setSession(null)
    }
  })

  it('the step after a sign-in asks for the user that sign-in named, and for no one if another is signed in by then', async () => {
    let now = 'reader-s'
    const services = {
      account: () => now,
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({ ok: true })
      ),
    }
    const step = practiceHereAfterSignIn(services, fakeClock())
    await step.run({ user: 'reader-s' })
    const forItsUser = services.registerGiftKey.mock.calls.map(
      (c) => (c as unknown[])[0]
    )
    // Another tab signed someone else in before the step ran.
    now = 'reader-t'
    services.registerGiftKey.mockClear()
    const said = await step.run({ user: 'reader-s' })
    expect({
      forItsUser,
      said,
      asksForAnother: services.registerGiftKey.mock.calls.length,
    }).toEqual({
      forItsUser: [expect.objectContaining({ reader: 'reader-s' })],
      said: null,
      asksForAnother: 0,
    })
  })

  it("a late answer for a reader who has gone sets no mark, and is not kept for that reader's next ask", async () => {
    let now = 'reader-l'
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account: () => now,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, fakeClock(true)).run({
      user: 'reader-l',
    })
    // Reader M signs in here; then the late answer lands.
    now = 'reader-m'
    giftMark.set('reader-m')
    land({ ok: true })
    await tick()
    const markIsM = giftMark.had('reader-m')
    // Reader L back: their next ask is a request of its own.
    now = 'reader-l'
    await practiceHereAfterSignIn(services, fakeClock()).run({
      user: 'reader-l',
    })
    expect({
      markIsM,
      asks: services.registerGiftKey.mock.calls.length,
    }).toEqual({ markIsM: true, asks: 2 })
  })

  it('a late answer kept for its reader answers no ask once another reader is signed in', async () => {
    let now = 'reader-n'
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account: () => now,
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, fakeClock(true)).run({
      user: 'reader-n',
    })
    // It lands while reader N is signed in: kept for their next ask.
    land({ ok: true })
    await tick()
    // Reader O signs in; a press still names reader N.
    now = 'reader-o'
    opening('p1')
    await tipFromPracticeHere(intent, services, {
      id: 'p1',
      user: 'reader-n',
      clock: fakeClock(),
    })
    expect(services.registerGiftKey).toHaveBeenCalledTimes(2)
  })

  it("sign-out clears the key requests still out and the quiet renewal's stored starts", async () => {
    let land!: (answer: GiftKeyResult) => void
    const services = {
      account,
      forgetGiftKey: async () => {},
      registerGiftKey: vi
        .fn<() => Promise<GiftKeyResult>>()
        .mockImplementationOnce(() => new Promise((r) => (land = r)))
        .mockResolvedValue({ ok: true }),
    }
    await practiceHereAfterSignIn(services, fakeClock(true)).run({
      user: ACCT,
    })
    window.localStorage.setItem(`qt:practice-renewal-start:${ACCT}`, '1')
    window.localStorage.setItem('qt:another-key', 'kept')
    installNewcomerServices(services as unknown as NewcomerServices)
    firstTip.setEnabled(true)
    const { clearNewcomer } = await import('@/shell/signOut/newcomerClear')
    await clearNewcomer()
    // The same account signs in again; the old request lands after.
    await practiceHereAfterSignIn(services, fakeClock()).run({ user: ACCT })
    land({ ok: true })
    expect({
      start: window.localStorage.getItem(`qt:practice-renewal-start:${ACCT}`),
      other: window.localStorage.getItem('qt:another-key'),
      asks: services.registerGiftKey.mock.calls.length,
    }).toEqual({ start: null, other: 'kept', asks: 2 })
  })
})

describe('a press past the renewal window: a passkey sign-in, not a dead end', () => {
  it("a press refused for its session (sign in again) opens the first tip's sheet on its renewal view", async () => {
    const open = vi.spyOn(sheetStack, 'open').mockReturnValue(true)
    const services = {
      account,
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({
          ok: false,
          reason: 'sign-in-again',
        })
      ),
    }
    opening('p1')
    await tipFromPracticeHere(intent, services, {
      id: 'p1',
      clock: fakeClock(),
    })
    expect({
      opened: open.mock.calls.map((c) => [
        c[0],
        (c[1] as { refused?: string } | undefined)?.refused,
      ]),
      bar: firstTip.get().phase,
    }).toEqual({
      opened: [['first-tip', 'sign-in-again']],
      bar: 'refused',
    })
  })

  it('an answer in time sets the mark only for its own reader, when another signed in meanwhile', async () => {
    giftMark.set('reader-w')
    let now = 'reader-v'
    const services = {
      account: () => now,
      registerGiftKey: vi.fn(async (): Promise<GiftKeyResult> => {
        // Reader W signs in while V's request is answered.
        now = 'reader-w'
        return { ok: true }
      }),
    }
    await practiceHereAfterSignIn(services, fakeClock()).run({
      user: 'reader-v',
    })
    expect({
      v: giftMark.had('reader-v'),
      w: giftMark.had('reader-w'),
    }).toEqual({ v: false, w: true })
  })

  it('a sign-in whose user could not be read asks nothing: the next press asks for its own reader', async () => {
    const services = answers({ ok: true })
    expect(
      await practiceHereAfterSignIn(services, fakeClock()).run({ user: null })
    ).toBeNull()
    expect(services.registerGiftKey).not.toHaveBeenCalled()
  })

  it("the quiet renewal judges time left by the server's ledgers, not this device's clock", async () => {
    giftMark.set(ACCT)
    const services = {
      account,
      forgetGiftKey: async () => {},
      registerGiftKey: vi.fn(
        async (): Promise<GiftKeyResult> => ({ ok: true })
      ),
      // By this device's clock it ends in a year; by the ledgers, in an hour.
      giftKey: vi.fn(
        async () =>
          ({
            held: true,
            endsAt: 365 * 24 * 60 * 60_000,
            leftMs: 60 * 60_000,
          }) as const
      ),
    }
    expect(await renewQuietly(services, fakeClock())).toBe('renewed')
  })
})
