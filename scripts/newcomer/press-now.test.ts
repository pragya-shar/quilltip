// A press on a chosen line that is ready goes straight to the system's
// passkey sheet: none of ours first, nothing awaited. Whatever the reader
// must read or choose first is the first-tip sheet's, and a passkey that
// stops opens that sheet on what stopped it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import {
  createFlow,
  DISPOSE_AFTER_MS,
  PREPARED_MAX_MS,
  type TipIntent,
} from '@/components/newcomer/flow'
import { PASSKEY_HINT_MS } from '@/lib/passkey/promptWait'
import {
  NewcomerError,
  type CreatedPasskey,
  type NewcomerServices,
  type Prepared,
} from '@/components/newcomer/services'

const tipOf = (cents: number, articleId = 'a1', startOffset = 10) =>
  tipIntent({
    path: '/tomas/ledger',
    articleId,
    passage: { text: 'A line.', startOffset, endOffset: startOffset + 7 },
    amount: { cents, display: `$${cents / 100}.00`, short: `$${cents / 100}` },
    writer: 'Tomás Reyes',
  }) as TipIntent
const ONE = tipOf(100)
const five = { cents: 500, display: '$5.00', short: '$5' }
const tick = () => new Promise((done) => setTimeout(done, 0))

function setup(
  answer: Partial<Prepared> = {},
  over: Partial<NewcomerServices> = {},
  page: { canSaveStorage?: () => boolean } = {}
) {
  let passkey!: {
    made: (made: CreatedPasskey) => void
    stopped: (error: unknown) => void
  }
  const services = {
    support: () => 'yes',
    prepare: vi.fn(async () => ({
      create: 'challenge',
      mode: 'grant',
      gift: five,
      perTip: five,
      keys: 'yes',
      ...answer,
    })),
    notePress: async () => 0.12,
    createPasskey: vi.fn(
      () =>
        new Promise<CreatedPasskey>((made, stopped) => {
          passkey = { made, stopped }
        })
    ),
    openAccount: vi.fn(() => new Promise(() => {})),
    account: () => null,
    dispose: vi.fn(),
    ...over,
  } as unknown as NewcomerServices
  let sheet: string | null = null
  const ui = {
    open: vi.fn(() => void (sheet = 'sheet-1')),
    close: vi.fn(() => void (sheet = null)),
    shown: () => sheet,
  }
  const lock = {
    take: vi.fn(() => true),
    release: vi.fn(),
    prime: vi.fn(),
    drop: vi.fn(),
  }
  const timers: { ms: number; run: () => void }[] = []
  let clock = 0
  const flow = createFlow({
    services,
    ui,
    lock,
    now: () => clock,
    after: (ms, run) => {
      const timer = { ms, run }
      timers.push(timer)
      return () => void timers.splice(timers.indexOf(timer), 1)
    },
    ...page,
  })
  return {
    flow,
    services,
    ui,
    lock,
    passkey: () => passkey,
    open: () => void (sheet = 'sheet-1'),
    later: (ms: number) => void (clock += ms),
    runTimer: (ms: number) => timers.find((t) => t.ms === ms)!.run(),
  }
}
/** A browser that refuses to save until `allow` is called. */
const refusing = () => {
  let saves = false
  return { canSaveStorage: () => saves, allow: () => void (saves = true) }
}
async function armed(...args: Parameters<typeof setup>) {
  const s = setup(...args)
  s.flow.arm()
  await tick()
  return s
}

beforeEach(() => {
  firstTipWriter.set({ phase: 'idle' })
  firstTipWriter.pressing(false)
})

