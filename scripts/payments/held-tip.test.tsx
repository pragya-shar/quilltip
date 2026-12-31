// @vitest-environment happy-dom
/**
 * A tip button through a new session of its own reader
 * (lib/payments/runtime.ts over lib/payments/sameReader.ts): it looks as it
 * did, and a press on it waits for the new session's engine as any early
 * press does. It is sent once there, or the control says nothing was sent.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { shellRuntime } from '@/lib/payments/runtime'
import { holdFigures } from '@/lib/payments/sameReader'
import { TAP_WAIT_MS, paymentsStore } from '@/lib/payments/store'
import { paymentsActions } from '@/lib/payments/storeActions'
import { tipAmount } from '@/lib/payments/money'
import type { TipController, TipPhase } from '@/lib/payments/types'
import { pressNow } from './pressNow'

const A1 = 'reader-a|session-1'
const A2 = 'reader-a|session-2'
const B1 = 'reader-b|session-9'
const TARGET = { kind: 'article', articleId: 'article-1' } as never
const META = { title: 'An article' } as never

let root: Root
let now: TipController
let draws: number
let session: string | null
let ends: (() => void)[]
const engines = vi.fn()

function Control() {
  now = shellRuntime.useTip(TARGET, META, 'dock')
  draws += 1
  return null
}

/** The engine's controller of the first session. */
const own = (over: Partial<TipController> = {}): TipController => ({
  target: TARGET,
  state: { phase: 'idle' },
  amount: tipAmount(200),
  blocked: null,
  amounts: [tipAmount(100), tipAmount(200)],
  setAmount: () => {},
  tip: engines,
  reset: () => {},
  ready: true,
  warming: false,
  queued: false,
  missed: false,
  unavailable: null,
  signedOut: null,
  ...over,
})

function draw(controller: TipController) {
  act(() => {
    paymentsStore.setAuth('signed-in')
    paymentsStore.setSession(A1)
    paymentsStore.set({
      owner: A1,
      shells: 1,
      engine: 'ready',
      balance: { status: 'ready' } as never,
      tips: { dock: controller },
    })
    root.render(<Control />)
  })
}
/** The passkey's sign-in gives the page a new session of the same reader. */
const newSession = () =>
  act(() => {
    session = A2
    paymentsStore.setSession(A2)
  })
const press = () => act(() => now.tip())
/** The press keeps the reader's figures until it ends. */
const hold = () => act(() => void ends.push(holdFigures('reader-a')))
const queued = () => paymentsStore.get().queuedTaps

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  engines.mockReset()
  draws = 0
  ends = []
  session = A1
  vi.spyOn(paymentsStore, 'readSession').mockImplementation(() =>
    paymentsStore.setSession(session)
  )
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  ends.forEach((end) => end())
  vi.runAllTimers()
  paymentsStore.setAuth('signed-out')
  paymentsStore.setSession(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('a tip button held through a new session', () => {
  it("is the engine's own while its session stands", async () => {
    const controller = own()
    draw(controller)
    hold()
    expect(now).toBe(controller)
    await press()
    expect(engines).toHaveBeenCalledTimes(1)
    expect(queued()).toEqual({})
  })

  it('looks as it did, and keeps one press for the new session with the amount on it', async () => {
    draw(own())
    hold()
    newSession()
    expect(now).toMatchObject({
      state: { phase: 'idle' },
      amount: tipAmount(200),
      ready: true,
      queued: false,
    })
    const held = now
    const drawn = draws
    act(() => paymentsStore.set({}))
    // The same one between two reads: nothing is drawn again for it.
    expect(now).toBe(held)
    expect(draws).toBe(drawn)

    await press()
    await press()
    expect(engines).not.toHaveBeenCalled()
    expect(Object.keys(queued())).toEqual(['dock'])
    expect(queued().dock).toMatchObject({ cents: 200, pair: A2 })
    expect(now.queued).toBe(true)
    // The new session's engine takes it once.
    act(() => paymentsActions.claim(A2))
    expect(paymentsActions.takeTap('dock', A2)).toMatchObject({ cents: 200 })
    expect(paymentsActions.takeTap('dock', A2)).toBeUndefined()
  })

  it('keeps when the press began, on both clocks', async () => {
    draw(own())
    hold()
    newSession()
    const began = { at: Date.now() - 900, steady: performance.now() - 800 }
    await act(() => now.tip(pressNow(began)))
    expect(queued().dock).toMatchObject(began)
  })

  it('says nothing was sent when no engine came in time', async () => {
    draw(own())
    hold()
    newSession()
    await press()
    act(() => void vi.advanceTimersByTime(TAP_WAIT_MS))
    expect(queued()).toEqual({})
    expect(now).toMatchObject({ queued: false, missed: true })
    expect(engines).not.toHaveBeenCalled()
  })

  it.each([
    ['sent', { phase: 'sent', requestId: 'r', amount: tipAmount(200) }],
    ['sending', { phase: 'sending', requestId: 'r', amount: tipAmount(200) }],
    ['checked', { phase: 'checking', requestId: 'r', amount: tipAmount(200) }],
  ] as [string, TipPhase][])(
    'takes no press while a tip is %s, as before',
    async (_, state) => {
      draw(own({ state }))
      hold()
      newSession()
      expect(now.state).toEqual(state)
      await press()
      expect(queued()).toEqual({})
    }
  )

  it('takes none with no amount on it', async () => {
    draw(own({ amount: null, blocked: 'balance' }))
    hold()
    newSession()
    expect(now.blocked).toBe('balance')
    await press()
    expect(queued()).toEqual({})
  })

  it('takes none once the token names another reader, also before the page has heard of it', async () => {
    draw(own())
    hold()
    newSession()
    const theirs = now
    // Another tab signs in as someone else: no event has come here yet.
    session = B1
    await press()
    await act(() => theirs.tip())
    expect(queued()).toEqual({})
    act(() => paymentsActions.claim(B1))
    expect(paymentsActions.takeTap('dock', B1)).toBeUndefined()
  })

  it.each([
    ['refused', { phase: 'failed' }],
    ['offline', { phase: 'offline' }],
  ] as unknown as [string, TipPhase][])(
    'after a tip that was %s, says of the next press that nothing was sent',
    async (_, state) => {
      draw(own({ state }))
      hold()
      newSession()
      expect(now.state).toEqual(state)
      await press()
      expect(now).toMatchObject({ queued: true, state: { phase: 'idle' } })
      act(() => void vi.advanceTimersByTime(TAP_WAIT_MS))
      expect(now).toMatchObject({
        queued: false,
        missed: true,
        state: { phase: 'idle' },
      })
    }
  )

  it("is the shell's own for a reader whose figures are not held", async () => {
    draw(own())
    newSession()
    expect(now).toMatchObject({ warming: true, ready: false })
    await press()
    expect(queued().dock).toMatchObject({ cents: 100, pair: A2 })
  })
})
