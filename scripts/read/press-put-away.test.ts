// @vitest-environment happy-dom
/**
 * A press on the bar that still waits for its step when the page is put away
 * and comes back ("Back"): for the lock across tabs, or for the challenge of
 * its passkey. The step does not start on the page that came back, the bar
 * says that nothing was sent, and the next press goes its way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pageLoad } from '@/lib/payments/pageLoad'
import { paymentsStore } from '@/lib/payments/store'
import { firstTip, firstTipWriter } from '@/shell/firstTip'
import type { ArmedFirstTip } from '@/shell/firstTipBar'
import { writeToken } from '../payments/sessionToken'

vi.hoisted(() => {
  process.env.NEXT_PUBLIC_CONVEX_URL = 'https://put-away.invalid'
  process.env.NEXT_PUBLIC_FIRST_TIP = 'passkey'
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ status: 'success', value: null }))
})
const code = vi.hoisted(() => ({
  arm: async (): Promise<unknown> => null,
  opened: 0,
  toasts: [] as string[],
}))
vi.mock('@/shell/firstTipBar', async (original) => ({
  ...((await original()) as object),
  armFirstTip: () => code.arm(),
  openFirstTip: () => ((code.opened += 1), true),
}))
vi.mock('@/system/toast', () => ({
  showToast: ({ title }: { title: string }) => void code.toasts.push(title),
}))
vi.mock('@/components/read/FirstTipHandoff', () => ({ default: () => null }))
vi.mock('@/components/read/FirstTipView', () => ({ default: () => null }))
const { pressHere, pressReady } =
  await import('@/components/read/firstTipParts')

const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
const away = () =>
  window.dispatchEvent(
    Object.assign(new Event('pagehide'), { persisted: true })
  )
const back = () =>
  window.dispatchEvent(
    Object.assign(new Event('pageshow'), { persisted: true })
  )
/** The page may be put away and not be back yet. */
const leaveAndReturn = {
  'put away, and back': [away, back],
  'only put away': [away],
}

beforeEach(() => {
  code.arm = async () => null
  code.opened = 0
  code.toasts = []
  localStorage.clear()
  firstTipWriter.set({ phase: 'idle' })
})
afterEach(() => {
  back()
  firstTipWriter.set({ phase: 'idle' })
  delete (navigator as { locks?: unknown }).locks
  vi.useRealTimers()
})

/** The browser answers for the lock later than the press. */
function slowLock() {
  let give = () => {}
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (
        _name: string,
        _options: unknown,
        run: (lock: object) => unknown
      ) => {
        await new Promise<void>((resolve) => {
          give = resolve
        })
        return run({})
      },
      query: async () => ({ held: [] }),
    },
  })
  return () => give()
}

describe('a press for practice money, before its key step', () => {
  const PAIR = 'reader-1|s1'
  let runs = 0
  const start = vi.fn(() => {
    firstTipWriter.set({
      phase: 'opening',
      id: `practice-here-put-away-${++runs}`,
      articleId: 'a1',
      passage: null,
      amount: { cents: 100, display: '$1.00', short: '$1' },
      detail: '',
    })
    return true
  })
  const missed = vi.fn()
  beforeEach(() => {
    start.mockClear()
    missed.mockClear()
    writeToken(PAIR)
    paymentsStore.readSession()
  })

  it('stays on its page: the step starts once the lock is there', async () => {
    const give = slowLock()
    pressHere(PAIR, start, missed, pageLoad.mark())
    await settle()
    expect(start).not.toHaveBeenCalled()
    give()
    await settle()
    expect(start).toHaveBeenCalledTimes(1)
    expect(missed).not.toHaveBeenCalled()
    // Its end lets the next press go.
    firstTipWriter.set({ phase: 'idle' })
    await settle()
  })

  it.each(Object.entries(leaveAndReturn))(
    '%s: the step does not start, and nothing sent is said once',
    async (_name, events) => {
      const give = slowLock()
      pressHere(PAIR, start, missed, pageLoad.mark())
      await settle()
      for (const event of events) event()
      give()
      await settle()
      expect(start).not.toHaveBeenCalled()
      expect(missed).toHaveBeenCalledTimes(1)
      expect(firstTip.get()).toEqual({ phase: 'idle' })
      back()
      // The next press is a new one.
      const again = slowLock()
      pressHere(PAIR, start, missed, pageLoad.mark())
      await settle()
      again()
      await settle()
      expect(start).toHaveBeenCalledTimes(1)
      expect(missed).toHaveBeenCalledTimes(1)
      firstTipWriter.set({ phase: 'idle' })
      await settle()
    }
  )
})

describe('a press for practice money that waited before it came here', () => {
  it.each<[string, () => string | undefined]>([
    [
      'made on the load before Back',
      () => {
        const load = pageLoad.mark()
        away()
        back()
        return load
      },
    ],
    ['with no load at all', () => undefined],
  ])('%s: the step does not start', async (_name, load) => {
    const PAIR = 'reader-1|s1'
    writeToken(PAIR)
    paymentsStore.readSession()
    const start = vi.fn(() => true)
    const missed = vi.fn()
    const give = slowLock()
    pressHere(PAIR, start, missed, load())
    await settle()
    give()
    await settle()
    expect(start).not.toHaveBeenCalled()
    expect(missed).toHaveBeenCalledTimes(1)
  })
})

describe('a press that waits for the challenge of its passkey', () => {
  const asked: Parameters<typeof pressReady>[1] = {
    kind: 'tip',
    article: {
      id: 'a1',
      href: '/tomas/ledger',
      title: 'The ledger',
      writer: { name: 'Tomás Reyes', payTo: 'GWRITERPAYEE' },
    } as never,
    passage: null,
    ceiling: { cents: 100, display: '$1.00', short: '$1' } as never,
    short: (amount) => ({ ...amount, display: amount.short! }),
    away: false,
    at: window.location.pathname,
    next: () => {},
    unasked: false,
  }

  function waiting() {
    let here = () => {}
    const pressed = vi.fn(
      (_tip: unknown, _on: { done(end: null): void }) => true
    )
    const disarm = vi.fn()
    code.arm = async () => ({
      ready: new Promise<void>((resolve) => {
        here = resolve
      }),
      press: pressed,
      disarm,
    })
    const said: unknown[] = []
    const release = vi.fn()
    const ready = { current: null as ArmedFirstTip | null }
    const press = () =>
      pressReady(
        ready as never,
        asked,
        null,
        () => release,
        (now) => void said.push(now)
      )
    return { press, pressed, disarm, said, release, here: () => here() }
  }

  it('stays on its page: the passkey is asked for once the challenge is here', async () => {
    const w = waiting()
    expect(w.press()).toBe(true)
    await settle()
    expect(w.said).toEqual(['waiting'])
    w.here()
    await settle()
    expect(w.pressed).toHaveBeenCalledTimes(1)
    expect(w.said.at(-1)).toBe(true)
    // The passkey was closed: the next press is a new one.
    w.pressed.mock.calls[0]![1].done(null)
  })

  it.each(Object.entries(leaveAndReturn))(
    '%s: no passkey and no sheet by itself, and the bar says that nothing was sent',
    async (_name, events) => {
      const w = waiting()
      w.press()
      await settle()
      for (const event of events) event()
      await settle()
      w.here()
      await settle()
      expect(w.pressed).not.toHaveBeenCalled()
      expect(code.opened).toBe(0)
      expect(w.release).toHaveBeenCalledTimes(1)
      expect(w.said.at(-1)).toMatchObject({
        words: expect.stringMatching(/nothing was sent|not sent/i),
      })
    }
  )
})