describe('a press that is ready', () => {
  it('is the system’s passkey sheet, inside the tap, with none of ours', async () => {
    const s = await armed()
    const done = vi.fn()
    expect(s.flow.pressNow(ONE, { done })).toBe(true)
    expect(s.services.createPasskey).toHaveBeenCalledWith(
      'challenge',
      expect.any(Function)
    )
    expect(s.ui.open).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('with its passkey made, the bar has the tip and no sheet ever opened', async () => {
    const s = await armed()
    const done = vi.fn()
    s.flow.pressNow(ONE, { done, articleTitle: 'The Ledger' })
    s.passkey().made({ passkey: 'made' })
    await tick()
    expect(done).toHaveBeenCalledExactlyOnceWith('made')
    expect(s.ui.open).not.toHaveBeenCalled()
    expect(firstTip.get()).toMatchObject({
      phase: 'opening',
      articleId: 'a1',
      amount: { cents: 100 },
      about: { title: 'The Ledger' },
    })
  })

  it('a second press while the passkey sheet is up asks for no second one', async () => {
    const s = await armed()
    s.flow.pressNow(ONE)
    expect(s.flow.pressNow(ONE)).toBe(true)
    // Another tip's press is not this one: the sheet answers it.
    expect(s.flow.pressNow(tipOf(500))).toBe(false)
    // An edit can leave both offsets and the price unchanged.
    const edited = {
      ...ONE,
      passage: { ...ONE.passage!, text: 'A wish.' },
    }
    expect(s.flow.pressNow(edited)).toBe(false)
    expect(s.flow.tellsOfAnother(edited)).toBe(true)
    expect(s.flow.shown(edited)).toEqual(ONE)
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.ui.open).not.toHaveBeenCalled()
    s.passkey().made({ passkey: 'made' })
    await tick()
    expect(firstTip.get()).toMatchObject({ amount: { cents: 100 } })
  })
})

describe('a press in a browser that cannot save the sign-in', () => {
  it('asks for no passkey, and the sheet that opens says why at once', async () => {
    const site = refusing()
    const s = await armed({}, {}, { canSaveStorage: site.canSaveStorage })
    const done = vi.fn()
    expect(s.flow.pressNow(ONE, { done })).toBe(false)
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    expect(s.lock.take).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
    // The bar opens the sheet for this press.
    s.open()
    s.flow.open(ONE)
    expect(s.flow.get()).toEqual({ name: 'start', note: 'storage' })
    // Allowed since: the same challenge, one passkey.
    site.allow()
    s.flow.create()
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.flow.get()).toEqual({ name: 'prompting' })
  })

  it('allowed by the next press on the bar: that press asks for the passkey', async () => {
    const site = refusing()
    const s = await armed({}, {}, { canSaveStorage: site.canSaveStorage })
    expect(s.flow.pressNow(ONE)).toBe(false)
    site.allow()
    expect(s.flow.pressNow(ONE)).toBe(true)
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
  })
})

describe('a passkey nobody answers', () => {
  const unanswered = async () => {
    let open = true
    const s = await armed(
      {},
      { passkeyPrompt: { open: () => open, cancel: vi.fn() } }
    )
    const done = vi.fn()
    s.flow.pressNow(ONE, { articleTitle: 'The Ledger', done })
    return { ...s, done, answered: () => void (open = false) }
  }

  it('opens the sheet for the same tip, with where to look and the way out', async () => {
    const s = await unanswered()
    expect(s.ui.open).not.toHaveBeenCalled()
    s.runTimer(PASSKEY_HINT_MS)
    expect(s.ui.open).toHaveBeenCalledExactlyOnceWith(ONE)
    s.flow.open(ONE)
    expect(s.flow.get()).toEqual({
      name: 'prompting',
      slow: 'device',
      again: true,
    })
    // Closed by the reader while the passkey still waits: a press has it back.
    s.ui.close()
    s.flow.dismiss()
    expect(s.flow.pressNow(ONE)).toBe(true)
    expect(s.ui.open).toHaveBeenCalledTimes(2)
    // "Cancel" there ends the passkey: back to the bar, which says so and
    // takes the next press.
    s.flow.cancelPrompt()
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    expect(s.ui.open).toHaveBeenCalledTimes(2)
    expect(s.ui.close).toHaveBeenCalledTimes(2)
    expect(s.done).toHaveBeenCalledExactlyOnceWith('cancelled')
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.flow.pressNow(ONE, { articleTitle: 'The Ledger' })).toBe(true)
    s.passkey().made({ passkey: 'made' })
    await tick()
    expect(firstTip.get()).toMatchObject({
      amount: { cents: 100 },
      about: { title: 'The Ledger' },
    })
  })

  it('answered, and only the server is slow: no sheet', async () => {
    const s = await unanswered()
    s.answered()
    s.runTimer(PASSKEY_HINT_MS)
    expect(s.ui.open).not.toHaveBeenCalled()
  })

  it('and pressed again meanwhile: the sheet says so, and the passkey is asked for once', async () => {
    const s = await unanswered()
    s.answered()
    // Within the first seconds it is the same press, and nothing opens.
    expect(s.flow.pressNow(ONE)).toBe(true)
    expect(s.ui.open).not.toHaveBeenCalled()
    s.runTimer(PASSKEY_HINT_MS)
    expect(s.flow.pressNow(ONE)).toBe(true)
    expect(s.ui.open).toHaveBeenCalledExactlyOnceWith(ONE)
    s.flow.open(ONE)
    expect(s.flow.get()).toEqual({ name: 'prompting', slow: 'server' })
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    s.passkey().made({ passkey: 'made' })
    await tick()
    expect(s.done).toHaveBeenCalledExactlyOnceWith('made')
    expect(firstTip.get()).toMatchObject({ phase: 'opening' })
  })
})

