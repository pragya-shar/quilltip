// A press on a chosen line that is ready goes straight to the system's
// passkey sheet: none of ours first, nothing awaited. Whatever the reader
// must read or choose first is the first-tip sheet's, and a passkey that
// stops opens that sheet on what stopped it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tipIntent } from '@/lib/auth/intent'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import {
  createFlow,
  PREPARED_MAX_MS,
  type TipIntent,
} from '@/components/newcomer/flow'
import {
  NewcomerError,
  type CreatedPasskey,
  type NewcomerServices,
  type Prepared,
} from '@/components/newcomer/services'

const tipOf = (cents: number, articleId = 'a1') =>
  tipIntent({
    path: '/tomas/ledger',
    articleId,
    passage: { text: 'A line.', startOffset: 10, endOffset: 17 },
    amount: { cents, display: `$${cents / 100}.00`, short: `$${cents / 100}` },
    writer: 'Tomás Reyes',
  }) as TipIntent
const ONE = tipOf(100)
const five = { cents: 500, display: '$5.00', short: '$5' }
const tick = () => new Promise((done) => setTimeout(done, 0))

function setup(
  answer: Partial<Prepared> = {},
  over: Partial<NewcomerServices> = {}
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
    expect(s.services.createPasskey).toHaveBeenCalledWith('challenge')
    expect(s.ui.open).not.toHaveBeenCalled()
    expect(done).not.toHaveBeenCalled()
  })

  it('with its passkey made, the bar has the tip and no sheet ever opened', async () => {
    const s = await armed()
    const done = vi.fn()
    s.flow.pressNow(ONE, { done, articleTitle: 'The Ledger' })
    s.passkey().made({ passkey: 'made' })
    await tick()
    expect(done).toHaveBeenCalledTimes(1)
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
    expect(s.flow.pressNow(ONE)).toBe(false)
    expect(s.services.createPasskey).toHaveBeenCalledTimes(1)
  })
})

describe('a passkey that stops', () => {
  it.each([
    ['cancelled', { name: 'start', note: 'cancelled' }],
    ['failed', { name: 'start', note: 'failed' }],
    ['exists', { name: 'start', note: 'exists' }],
    ['network', { name: 'start', note: 'offline' }],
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

describe('what it costs the server', () => {
  it('one challenge for a chosen line, and none again on its own', async () => {
    const s = await armed()
    s.flow.arm()
    s.runTimer(PREPARED_MAX_MS)
    await tick()
    expect(s.services.prepare).toHaveBeenCalledTimes(1)
    expect(s.services.dispose).toHaveBeenCalledTimes(1)
    expect(s.flow.pressNow(ONE)).toBe(false)
  })

  it('let go with the line: the challenge and the one place go back', async () => {
    const s = await armed()
    s.flow.disarm()
    expect(s.services.dispose).toHaveBeenCalledWith('challenge')
    expect(s.lock.drop).toHaveBeenCalled()
    expect(s.flow.pressNow(ONE)).toBe(false)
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
