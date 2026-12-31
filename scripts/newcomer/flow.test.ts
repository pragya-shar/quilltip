import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import {
  firstTip,
  firstTipUnderWay,
  firstTipWriter,
  HANDED_LIMIT_MS,
  SLOW_AFTER_MS,
} from '@/shell/firstTip'
import {
  createFlow,
  FLOW_LIMIT_MS,
  PENDING_RETRY_MS,
  PREPARED_MAX_MS,
  PROMPT_LOOK_MS,
  type Flow,
  type TipIntent,
} from '@/components/newcomer/flow'
import { HELD_PRESS_MS } from '@/components/newcomer/flowLimit'
import {
  NewcomerError,
  type GiftResult,
  type NewcomerServices,
  type Prepared,
} from '@/components/newcomer/services'
import { tabLock, LOCK_KEY, LOCK_STALE_MS } from '@/components/newcomer/tabLock'
import { words } from '@/components/newcomer/words'
import { PASSKEY_HINT_MS } from '@/lib/passkey/promptWait'
import { figureHold } from '@/shell/figureHold'

const intent = tipIntent({
  path: '/tomas/ledger',
  articleId: 'a1',
  passage: {
    text: 'You cannot write a person next to a tap at a gate.',
    startOffset: 10,
    endOffset: 61,
  },
  amount: { cents: 100, display: '$1.00', short: '$1' },
  writer: 'Tomás Reyes',
}) as TipIntent

const gift = { cents: 500, display: '$5.00', short: '$5' }
const perTip = gift

/** A promise the test settles by hand. */
function later<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

function setup(
  over: Partial<NewcomerServices> = {},
  mode: Prepared['mode'] = 'grant',
  extra: { signedIn?: () => boolean } = {}
) {
  const calls: string[] = []
  const services: NewcomerServices = {
    support: () => 'yes',
    prepare: vi.fn(async () => ({ create: 'challenge', mode, gift, perTip })),
    // XLM's price at the press, USD.
    notePress: async () => 0.12,
    createPasskey: vi.fn(() => {
      calls.push('createPasskey')
      return Promise.resolve({ passkey: 'pk' })
    }),
    openAccount: vi.fn(async () => {
      calls.push('openAccount')
      return { account: 'a' }
    }),
    deviceKey: vi.fn(async () => ({ publicKey: 'dev', extractable: false })),
    grantGift: vi.fn(async (): Promise<GiftResult> => {
      calls.push('grantGift')
      return { ok: true }
    }),
    registerGiftKey: vi.fn(async () => ({ ok: true }) as const),
    giftKey: vi.fn(async () => ({ held: false }) as const),
    account: () => 'acct-1',
    forgetGiftKey: vi.fn(async () => {}),
    ...over,
  }
  const ui = { open: vi.fn(), close: vi.fn() }
  const timers: { ms: number; run: () => void }[] = []
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  }
  const flow = createFlow({
    services,
    ui,
    lock: tabLock(storage, 'tab-a', Date.now, () => null),
    after: (ms, run) => {
      const t = { ms, run }
      timers.push(t)
      return () => {
        const i = timers.indexOf(t)
        if (i >= 0) timers.splice(i, 1)
      }
    },
    ...extra,
  })
  return { flow, services, ui, timers, calls, store, storage }
}

/** Opens the sheet and waits for the prepared answer. */
async function opened<S extends ReturnType<typeof setup>>(s: S) {
  s.flow.open(intent)
  await tick()
  return s
}

beforeEach(() => {
  firstTipWriter.set({ phase: 'idle' })
  firstTipWriter.pressing(false)
})
afterEach(() => vi.restoreAllMocks())

describe('the start sheet', () => {
  it('prepares when the sheet opens, then shows the start', async () => {
    const s = setup()
    s.flow.open(intent)
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('calls the system prompt before create() returns: nothing awaited first', async () => {
    const s = await opened(setup())
    s.flow.create()
    // Synchronously, inside the tap.
    expect(s.services.createPasskey).toHaveBeenCalledWith(
      'challenge',
      expect.any(Function)
    )
    expect(s.flow.get()).toEqual({ name: 'prompting' })
  })

  it("the run that opens the account gives its key step that same run, and ends it: the account made just now is that run's only", async () => {
    const s = await opened(setup())
    s.flow.create()
    for (let i = 0; i < 20 && !s.calls.includes('grantGift'); i++) await tick()
    await tick()
    const run = vi.mocked(s.services.openAccount).mock.calls[0]![1]
    expect(run).toBeInstanceOf(AbortSignal)
    expect(vi.mocked(s.services.deviceKey).mock.calls[0]![0]).toMatchObject({
      signal: run,
    })
    expect(run!.aborted).toBe(true)
  })

  it('never gates on the platform check: support comes from the service', async () => {
    const s = await opened(setup({ support: () => 'in-app' }))
    expect(s.flow.get()).toEqual({ name: 'unsupported', why: 'in-app' })
    const t = await opened(setup({ support: () => 'no' }))
    expect(t.flow.get()).toEqual({ name: 'unsupported', why: 'no' })
  })

  it('offline at open: the press asks again and makes no prompt', async () => {
    const prepare = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ create: 'c2', mode: 'grant', gift, perTip })
    const s = await opened(setup({ prepare }))
    expect(s.flow.get()).toEqual({ name: 'start', note: 'offline' })
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('no first tip with a passkey now: says so before the press, and asks for no passkey', async () => {
    const prepare = vi.fn(async () => ({
      create: 'c',
      mode: 'none' as const,
      gift,
      perTip,
    }))
    const s = await opened(setup({ prepare }))
    expect(s.flow.get()).toEqual({ name: 'no-gift', why: 'practice' })
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(firstTip.get().phase).toBe('idle')
  })
})

describe('an offer that ages while the sheet stands open', () => {
  const offer = (create: unknown, mode: Prepared['mode'] = 'grant') =>
    ({ create, mode, gift, perTip }) as Prepared
  /** An open start whose offer has aged; `answer` ends the new question. */
  const aged = async (signedIn: boolean, first: unknown = 'one') => {
    let answer!: { with: (p: Prepared) => void; fail: () => void }
    const prepare = vi
      .fn()
      .mockResolvedValueOnce(offer(first))
      .mockImplementationOnce(
        () =>
          new Promise<Prepared>((done, no) => {
            answer = {
              with: done,
              fail: () => no(new NewcomerError('network')),
            }
          })
      )
      .mockResolvedValue(offer('three'))
    const s = setup({ prepare, dispose: vi.fn() })
    s.flow.open(intent, { signedIn })
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    s.timers.find((t) => t.ms === PREPARED_MAX_MS)!.run()
    expect(prepare).toHaveBeenCalledTimes(2)
    return { ...s, answer }
  }

  it('signed in: a press during the new question sends the tip, once', async () => {
    const s = await aged(true)
    expect(s.flow.asksAgain()).toBe(false)
    s.flow.create()
    await tick()
    await tick()
    expect(s.calls).toEqual(['grantGift'])
    s.answer.with(offer('two'))
    await tick()
    s.flow.create()
    await tick()
    expect(s.calls).toEqual(['grantGift'])
  })

  it('signed in: the new offer takes the place of the old one, which is given back unless it goes on', async () => {
    const s = await aged(true)
    s.answer.with({ ...offer('two'), gift: { ...gift, cents: 300 } })
    await tick()
    expect(s.flow.offer()?.gift.cents).toBe(300)
    expect(s.services.dispose).toHaveBeenCalledExactlyOnceWith('one')
    const same = await aged(true, 'two')
    same.answer.with(offer('two'))
    await tick()
    expect(same.services.dispose).not.toHaveBeenCalled()
  })

  it('signed in: with no answer the old offer is gone, and the button asks again', async () => {
    const s = await aged(true)
    s.answer.fail()
    await tick()
    expect(s.flow.asksAgain()).toBe(true)
    s.flow.create()
    await tick()
    expect(s.calls).toEqual([])
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.flow.asksAgain()).toBe(false)
  })

  it('signed in, the sheet closed: the old offer goes, and the next opening asks for one', async () => {
    const s = setup({ dispose: vi.fn() })
    s.flow.open(intent, { signedIn: true })
    await tick()
    s.flow.dismiss()
    s.timers.find((t) => t.ms === PREPARED_MAX_MS)!.run()
    expect(s.services.dispose).toHaveBeenCalledExactlyOnceWith('challenge')
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    s.flow.open(intent, { signedIn: true })
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
  })

  it.each([true, false])(
    'practice money has run out meanwhile (signed in: %s): the sheet says so, with no button that does nothing',
    async (signedIn) => {
      const s = await aged(signedIn)
      s.answer.with(offer(null, 'none'))
      await tick()
      expect(s.flow.get()).toEqual({ name: 'no-gift', why: 'practice' })
    }
  )

  it('signed out: a press during the new question is held, and opens the passkey prompt once, with the new challenge', async () => {
    const s = await aged(false)
    s.flow.create()
    expect(s.flow.get()).toEqual({ name: 'preparing', held: true })
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    s.answer.with(offer('two'))
    await tick()
    expect(s.services.createPasskey).toHaveBeenCalledExactlyOnceWith(
      'two',
      expect.any(Function)
    )
  })

  it('signed out: with no answer the next press is held too, never lost', async () => {
    const s = await aged(false)
    s.answer.fail()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.flow.asksAgain()).toBe(false)
    s.flow.create()
    expect(s.flow.get()).toEqual({ name: 'preparing', held: true })
    await tick()
    expect(s.services.createPasskey).toHaveBeenCalledExactlyOnceWith(
      'three',
      expect.any(Function)
    )
  })
})