describe('a passkey that stops', () => {
  it.each([
    ['cancelled', 'cancelled'],
    ['failed', 'failed'],
    ['network', 'offline'],
  ] as const)(
    '%s: back to the bar, with no sheet, ready for the same press',
    async (why, end) => {
      const s = await armed()
      const done = vi.fn()
      s.flow.pressNow(ONE, { done })
      s.passkey().stopped(new NewcomerError(why))
      await tick()
      expect(done).toHaveBeenCalledExactlyOnceWith(end)
      expect(s.ui.open).not.toHaveBeenCalled()
      expect(s.flow.get()).toEqual({ name: 'start', note: null })
      expect(firstTip.get().phase).toBe('idle')
      const other = tipOf(100, 'a1', 200)
      expect(s.flow.pressNow(other)).toBe(true)
      s.passkey().made({ passkey: 'made' })
      await tick()
      expect(firstTip.get()).toMatchObject({
        phase: 'opening',
        passage: { startOffset: 200 },
      })
    }
  )

  it.each([
    ['exists', { name: 'start', note: 'exists' }],
    ['network-full', { name: 'network-full' }],
    ['unsupported', { name: 'unsupported', why: 'no' }],
  ] as const)(
    '%s: the sheet opens on it, for the same tip',
    async (why, view) => {
      const s = await armed()
      const done = vi.fn()
      s.flow.pressNow(ONE, {
        done,
        articleTitle: 'The Ledger',
        anchor: 's-1-2',
      })
      s.passkey().stopped(new NewcomerError(why))
      await tick()
      expect(done).toHaveBeenCalledTimes(1)
      expect(s.ui.open).toHaveBeenCalledTimes(1)
      expect(s.ui.open).toHaveBeenCalledWith(ONE)
      // The sheet's own open, as its body makes it.
      s.flow.open(ONE)
      expect(s.flow.get()).toEqual(view)
      expect(s.flow.intentTitle()).toBe('The Ledger')
      expect(s.flow.intentAnchor()).toBe('s-1-2')
      expect(firstTip.get().phase).toBe('idle')
    }
  )

  it('signed out meanwhile: no sheet opens for the next person', async () => {
    const s = await armed()
    s.flow.pressNow(ONE)
    s.flow.stop()
    expect(s.ui.open).not.toHaveBeenCalled()
  })
})

// The tip is the one its button names at the press: what was pressed before
// it never decides what is sent.
describe('a tip pressed after one whose passkey was closed', () => {
  const A = tipOf(500)
  const B = tipOf(100, 'a1', 200)
  /** What the sheet states for this press, then what is sent on its press. */
  const pressedIn = async (s: Awaited<ReturnType<typeof armed>>) => {
    const shown = s.flow.shown(B)
    s.flow.create()
    s.passkey().made({ passkey: 'made' })
    await tick()
    return { shown, sent: firstTip.get() }
  }
  const isB = {
    shown: B,
    sent: {
      phase: 'opening',
      amount: { cents: 100 },
      passage: { startOffset: 200 },
      about: { title: 'The Ledger, again' },
    },
  }
  const againIn = { articleTitle: 'The Ledger, again' }

  it('sends that one, when our sheet stood open over the passkey’s', async () => {
    const s = await armed()
    s.flow.pressNow(A, { articleTitle: 'The Ledger' })
    s.open()
    s.flow.open(A)
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    expect(s.ui.shown()).toBeNull()
    s.flow.dismiss()
    s.open()
    s.flow.open(B, againIn)
    expect(await pressedIn(s)).toMatchObject(isB)
  })

  it('sends that one, when the sheet that says so never opened', async () => {
    const s = await armed()
    s.ui.open.mockImplementation(() => {})
    s.flow.pressNow(A)
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    s.open()
    s.flow.open(B, againIn)
    expect(await pressedIn(s)).toMatchObject(isB)
  })

  it('sends that one, when its sheet opened while the passkey was asked for', async () => {
    const s = await armed()
    s.flow.pressNow(A)
    s.open()
    s.flow.open(B, againIn)
    // The tip under way is the one the sheet names meanwhile.
    expect(s.flow.shown(B)).toBe(A)
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    expect(await pressedIn(s)).toMatchObject(isB)
  })
})

describe('what the sheet answers instead', () => {
  it.each([
    ['not armed', async () => setup(), ONE],
    ['no practice money now', () => armed({ mode: 'none' }), ONE],
    ['a browser with no protected key', () => armed({ keys: 'no' }), ONE],
    [
      'a passkey whose answer was lost',
      () => armed({ lost: { passkey: { lost: 'x' } } }),
      ONE,
    ],
    [
      'an amount above a first tip',
      () => armed({ gift: { cents: 300, display: '$3.00' } }),
      tipOf(500),
    ],
  ] as const)('%s', async (_, make, intent) => {
    const s = await make()
    expect(s.flow.pressNow(intent)).toBe(false)
    expect(s.services.createPasskey).not.toHaveBeenCalled()
  })

  it('another tab making an account', async () => {
    const s = await armed()
    s.lock.take.mockReturnValue(false)
    expect(s.flow.pressNow(ONE)).toBe(false)
    expect(s.services.createPasskey).not.toHaveBeenCalled()
    // The sheet then opens on its start, with the offer it already has.
    s.flow.open(ONE)
    expect(s.flow.get()).toEqual({ name: 'start', note: null })
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
  })

  it('a challenge older than the server keeps', async () => {
    const s = await armed()
    s.later(PREPARED_MAX_MS + 1)
    expect(s.flow.pressNow(ONE)).toBe(false)
  })
})

describe('a press on the bar after something opened over it', () => {
  /** The wallet help, or a first-tip sheet: opened, then closed. */
  const over = (s: ReturnType<typeof setup>) => {
    const body = {}
    s.flow.open(ONE)
    s.flow.sheetShown(body)
    return () => s.flow.dismiss(body)
  }

  it('is as ready as before, at once and later, on the same challenge', async () => {
    const s = await armed()
    const close = over(s)
    await tick()
    expect(s.flow.pressNow(ONE)).toBe(false)
    close()
    s.runTimer(DISPOSE_AFTER_MS)
    const done = vi.fn()
    expect(s.flow.pressNow(ONE, { done })).toBe(true)
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    expect(done).toHaveBeenCalledExactlyOnceWith('cancelled')
    over(s)()
    expect(s.flow.pressNow(ONE)).toBe(true)
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    expect(s.ui.open).not.toHaveBeenCalled()
  })

  it('also when it closed with its passkey up, or stopped, or the first try was offline', async () => {
    const up = await armed()
    const close = over(up)
    up.flow.create()
    close()
    up.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    expect(up.flow.pressNow(ONE)).toBe(true)

    const prepare = vi
      .fn()
      .mockRejectedValueOnce(new NewcomerError('network'))
      .mockResolvedValue({
        create: 'challenge',
        mode: 'grant',
        gift: five,
        perTip: five,
        keys: 'yes',
      })
    const offline = await armed({}, { prepare })
    expect(offline.flow.pressNow(ONE)).toBe(false)
    over(offline)()
    await tick()
    expect(offline.flow.pressNow(ONE)).toBe(true)
  })

  it('is not made ready for a line let go meanwhile, nor with none', async () => {
    const s = await armed()
    const close = over(s)
    s.flow.disarm()
    close()
    await tick()
    expect(s.flow.pressNow(ONE)).toBe(false)

    const none = setup()
    over(none)()
    await tick()
    expect(none.flow.pressNow(ONE)).toBe(false)
  })

  it.each([
    ['made', 'made'],
    ['closed', 'cancelled'],
  ])(
    'while the passkey its sheet asked for is up: the same press, told once it is %s',
    async (how, end) => {
      const s = await armed()
      const close = over(s)
      s.flow.create()
      close()
      const done = vi.fn()
      expect(s.flow.pressNow(ONE, { done })).toBe(true)
      expect(s.flow.pressNow(ONE, { done: vi.fn() })).toBe(true)
      if (how === 'made') s.passkey().made({ passkey: 'made' })
      else s.passkey().stopped(new NewcomerError('cancelled'))
      await tick()
      expect(done).toHaveBeenCalledExactlyOnceWith(end)
      expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
      expect(s.ui.open).not.toHaveBeenCalled()
    }
  )
})