describe('the button says what its press does, whenever the offer changes', () => {
  const offer = (create: unknown, mode: Prepared['mode'] = 'grant') =>
    ({ create, mode, gift, perTip }) as Prepared
  /** The button's words: drawn when the flow tells, as the sheet draws them. */
  const drawn = (s: ReturnType<typeof setup>) => {
    let again = s.flow.asksAgain()
    s.flow.subscribe(() => {
      again = s.flow.asksAgain()
    })
    return () => (again ? 'Try again' : 'the passkey')
  }
  /** An open start whose passkey window ended in `kind`. */
  const ended = async (
    kind: 'network' | 'expired',
    over: Partial<NewcomerServices>
  ) => {
    const createPasskey = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError(kind))
      .mockResolvedValue({ passkey: 'pk' })
    const s = await opened(setup({ createPasskey, ...over }))
    s.flow.create()
    await tick()
    return { ...s, createPasskey, says: drawn(s) }
  }

  it('the passkey window ended offline, and the offer ages: "Try again" at once, and its press asks again', async () => {
    const next = later<Prepared>()
    const s = await ended('network', {
      prepare: vi
        .fn()
        .mockResolvedValueOnce(offer('one'))
        .mockReturnValueOnce(next.promise),
    })
    expect([s.flow.get(), s.says()]).toEqual([
      { name: 'start', note: 'offline' },
      'the passkey',
    ])
    s.timers.find((t) => t.ms === PREPARED_MAX_MS)!.run()
    expect(s.says()).toBe('Try again')
    s.flow.create()
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    next.resolve(offer('two'))
    await tick()
    expect([s.flow.get(), s.says()]).toEqual([
      { name: 'start', note: null },
      'the passkey',
    ])
    expect(s.createPasskey).toHaveBeenCalledTimes(1)
  })

  it('the challenge ran out at the passkey window, and practice money is gone: the sheet says so', async () => {
    const s = await ended('expired', {
      prepare: vi
        .fn()
        .mockResolvedValueOnce(offer('one'))
        .mockResolvedValueOnce(offer(null, 'none')),
    })
    expect(s.flow.get()).toEqual({ name: 'no-gift', why: 'practice' })
  })

  it('the challenge ran out at the passkey window: the note stays, and the next press opens it again with the new one', async () => {
    const s = await ended('expired', {
      prepare: vi
        .fn()
        .mockResolvedValueOnce(offer('one'))
        .mockResolvedValueOnce(offer('two')),
    })
    expect(s.flow.get()).toEqual({ name: 'start', note: 'cancelled' })
    s.flow.create()
    expect(s.createPasskey).toHaveBeenLastCalledWith(
      'two',
      expect.any(Function)
    )
  })
})

describe('a line chosen before the press', () => {
  it('makes the plain offer reads only: no challenge until a press opens the sheet', async () => {
    const s = setup({ warm: vi.fn() })
    s.flow.warm()
    await tick()
    expect(s.services.warm).toHaveBeenCalledTimes(1)
    // No registration challenge: that spends a rate budget on the server.
    expect(s.services.prepare).not.toHaveBeenCalled()
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    s.flow.open(intent)
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('reads nothing without passkey support, or while a sheet has its offer', async () => {
    const none = setup({ support: () => 'in-app', warm: vi.fn() })
    none.flow.warm()
    expect(none.services.warm).not.toHaveBeenCalled()
    const s = await opened(setup({ warm: vi.fn() }))
    s.flow.warm()
    expect(s.services.warm).not.toHaveBeenCalled()
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
  })

  it('services with no early read: a choice asks for nothing', async () => {
    const s = setup()
    s.flow.warm()
    await tick()
    expect(s.services.prepare).not.toHaveBeenCalled()
  })
})

describe('the system sheet', () => {
  it.each([
    ['cancelled', 'cancelled'],
    ['expired', 'cancelled'],
    ['exists', 'exists'],
    ['network', 'offline'],
    ['page-retired', 'page-retired'],
    ['failed', 'failed'],
  ] as const)(
    '%s: back to the same sentence with the note %s, nothing sent',
    async (kind, note) => {
      const s = await opened(
        setup({
          createPasskey: vi.fn(() => Promise.reject(new NewcomerError(kind))),
        })
      )
      s.flow.create()
      await tick()
      expect(s.flow.get()).toEqual({ name: 'start', note })
      expect(s.services.openAccount).not.toHaveBeenCalled()
      expect(firstTip.get().phase).toBe('idle')
      // The lock is free for the next press.
      expect(s.store.has(LOCK_KEY)).toBe(false)
    }
  )

  it('signed in by the press: no account, the start is the signed-in one, and its press sends with no passkey', async () => {
    const s = await opened(
      setup({
        createPasskey: vi.fn(() =>
          Promise.reject(new NewcomerError('signed-in'))
        ),
      })
    )
    s.flow.create()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: 'signed-in' })
    expect(s.flow.signedInStart()).toBe(true)
    expect(s.services.openAccount).not.toHaveBeenCalled()
    expect(s.store.has(LOCK_KEY)).toBe(false)
    // The next press is the signed-in reader's: no second passkey.
    s.flow.create()
    await tick()
    await tick()
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.calls).toContain('grantGift')
    expect(s.flow.get().name).toBe('away')
  })

  describe('a refusal as signed in, then the session goes (signed out elsewhere)', () => {
    const refused = async () => {
      let session = true
      const s = await opened(
        setup(
          {
            createPasskey: vi.fn(() =>
              session
                ? Promise.reject(new NewcomerError('signed-in'))
                : Promise.resolve({ passkey: 'pk' })
            ),
          },
          'grant',
          { signedIn: () => session }
        )
      )
      s.flow.create()
      await tick()
      expect(s.flow.get()).toEqual({ name: 'start', note: 'signed-in' })
      return {
        s,
        leave: () => {
          session = false
        },
      }
    }

    it('the next press sends nothing and offers the passkey again', async () => {
      const { s, leave } = await refused()
      leave()
      s.flow.create()
      await tick()
      expect(s.flow.get()).toEqual({ name: 'start', note: null })
      expect(s.flow.signedInStart()).toBe(false)
      expect(s.calls).not.toContain('grantGift')
      expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
      // That press makes the passkey and the account.
      s.flow.create()
      await tick()
      await tick()
      expect(s.services.createPasskey).toHaveBeenCalledTimes(2)
      expect(s.calls).toContain('openAccount')
    })

    it('also with an offer asked for as signed in, which has no challenge: the first press asks for one and makes the passkey', async () => {
      // As the live services: a challenge only for a reader with no account,
      // and the next one asked for where none is here.
      const one = { fresh: false }
      const nextChallenge = vi.fn((create: unknown) =>
        (create as typeof one).fresh
          ? null
          : Promise.resolve().then(() => void (one.fresh = true))
      )
      const made: boolean[] = []
      let session = true
      const s = await opened(
        setup(
          {
            prepare: vi.fn(async (_onOffer?: unknown, signedIn?: boolean) => {
              one.fresh = !signedIn
              return { create: one, mode: 'grant', gift, perTip } as Prepared
            }),
            nextChallenge,
            createPasskey: vi.fn((create) => {
              if (session) return Promise.reject(new NewcomerError('signed-in'))
              made.push((create as typeof one).fresh)
              return Promise.resolve({ passkey: 'pk' })
            }),
          },
          'grant',
          { signedIn: () => session }
        )
      )
      s.flow.create()
      await tick()
      expect(s.flow.signedInStart()).toBe(true)
      // The offer ages, and is asked for again: as signed in now.
      s.timers.find((t) => t.ms === PREPARED_MAX_MS)!.run()
      await tick()
      expect(vi.mocked(s.services.prepare).mock.lastCall).toEqual([
        expect.any(Function),
        true,
      ])
      session = false
      s.flow.sessionChanged()
      expect(s.flow.get()).toEqual({ name: 'start', note: null })
      expect(s.flow.signedInStart()).toBe(false)
      nextChallenge.mockClear()
      s.flow.create()
      expect(s.flow.get()).toEqual({ name: 'preparing', held: true })
      await tick()
      await tick()
      expect(nextChallenge).toHaveBeenCalled()
      expect(made).toEqual([true])
      expect(s.calls).toContain('openAccount')
    })

    it('the sheet follows the change at once, and on its next opening', async () => {
      const { s, leave } = await refused()
      s.flow.sessionChanged()
      // Still signed in: unchanged.
      expect(s.flow.get()).toEqual({ name: 'start', note: 'signed-in' })
      leave()
      s.flow.sessionChanged()
      expect(s.flow.get()).toEqual({ name: 'start', note: null })
      expect(s.flow.signedInStart()).toBe(false)

      const again = await refused()
      again.s.flow.dismiss()
      again.leave()
      again.s.flow.open(intent)
      await tick()
      expect(again.s.flow.get()).toEqual({ name: 'start', note: null })
      expect(again.s.flow.signedInStart()).toBe(false)
    })

    it('a press from that start was refused too: the bar’s next press is the passkey again', async () => {
      const { s, leave } = await refused()
      vi.mocked(s.services.grantGift).mockResolvedValue({
        ok: false,
        reason: 'sign-in-again',
      })
      s.flow.create()
      await tick()
      await tick()
      expect(s.flow.get().name).toBe('refused')
      s.flow.dismiss()
      leave()
      await s.flow.arm()
      expect(s.flow.signedInStart()).toBe(false)
      expect(s.flow.pressNow(intent)).toBe(true)
      expect(s.services.createPasskey).toHaveBeenCalledTimes(2)
    })

    it.each([
      ['the sheet that says so', (flow: Flow) => flow.sessionChanged()],
      ['its Try again', (flow: Flow) => flow.retry()],
    ])('and %s is the passkey start, with nothing sent', async (_, how) => {
      const { s, leave } = await refused()
      vi.mocked(s.services.grantGift).mockResolvedValue({
        ok: false,
        reason: 'sign-in-again',
      })
      s.flow.create()
      await tick()
      await tick()
      s.flow.sessionChanged()
      expect(s.flow.get().name).toBe('refused')
      leave()
      how(s.flow)
      await tick()
      expect(s.flow.get()).toEqual({ name: 'start', note: null })
      expect(s.flow.signedInStart()).toBe(false)
      expect(s.services.grantGift).toHaveBeenCalledTimes(1)
      expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    })

    it('and while its session stays, that refusal stays too', async () => {
      const { s } = await refused()
      vi.mocked(s.services.grantGift).mockResolvedValue({
        ok: false,
        reason: 'sign-in-again',
      })
      s.flow.create()
      await tick()
      await tick()
      s.flow.dismiss()
      await s.flow.arm()
      expect(s.flow.get().name).toBe('refused')
      expect(s.flow.pressNow(intent)).toBe(false)
    })

    it('a sheet opened for a signed-in reader keeps its start', async () => {
      const s = setup({}, 'grant', { signedIn: () => false })
      s.flow.open(intent, { signedIn: true })
      await tick()
      s.flow.sessionChanged()
      expect(s.flow.signedInStart()).toBe(true)
    })
  })

  it('a challenge that ran out is prepared again for the next press', async () => {
    const s = await opened(
      setup({
        createPasskey: vi.fn(() =>
          Promise.reject(new NewcomerError('expired'))
        ),
      })
    )
    s.flow.create()
    await tick()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
  })

  it('unsupported after all: the no-passkey view', async () => {
    const s = await opened(
      setup({
        createPasskey: vi.fn(() =>
          Promise.reject(new NewcomerError('unsupported'))
        ),
      })
    )
    s.flow.create()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'unsupported', why: 'no' })
  })
})