// A prompt uses its challenge, and the next one is asked for as it ends.
describe('a press soon after a closed passkey', () => {
  /** A closed passkey whose next challenge is still on its way. */
  const closed = async () => {
    let next: Promise<unknown> | null = null
    let arrive = () => {}
    let fail = (_error: unknown) => {}
    const s = await armed({}, { nextChallenge: () => next })
    s.flow.pressNow(ONE)
    next = new Promise<void>((here, not) => {
      arrive = () => ((next = null), here())
      fail = (error) => ((next = null), not(error))
    })
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    return { ...s, arrive: () => arrive(), fail: (e: unknown) => fail(e) }
  }

  it('is ready only once the next challenge is here', async () => {
    const s = await closed()
    expect(s.flow.pressNow(ONE)).toBe(false)
    let ready = false
    void s.flow.arm('the press').then(() => (ready = true))
    await tick()
    expect(ready).toBe(false)
    s.arrive()
    await tick()
    expect(ready).toBe(true)
    expect(s.flow.pressNow(ONE)).toBe(true)
    expect(s.services.createPasskey).toHaveBeenCalledTimes(2)
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
  })

  it('in the sheet, is held for it, then asks for the passkey', async () => {
    const s = await closed()
    s.open()
    s.flow.open(ONE)
    s.flow.create()
    expect(s.flow.get()).toEqual({ name: 'preparing', held: true })
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    s.arrive()
    await tick()
    expect(s.flow.get()).toEqual({ name: 'prompting' })
    expect(s.services.createPasskey).toHaveBeenCalledTimes(2)
  })

  it('whose next challenge does not come: the sheet says why, and the next press asks again', async () => {
    const s = await closed()
    s.open()
    s.flow.open(ONE)
    s.flow.create()
    s.fail(new NewcomerError('network'))
    await tick()
    expect(s.flow.get()).toEqual({ name: 'start', note: 'offline' })
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
    s.flow.create()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
  })
})

describe('what wants a press ready', () => {
  it('a line let go takes away no press that waits', async () => {
    const s = setup()
    const press = {}
    s.flow.arm()
    s.flow.arm(press)
    s.flow.disarm()
    await tick()
    expect(s.flow.pressNow(ONE)).toBe(true)
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    s.lock.drop.mockClear()
    s.flow.disarm(press)
    expect(s.lock.drop).toHaveBeenCalled()
    expect(s.flow.pressNow(ONE)).toBe(false)
  })

  it('a second one asked for while the challenge fails: each is told, and nothing is thrown', async () => {
    const thrown = vi.fn()
    process.on('unhandledRejection', thrown)
    try {
      const prepare = vi.fn(async () => {
        await tick()
        throw new NewcomerError('network')
      })
      const s = setup({}, { prepare })
      const told = [s.flow.arm(), s.flow.arm({})]
      await Promise.all(told)
      await tick()
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(thrown).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', thrown)
    }
  })

  it('a press after a long sleep, with the line still chosen: a new challenge, then the passkey', async () => {
    const s = await armed()
    // The timer that gives an old one back slept too.
    s.later(PREPARED_MAX_MS + 1)
    expect(s.flow.pressNow(ONE)).toBe(false)
    await s.flow.arm({})
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
    expect(s.flow.pressNow(ONE)).toBe(true)
  })

  it('nothing, once a closed sheet’s passkey ends: the one place goes back', async () => {
    const s = setup()
    const body = {}
    s.flow.open(ONE)
    s.flow.sheetShown(body)
    await tick()
    s.flow.create()
    s.flow.dismiss(body)
    s.lock.drop.mockClear()
    s.passkey().stopped(new NewcomerError('cancelled'))
    await tick()
    expect(s.lock.drop).toHaveBeenCalled()
  })
})