describe('one prompt: the gift', () => {
  it('closes the sheet at once; the bar takes the tip, then gets it ready to send', async () => {
    const account = later<{ account: string }>()
    const s = await opened(setup({ openAccount: vi.fn(() => account.promise) }))
    s.flow.create()
    await tick()
    expect(s.ui.close).toHaveBeenCalledTimes(1)
    expect(s.flow.get()).toEqual({ name: 'away' })
    const opening = firstTip.get()
    expect(opening).toMatchObject({
      phase: 'opening',
      articleId: 'a1',
      amount: intent.amount,
      passage: intent.passage,
      detail: words.opening,
    })
    account.resolve({ account: 'a' })
    await tick()
    await tick()
    expect(s.services.grantGift).toHaveBeenCalledWith(
      expect.objectContaining({
        devicePublicKey: 'dev',
        sent: expect.any(Function),
        signal: expect.any(AbortSignal),
      })
    )
    expect(firstTip.get()).toMatchObject({
      phase: 'ready',
      articleId: 'a1',
      amount: intent.amount,
    })
    // The bar sends it and says so: the store goes idle.
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error('not ready')
    firstTip.handed(ready.id)
    // The bar's controller is sending: still nothing accepted.
    expect(firstTip.get().phase).toBe('handed')
    firstTip.settled(ready.id)
    expect(firstTip.get().phase).toBe('idle')
  })

  it('says it is still opening from 8 s, without moving anything else', async () => {
    const s = await opened(
      setup({ openAccount: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    await tick()
    const slow = s.timers.find((t) => t.ms === SLOW_AFTER_MS)
    expect(slow).toBeDefined()
    slow!.run()
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      detail: words.openingSlow,
    })
  })

  it('past "still opening", no later step says "opening" again', async () => {
    const account = later<{ account: string }>()
    const gift = later<{ ok: true }>()
    const s = await opened(
      setup({
        openAccount: vi.fn(() => account.promise),
        grantGift: vi.fn(() => gift.promise),
      })
    )
    const heard: string[] = []
    const stop = firstTip.subscribe(() => {
      const now = firstTip.get()
      if ('detail' in now && now.detail) heard.push(now.detail)
    })
    s.flow.create()
    await tick()
    s.timers.find((t) => t.ms === SLOW_AFTER_MS)!.run()
    account.resolve({ account: 'a' })
    await tick()
    await tick()
    gift.resolve({ ok: true })
    await tick()
    await tick()
    stop()
    expect(firstTip.get()).toMatchObject({
      phase: 'ready',
      detail: words.moneyReady,
    })
    const each = heard.filter((detail, i) => detail !== heard[i - 1])
    expect(each).toEqual([words.opening, words.openingSlow, words.moneyReady])
  })

  it.each(['run-out', 'had-today', 'paused'] as const)(
    'gift refused (%s): the account is ready, the tip was not sent',
    async (reason) => {
      const s = await opened(
        setup({
          grantGift: vi.fn(async () => ({ ok: false as const, reason })),
        })
      )
      s.flow.create()
      await tick()
      await tick()
      await tick()
      expect(firstTip.get().phase).toBe('refused')
      expect(s.flow.get()).toEqual({ name: 'refused', reason })
      expect(s.ui.open).toHaveBeenCalledWith(intent)
      expect(words.refused[reason]).toMatch(/not sent/)
    }
  )

  it('no answer from the gift: asked again with the same key, never "not sent"', async () => {
    const grantGift = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ ok: true })
    const s = await opened(setup({ grantGift }))
    s.flow.create()
    await tick()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'away' })
    expect(firstTip.get().phase).toBe('opening')
    s.timers.find((t) => t.ms === PENDING_RETRY_MS)!.run()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    expect(
      grantGift.mock.calls.map(
        (c) => (c[0] as { devicePublicKey: string }).devicePublicKey
      )
    ).toEqual(['dev', 'dev'])
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.services.openAccount).toHaveBeenCalledTimes(1)
  })

  it('no answer from the account: Try again signs in with the same passkey', async () => {
    const openAccount = vi.fn(() =>
      Promise.reject(new NewcomerError('network'))
    )
    const signInWithPasskey = vi.fn(async () => ({ account: 'a' }))
    const s = await opened(setup({ openAccount, signInWithPasskey }))
    s.flow.create()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    expect(firstTip.get().phase).toBe('refused')
    // Sent once more with no prompt; no answer again.
    s.flow.retry()
    await tick()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    expect(signInWithPasskey).not.toHaveBeenCalled()
    s.flow.retry()
    await tick()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(openAccount).toHaveBeenCalledTimes(2)
    expect(signInWithPasskey).toHaveBeenCalledTimes(1)
  })

  it('Not now after a refusal: the bar is back to idle, nothing sent', async () => {
    const s = await opened(
      setup({
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'run-out' as const,
        })),
      })
    )
    s.flow.create()
    await tick()
    await tick()
    await tick()
    s.flow.dismiss()
    expect(firstTip.get().phase).toBe('idle')
  })

  it('a second tab making the account: told so, no prompt', async () => {
    const s = await opened(setup())
    s.store.set(LOCK_KEY, JSON.stringify({ tab: 'tab-b', at: Date.now() }))
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(s.flow.get()).toEqual({ name: 'other-tab' })
  })

  it('a lock left by a tab that went away does not block', async () => {
    const s = await opened(setup())
    s.store.set(
      LOCK_KEY,
      JSON.stringify({ tab: 'tab-b', at: Date.now() - LOCK_STALE_MS - 1 })
    )
    s.flow.create()
    expect(s.services.createPasskey).toHaveBeenCalled()
  })

  it('counts exactly one system prompt on the main path', async () => {
    const s = await opened(setup())
    s.flow.create()
    await tick()
    await tick()
    await tick()
    expect(firstTip.get().phase).toBe('ready')
    const prompts = s.calls.filter((c) => c === 'createPasskey')
    expect(prompts).toEqual(['createPasskey'])
  })
})

describe('the tab lock', () => {
  it('lets the same tab take it again, and storage that throws refuses nothing', () => {
    const store = new Map<string, string>()
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    }
    const a = tabLock(storage, 'a', Date.now, () => null)
    const b = tabLock(storage, 'b', Date.now, () => null)
    expect(a.take()).toBe(true)
    expect(a.take()).toBe(true)
    expect(b.take()).toBe(false)
    a.release()
    expect(b.take()).toBe(true)
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {},
      removeItem: () => {},
    }
    expect(tabLock(broken, 'c', Date.now, () => null).take()).toBe(true)
    expect(tabLock(null, 'd', Date.now, () => null).take()).toBe(true)
  })
})

describe('after the first tip', () => {
  it('a later signed-out press starts afresh, never on the old account', async () => {
    const s = await opened(setup())
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error('not ready')
    firstTip.handed(ready.id)
    firstTip.settled(ready.id)
    // Signed out later, and a new press on this page: a new challenge.
    s.flow.open(intent)
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
    s.flow.create()
    expect(s.services.createPasskey).toHaveBeenCalledTimes(2)
  })

  it('frees the lock when the account does not open, so another tab may try', async () => {
    const s = await opened(
      setup({
        openAccount: vi.fn(() => Promise.reject(new NewcomerError('network'))),
      })
    )
    s.flow.create()
    for (let i = 0; i < 3; i++) await tick()
    expect(s.flow.get()).toEqual({ name: 'account-failed', reason: 'unknown' })
    expect(s.store.has(LOCK_KEY)).toBe(false)
  })
})

describe('a press elsewhere, a late gift, a lost key', () => {
  const other = tipIntent({
    path: '/tomas/ledger',
    articleId: 'a1',
    passage: { text: 'It is the line.', startOffset: 300, endOffset: 315 },
    amount: { cents: 500, display: '$5.00', short: '$5' },
    writer: 'Tomás Reyes',
  }) as TipIntent

  it('a press elsewhere while the account opens says so, with no dead button', async () => {
    const s = await opened(
      setup({ openAccount: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    await tick()
    s.flow.open(other)
    expect(s.flow.get()).toEqual({ name: 'still-opening' })
    // The tip under way keeps its own line.
    expect(s.flow.shown(other)).toBe(intent)
    s.flow.dismiss()
    expect(s.flow.get()).toEqual({ name: 'away' })
  })

  it('a gift refused after the account opened never says the account did not open', async () => {
    const s = await opened(
      setup({
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'network' as const,
        })),
      })
    )
    s.flow.create()
    for (let i = 0; i < 5; i++) await tick()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'network' })
  })

  it('a browser that keeps no key is told so, not "testnet did not answer"', async () => {
    const s = await opened(
      setup({ deviceKey: vi.fn(() => Promise.reject(new Error('IndexedDB'))) })
    )
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'device' })
  })

  it('the balance stays hidden while the bar sends, until it settles', () => {
    firstTipWriter.set({
      phase: 'ready',
      pressedAt: Date.now(),
      id: 'x',
      articleId: 'a1',
      passage: null,
      amount: intent.amount,
    })
    firstTip.handed('x')
    expect(firstTipUnderWay()).toBe(true)
    firstTip.settled('x')
    expect(firstTipUnderWay()).toBe(false)
  })
})