describe('what it costs the server', () => {
  it('one challenge for a chosen line, and none again on its own', async () => {
    const s = await armed()
    s.flow.arm()
    s.runTimer(PREPARED_MAX_MS)
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    expect(s.services.dispose).toHaveBeenCalledTimes(1)
    // Another tab can be the one to make an account.
    expect(s.lock.drop).toHaveBeenCalled()
    expect(s.flow.pressNow(ONE)).toBe(false)
  })

  it('let go with the line: the one place goes back, and the challenge stays for the next line', async () => {
    const s = await armed()
    s.flow.disarm()
    expect(s.lock.drop).toHaveBeenCalled()
    expect(s.flow.pressNow(ONE)).toBe(false)
    s.flow.arm()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    expect(s.services.dispose).not.toHaveBeenCalled()
    expect(s.flow.pressNow(ONE)).toBe(true)
  })

  it('one for twenty-five lines, the article’s own sheet between them included', async () => {
    const s = setup()
    for (let line = 0; line < 25; line++) {
      s.flow.arm()
      await tick()
      s.flow.disarm()
      s.flow.open(ONE)
      await tick()
      expect(s.flow.get()).toEqual({ name: 'start', note: null })
      s.flow.dismiss()
      s.runTimer(DISPOSE_AFTER_MS)
    }
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
  })

  it('a new one once the kept one was used, or grew too old', async () => {
    const used = await armed()
    used.flow.pressNow(ONE)
    used.passkey().made({ passkey: 'made' })
    await tick()
    expect(used.flow.prepared()).toBeNull()

    const old = await armed()
    old.flow.disarm()
    old.later(PREPARED_MAX_MS + 1)
    old.flow.arm()
    await tick()
    expect(old.services.prepare).toHaveBeenCalledTimes(2)
    expect(old.flow.pressNow(ONE)).toBe(true)

    // Its time ran out with no line chosen: given back, not asked for again.
    const idle = await armed()
    idle.flow.disarm()
    idle.runTimer(PREPARED_MAX_MS)
    await tick()
    expect(idle.flow.prepared()).toBeNull()
    expect(idle.services.prepare).toHaveBeenCalledTimes(1)
  })

  it('never kept past a sign-out, nor for a start that is signed in', async () => {
    const out = await armed()
    out.flow.disarm()
    out.flow.stop()
    expect(out.flow.prepared()).toBeNull()

    const signedIn = await armed()
    signedIn.flow.disarm()
    signedIn.flow.open(ONE, { signedIn: true })
    await tick()
    expect(signedIn.services.prepare).toHaveBeenCalledTimes(2)
  })

  it('an answer with nothing to press on is asked for again with the next line', async () => {
    const s = await armed({ mode: 'none' })
    s.flow.disarm()
    s.flow.arm()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(2)
  })

  it('let go before its answer came, then chosen again: the answer is used', async () => {
    const s = setup()
    s.flow.arm()
    s.flow.disarm()
    s.flow.arm()
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    expect(s.flow.pressNow(ONE)).toBe(true)
  })

  it('refused by a limit: silent, and the sheet says it at the press', async () => {
    const s = await armed(
      {},
      { prepare: vi.fn().mockRejectedValue(new NewcomerError('busy')) }
    )
    expect(s.flow.get()).toEqual({ name: 'preparing' })
    expect(s.lock.drop).toHaveBeenCalled()
    expect(s.flow.pressNow(ONE)).toBe(false)
  })

  it('no place is held while a press here could not use it', async () => {
    const s = await armed({ mode: 'none' })
    expect(s.lock.drop).toHaveBeenCalled()
  })

  it('never while a sheet is open, or with no passkey support', async () => {
    const s = setup()
    s.open()
    s.flow.arm()
    expect(s.services.prepare).not.toHaveBeenCalled()
    const none = setup({}, { support: () => 'in-app' })
    none.flow.arm()
    expect(none.services.prepare).not.toHaveBeenCalled()
  })
})