describe('past the usual wait, nothing ends on a guess', () => {
  it('no account answer: the bar keeps "Sending", the attempt and its lock are kept', async () => {
    const s = await opened(
      setup({ openAccount: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    await tick()
    expect(s.timers.some((t) => t.ms === FLOW_LIMIT_MS)).toBe(false)
    expect({
      bar: firstTip.get().phase,
      view: s.flow.get(),
      reopened: s.ui.open.mock.calls.length,
      lock: s.store.has(LOCK_KEY),
    }).toEqual({
      bar: 'opening',
      view: { name: 'away' },
      reopened: 0,
      lock: true,
    })
  })

  it('no gift answer: the bar keeps "Sending", the account is kept', async () => {
    const s = await opened(
      setup({ grantGift: vi.fn(() => new Promise<never>(() => {})) })
    )
    s.flow.create()
    for (let i = 0; i < 3; i++) await tick()
    expect({ bar: firstTip.get().phase, view: s.flow.get() }).toEqual({
      bar: 'opening',
      view: { name: 'away' },
    })
  })
})

describe('the figures hold, phase by phase', () => {
  const base = {
    id: 'p',
    articleId: 'a1',
    passage: null,
    amount: { cents: 100, display: '$1.00', short: '$1' },
  }
  it.each([
    [{ phase: 'idle' as const }, false],
    [{ ...base, phase: 'opening' as const, detail: '' }, true],
    [{ ...base, phase: 'ready' as const, pressedAt: 0 }, true],
    [{ phase: 'handed' as const, id: 'p', articleId: 'a1' }, true],
    [{ phase: 'refused' as const, id: 'p', articleId: 'a1' }, false],
  ])('%o holds: %s', (state, held) => {
    firstTipWriter.set(state)
    expect(firstTipUnderWay()).toBe(held)
  })

  it('a handed tip the bar never settles stops holding at its limit', () => {
    vi.useFakeTimers()
    try {
      firstTipWriter.set({ ...base, phase: 'ready', pressedAt: Date.now() })
      firstTip.handed('p')
      expect(firstTipUnderWay()).toBe(true)
      vi.advanceTimersByTime(HANDED_LIMIT_MS)
      expect(firstTipUnderWay()).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('above what a first tip can be', () => {
  it('keeps the amount as asked and makes no prompt', async () => {
    const fifty = tipIntent({
      path: '/tomas/ledger',
      articleId: 'a1',
      passage: null,
      amount: { cents: 5000, display: '$50.00', short: '$50' },
      writer: 'Tomás Reyes',
    }) as TipIntent
    const s = setup()
    s.flow.open(fifty)
    await tick()
    expect(s.flow.firstTipLimit()).toEqual(gift)
    s.flow.create()
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(s.flow.intent()?.amount).toEqual(fifty.amount)
  })
})

describe('a grant sent and not yet confirmed', () => {
  it('keeps the bar waiting, asks again, and the tip goes when it lands', async () => {
    const grantGift = vi
      .fn()
      .mockResolvedValueOnce({ ok: 'pending' })
      .mockResolvedValueOnce({ ok: true })
    const s = await opened(setup({ grantGift }))
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      detail: words.money,
    })
    s.timers.find((t) => t.ms === PENDING_RETRY_MS)!.run()
    for (let i = 0; i < 4; i++) await tick()
    expect(grantGift).toHaveBeenCalledTimes(2)
    expect(firstTip.get().phase).toBe('ready')
  })
})

describe('the words on the bar only go forward', () => {
  /** Every detail the bar was given, each change once. */
  const said = () => {
    const list: string[] = []
    const stop = firstTip.subscribe(() => {
      const state = firstTip.get()
      const detail = 'detail' in state ? state.detail : undefined
      if (detail && detail !== list.at(-1)) list.push(detail)
    })
    return { list, stop }
  }

  it('account not open, then open, then the money: each once, in order', async () => {
    const grantGift = vi
      .fn()
      .mockResolvedValueOnce({ ok: 'pending', account: 'not-open' })
      .mockResolvedValueOnce({ ok: 'pending' })
      // The server answers from an older read: the words stay.
      .mockResolvedValueOnce({ ok: 'pending', account: 'not-open' })
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValueOnce({ ok: true })
    const s = await opened(setup({ grantGift }))
    const words_ = said()
    const run = async (ms: number) => {
      s.timers.find((t) => t.ms === ms)!.run()
      for (let i = 0; i < 4; i++) await tick()
    }
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    await run(SLOW_AFTER_MS)
    await run(PENDING_RETRY_MS)
    await run(SLOW_AFTER_MS)
    for (let i = 0; i < 3; i++) await run(PENDING_RETRY_MS)
    words_.stop()
    expect(grantGift).toHaveBeenCalledTimes(5)
    expect(words_.list).toEqual([
      words.opening,
      words.openingSlow,
      words.money,
      words.moneySlow,
      words.moneyReady,
    ])
  })

  it('with no answer about the account, it is not said to be open', async () => {
    const s = await opened(
      setup({
        grantGift: vi.fn().mockRejectedValue(new NewcomerError('network')),
      })
    )
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(firstTip.get()).toMatchObject({ detail: words.opening })
  })
})

describe('a passkey prompt nobody answers', () => {
  /** A flow whose prompt stands open, as the browser's does, until the test
   * or `cancel` ends it. */
  function waiting(over: Partial<NewcomerServices> = {}) {
    let reject: ((error: unknown) => void) | null = null
    let resolve: ((made: { passkey: string }) => void) | null = null
    const prompt = { up: false }
    const createPasskey = vi.fn(() => {
      prompt.up = true
      return new Promise<{ passkey: string }>((res, rej) => {
        resolve = res
        reject = rej
      })
    })
    const s = setup({
      createPasskey,
      passkeyPrompt: {
        open: () => prompt.up,
        cancel: () => {
          if (!prompt.up) return
          prompt.up = false
          reject?.(new NewcomerError('cancelled'))
        },
      },
      ...over,
    })
    const hint = () => s.timers.find((t) => t.ms === PASSKEY_HINT_MS)
    return { ...s, prompt, createPasskey, hint, answer: () => resolve }
  }

  it('says so after a few seconds, with a way to try again', async () => {
    const s = await opened(waiting())
    s.flow.create()
    expect(s.flow.get()).toEqual({ name: 'prompting' })
    s.hint()!.run()
    expect(s.flow.get()).toEqual({
      name: 'prompting',
      slow: 'device',
      again: true,
    })
  })

  it('Cancel closes it: no account, nothing sent, and a later press asks again', async () => {
    const s = await opened(waiting())
    s.flow.create()
    s.hint()!.run()
    s.flow.cancelPrompt()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: 'cancelled' })
    expect(firstTip.get().phase).toBe('idle')
    s.flow.create()
    expect(s.createPasskey).toHaveBeenCalledTimes(2)
  })

  it('Try again closes it and asks once more, with a new challenge', async () => {
    const s = await opened(waiting())
    s.flow.create()
    s.hint()!.run()
    s.flow.promptAgain()
    await tick()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
    expect(s.createPasskey).toHaveBeenCalledTimes(2)
    expect(s.flow.get()).toEqual({ name: 'prompting' })
  })

  it('Try again waits for its new challenge as the tip is let go: nothing names that tip any more, and the answer asks for no passkey', async () => {
    const challenge = later<Prepared>()
    const s = await opened(waiting())
    s.flow.create()
    s.hint()!.run()
    vi.mocked(s.services.prepare).mockReturnValueOnce(challenge.promise)
    s.flow.promptAgain()
    await tick()
    const next = { ...intent, amount: gift }
    expect(s.flow.shown(next)).toEqual(intent)
    expect(s.flow.tellsOfAnother(next)).toBe(true)
    expect(s.flow.forgetEnded()).toBe(true)
    expect(s.flow.shown(next)).toEqual(next)
    expect(s.flow.tellsOfAnother(next)).toBe(false)
    challenge.resolve({ create: 'c2', mode: 'grant', gift, perTip })
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.createPasskey).toHaveBeenCalledTimes(1)
  })

  it('answered by the device and not by Quilltip: it says that, and offers no second prompt', async () => {
    const s = await opened(waiting())
    s.flow.create()
    s.hint()!.run()
    s.prompt.up = false
    s.timers.find((t) => t.ms === PROMPT_LOOK_MS)!.run()
    expect(s.flow.get()).toEqual({ name: 'prompting', slow: 'server' })
    s.flow.promptAgain()
    s.flow.cancelPrompt()
    await tick()
    expect(s.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.flow.get()).toEqual({ name: 'prompting', slow: 'server' })
    s.answer()!({ passkey: 'pk' })
    await tick()
    expect(s.flow.get()).toEqual({ name: 'away' })
  })
})

describe('the offer before its challenge', () => {
  it('is known as soon as it is read, while the sheet still prepares', async () => {
    const s = setup({
      prepare: vi.fn((onOffer) => {
        onOffer?.({ mode: 'grant', gift, perTip })
        return new Promise<Prepared>(() => {})
      }),
    })
    const drawn = vi.fn()
    s.flow.subscribe(drawn)
    s.flow.open(intent)
    expect(s.flow.get().name).toBe('preparing')
    expect(s.flow.offer()).toMatchObject({ gift })
    expect(s.flow.firstTipLimit()).toEqual(gift)
    expect(drawn).toHaveBeenCalled()
    expect(s.flow.canCreate()).toBe(false)
  })
})

describe('the live availability', () => {
  it('turns the start sheet to the other ways in, and back, before any press', async () => {
    let tell: (available: boolean) => void = () => {}
    const s = await opened(
      setup({
        watchAvailable: (onChange) => {
          tell = onChange
          return () => {}
        },
      })
    )
    s.flow.watch()
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    tell(false)
    expect(s.flow.get()).toEqual({ name: 'no-gift', why: 'practice' })
    tell(true)
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
  })
})

describe('practice money already on another browser', () => {
  it('is not success: the tip was not sent, and the sheet says where it is', async () => {
    const s = await opened(
      setup({
        grantGift: vi.fn(async () => ({
          ok: false as const,
          reason: 'elsewhere' as const,
        })),
      })
    )
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    expect(firstTip.get().phase).toBe('refused')
    expect(s.flow.get()).toEqual({ name: 'refused', reason: 'elsewhere' })
    expect(words.refused.elsewhere).toMatch(/not sent/)
  })
})

describe('the bar waits from the press that makes a passkey', () => {
  it('holds the account slot and figures from the press until the tip is under way', async () => {
    const made = later<{ id: string }>()
    const s = await opened(
      setup({ createPasskey: vi.fn(() => made.promise) as never })
    )
    expect(figureHold.held()).toBe(false)
    s.flow.create()
    // The system prompt is up: nothing of the account yet, and the slot waits.
    expect(figureHold.held()).toBe(true)
    made.resolve({ id: 'p' })
    await tick()
    expect(firstTipUnderWay()).toBe(true)
    expect(figureHold.held()).toBe(true)
  })

  it('lets go when the prompt is cancelled', async () => {
    const made = later<{ id: string }>()
    const s = await opened(
      setup({ createPasskey: vi.fn(() => made.promise) as never })
    )
    s.flow.create()
    expect(figureHold.held()).toBe(true)
    made.reject(new NewcomerError('cancelled'))
    await tick()
    expect(figureHold.held()).toBe(false)
  })

  it("sends the first tip's request with the gift ask, and hands the bar the server's prepare with it", async () => {
    const s = await opened(setup())
    const made = { prepareId: 'p1', keyId: 0 }
    vi.mocked(s.services.grantGift).mockResolvedValue({
      ok: true,
      prepared: made as never,
    })
    s.flow.create()
    for (let i = 0; i < 6 && firstTip.get().phase !== 'ready'; i++) await tick()
    const asked = vi.mocked(s.services.grantGift).mock.calls[0]![0].tip!
    expect(asked).toMatchObject({
      requestId: expect.any(String),
      articleId: 'a1',
      amountCents: expect.any(Number),
    })
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error('not ready')
    expect(asked.amountCents).toBe(ready.amount.cents)
    expect(asked.highlight).toEqual(ready.passage ?? null)
    expect(ready.first).toEqual({ ...asked, prepared: made })
  })

  it('the bar has the request of its own tip before the gift ask leaves, and in every phase after it', async () => {
    const answer = later<GiftResult>()
    const requestOf = () => {
      const state = firstTip.get()
      if (state.phase === 'ready') return [state.phase, state.first?.requestId]
      return [state.phase, 'requestId' in state && state.requestId]
    }
    let named: unknown
    const grantGift = vi.fn(() => {
      named = requestOf()
      return answer.promise
    })
    const s = await opened(setup({ grantGift }))
    s.flow.create()
    for (let i = 0; i < 6 && !named; i++) await tick()
    const [[asked]] = grantGift.mock.calls as unknown as [
      [{ tip: { requestId: string } }],
    ]
    const { requestId } = asked.tip
    expect(named).toEqual(['opening', requestId])
    // The words change while it waits: the request stays.
    s.timers.find((t) => t.ms === SLOW_AFTER_MS)!.run()
    expect(firstTip.get()).toMatchObject({ detail: words.openingSlow })
    expect(requestOf()).toEqual(['opening', requestId])
    answer.resolve({ ok: true })
    for (let i = 0; i < 6 && firstTip.get().phase !== 'ready'; i++) await tick()
    expect(requestOf()).toEqual(['ready', requestId])
    const ready = firstTip.get()
    firstTip.handed('id' in ready ? ready.id : '')
    expect(requestOf()).toEqual(['handed', requestId])
  })

  it('asks again with the same request: one tip, one request id', async () => {
    const grantGift = vi
      .fn()
      .mockResolvedValueOnce({ ok: 'pending' })
      .mockResolvedValueOnce({ ok: true })
    const s = await opened(setup({ grantGift }))
    s.flow.create()
    for (let i = 0; i < 4; i++) await tick()
    s.timers.find((t) => t.ms === PENDING_RETRY_MS)!.run()
    for (let i = 0; i < 4; i++) await tick()
    const ids = grantGift.mock.calls.map(
      (c) => (c[0] as { tip?: { requestId: string } }).tip?.requestId
    )
    expect(ids.length).toBeGreaterThan(1)
    expect(new Set(ids).size).toBe(1)
    const ready = firstTip.get()
    if (ready.phase !== 'ready') throw new Error('not ready')
    // No prepare from the server: the bar prepares under the same id.
    expect(ready.first).toMatchObject({ requestId: ids[0] })
    expect(ready.first).not.toHaveProperty('prepared')
  })

  it('says the money is ready, through the hand-off', async () => {
    const s = await opened(setup())
    s.flow.create()
    for (let i = 0; i < 6 && firstTip.get().phase !== 'ready'; i++) await tick()
    const ready = firstTip.get()
    expect(ready).toMatchObject({ phase: 'ready', detail: words.moneyReady })
    if (ready.phase !== 'ready') return
    expect(firstTip.handed(ready.id)).toBe(true)
    expect(firstTip.get()).toMatchObject({
      phase: 'handed',
      detail: words.moneyReady,
    })
  })
})

describe('a sheet opened while the passkey prompt is up', () => {
  const other = tipIntent({
    path: '/tomas/ledger',
    articleId: 'a1',
    passage: { text: 'It is the line.', startOffset: 300, endOffset: 315 },
    amount: { cents: 100, display: '$1.00', short: '$1' },
    writer: 'Tomás Reyes',
  }) as TipIntent

  it('keeps the prompting press while the prompt is up', async () => {
    const made = later<{ id: string }>()
    const s = await opened(
      setup({ createPasskey: vi.fn(() => made.promise) as never })
    )
    s.flow.create()
    s.flow.open(other, { articleTitle: 'Other' })
    expect(s.flow.get()).toEqual({ name: 'prompting' })
    expect(s.flow.intent()).toBe(intent)
    expect(s.flow.shown(other)).toBe(intent)
  })

  it('takes the newer opening when the prompt ends with no passkey', async () => {
    const made = later<{ id: string }>()
    const s = await opened(
      setup({ createPasskey: vi.fn(() => made.promise) as never })
    )
    s.flow.create()
    s.flow.open(other, { articleTitle: 'Other', anchor: 'p-2' })
    made.reject(new NewcomerError('cancelled'))
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: 'cancelled' })
    // The sheet shows the newer press, and the next press sends it.
    expect(s.flow.intent()).toBe(other)
    expect(s.flow.intentTitle()).toBe('Other')
    expect(s.flow.intentAnchor()).toBe('p-2')
    expect(s.flow.shown(other)).toBe(other)
  })

  it('sends the prompting press when its passkey is made', async () => {
    const made = later<{ id: string }>()
    const s = await opened(
      setup({ createPasskey: vi.fn(() => made.promise) as never })
    )
    s.flow.create()
    s.flow.open(other)
    made.resolve({ id: 'p' })
    await tick()
    expect(s.flow.intent()).toBe(intent)
    // A later failure of that run never brings the other opening back.
    s.flow.open(other)
    expect(s.flow.intent()).toBe(intent)
  })
})

describe('a press while the sheet prepares', () => {
  /** A flow whose prepared answer, clock and press permission the test
   * sets by hand. */
  function preparing(
    active = true,
    options: { signedIn?: boolean; shown?: () => unknown } = {}
  ) {
    const answer = later<Prepared>()
    let clock = 1_000
    const services = {
      ...setup().services,
      prepare: vi.fn(() => answer.promise),
      createPasskey: vi.fn(() => Promise.resolve({ passkey: 'pk' })),
    }
    const store = new Map<string, string>()
    const flow = createFlow({
      services,
      ui: {
        open: vi.fn(),
        close: vi.fn(),
        ...(options.shown ? { shown: options.shown } : {}),
      },
      lock: tabLock(
        {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => void store.set(k, v),
          removeItem: (k: string) => void store.delete(k),
        },
        'tab-a',
        Date.now,
        () => null
      ),
      after: () => () => {},
      now: () => clock,
      activation: () => active,
    })
    flow.open(intent, options.signedIn ? { signedIn: true } : {})
    const ready = async () => {
      answer.resolve({ create: 'challenge', mode: 'grant', gift, perTip })
      await tick()
    }
    return {
      flow,
      services,
      answer,
      ready,
      wait: (ms: number) => void (clock += ms),
    }
  }

  it('is taken at once, shown as taken, and asks for the passkey when the answer comes', async () => {
    const p = preparing()
    expect(p.flow.get()).toEqual({ name: 'preparing' })
    p.flow.create()
    expect(p.flow.get()).toEqual({ name: 'preparing', held: true })
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    p.wait(1_800)
    await p.ready()
    expect(p.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(p.services.createPasskey).toHaveBeenCalledWith(
      'challenge',
      expect.any(Function)
    )
  })

  it('pressed again while it waits: still one prompt', async () => {
    const p = preparing()
    p.flow.create()
    p.flow.create()
    p.flow.create()
    await p.ready()
    p.flow.create()
    expect(p.services.createPasskey).toHaveBeenCalledTimes(1)
  })

  it('an answer later than the press can ask for: one more tap, said, and no prompt', async () => {
    const p = preparing()
    p.flow.create()
    p.wait(HELD_PRESS_MS + 1)
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: 'tap-again' })
    p.flow.create()
    expect(p.services.createPasskey).toHaveBeenCalledTimes(1)
  })

  it('a press the browser no longer counts: one more tap, and no prompt', async () => {
    const p = preparing(false)
    p.flow.create()
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: 'tap-again' })
  })

  it('closed while it waits: the press is let go, and nothing is asked', async () => {
    const p = preparing()
    p.flow.create()
    p.flow.dismiss()
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
  })

  it('the sheet closing before its body unmounts: the press is let go', async () => {
    // The reader's close takes the sheet off the stack at once; its body
    // stays mounted for the exit, so dismiss() comes later.
    let shown = true
    const p = preparing(true, { shown: () => shown })
    p.flow.create()
    shown = false
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
  })

  it('another opening on the stack before its body opens the flow: the press is let go', async () => {
    // The press in sheet 1; the reader closes it, and sheet 2 is on the
    // stack before its body's open() runs; then the answer comes.
    let shown: number | null = 1
    const p = preparing(true, { shown: () => shown })
    p.flow.create()
    shown = null
    shown = 2
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
  })

  it('the same opening still shown when the answer comes: the press acts', async () => {
    const p = preparing(true, { shown: () => 7 })
    p.flow.create()
    await p.ready()
    expect(p.services.createPasskey).toHaveBeenCalledTimes(1)
  })

  it('closed and opened again: the new sheet inherits no press', async () => {
    const p = preparing()
    p.flow.create()
    // The old sheet's dismiss never lands: the new one shows first.
    const other = tipIntent({
      ...intent,
      amount: { cents: 300, display: '$3.00', short: '$3' },
    }) as TipIntent
    p.flow.open(other)
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('opened again for the same tip: still no press of the old opening', async () => {
    const p = preparing()
    p.flow.create()
    p.flow.open(intent)
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
  })

  it('says who asks: only a reader with no account needs a passkey’s challenge', () => {
    const prepareOf = (p: ReturnType<typeof preparing>) =>
      vi.mocked(p.services.prepare).mock.calls as unknown[][]
    expect(prepareOf(preparing(true, { signedIn: true }))).toEqual([
      [expect.any(Function), true],
    ])
    expect(prepareOf(preparing())).toEqual([[expect.any(Function), false]])
  })

  it('a signed-in start holds no press: it sends with no prompt, so it waits for its label', async () => {
    const p = preparing(true, { signedIn: true })
    p.flow.create()
    expect(p.flow.get()).toEqual({ name: 'preparing' })
    await p.ready()
    expect(p.services.grantGift).not.toHaveBeenCalled()
    expect(p.flow.get().name).toBe('start')
  })

  it('a start with a note to read: the held press is let go, and the note shows', async () => {
    const p = preparing()
    await p.ready()
    // The challenge aged: this press asks again, and its permission goes
    // on the new one; a press while that is asked for is not acted on
    // past the note.
    p.wait(PREPARED_MAX_MS + 1)
    p.flow.create()
    p.flow.create()
    await tick()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: 'tap-again' })
  })

  it('pressed twice: the wait counts from the first press', async () => {
    const p = preparing()
    p.flow.create()
    p.wait(HELD_PRESS_MS - 1_000)
    p.flow.create()
    p.wait(2_000)
    await p.ready()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: 'tap-again' })
  })

  it('a press after the close is not taken', async () => {
    const p = preparing()
    p.flow.dismiss()
    p.flow.create()
    expect(p.flow.get()).toEqual({ name: 'preparing' })
  })

  it('closed while it waits: the press is gone, and the answer asks nothing more', async () => {
    const p = preparing()
    p.flow.create()
    p.flow.dismiss()
    expect(p.flow.get()).toEqual({ name: 'preparing' })
    await p.ready()
    // A press kept past the close would act on the answer: ask again.
    expect(p.services.prepare).toHaveBeenCalledTimes(1)
    expect(p.services.createPasskey).not.toHaveBeenCalled()
  })

  it('no answer, then Try again: the first press is not acted on', async () => {
    const p = preparing()
    p.flow.create()
    p.answer.reject(new NewcomerError('network'))
    await tick()
    expect(p.flow.get()).toEqual({ name: 'start', note: 'offline' })
    // Try again asks again; its own press is not held, and the first
    // press (still within its wait) is gone.
    const again = later<Prepared>()
    p.services.prepare.mockReturnValueOnce(again.promise)
    p.flow.create()
    again.resolve({ create: 'challenge', mode: 'grant', gift, perTip })
    await tick()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: null })
  })

  it('no answer: the start says why, and the press asks nothing', async () => {
    const p = preparing()
    p.flow.create()
    p.answer.reject(new NewcomerError('network'))
    await tick()
    expect(p.services.createPasskey).not.toHaveBeenCalled()
    expect(p.flow.get()).toEqual({ name: 'start', note: 'offline' })
  })
})
