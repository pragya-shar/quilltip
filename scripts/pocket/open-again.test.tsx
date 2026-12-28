// @vitest-environment happy-dom
// The press that asks for an account that did not open again, the time its
// ask may take, and when a reader is told that a first tip can still be sent.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const retry = vi.hoisted(() => vi.fn())
vi.mock('convex/react', () => ({ useMutation: () => retry }))

import { ASK_OPENING_LIMIT_MS, useAskOpening } from '@/lib/pocket/askOpening'
import {
  useOpenAgain,
  type OpenAgain,
  type Opening,
} from '@/lib/pocket/openAgain'
import {
  ON_WAY_ATTR,
  ON_WAY_EVENT,
  useFirstTipStill,
} from '@/lib/pocket/useFirstTipStill'
import { firstTipState, IDLE } from '@/shell/firstTipState'
import { GIFT_ON_WAY_ATTR, GIFT_ON_WAY_EVENT } from '@/shell/firstTip'

let root: Root
let host: HTMLElement
beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  retry.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

/** An ask whose answers the test gives, in any order. */
function heldAsk() {
  const calls: { yes(tried: boolean): void; no(): void }[] = []
  const ask: OpenAgain = () =>
    new Promise((resolve, reject) =>
      calls.push({ yes: resolve, no: () => reject(new Error('No answer')) })
    )
  return { ask, calls }
}

describe('the press', () => {
  let now: ReturnType<typeof useOpenAgain>
  function Probe({
    opening,
    ask,
  }: {
    opening: Opening
    ask: OpenAgain | null
  }) {
    now = useOpenAgain(opening, ask)
    return null
  }
  const draw = (opening: Opening, ask: OpenAgain | null) =>
    act(() => root.render(createElement(Probe, { opening, ask })))
  const answer = (give: () => void) => act(async () => give())

  it('is there only where Quilltip stopped trying, and only with a way to ask', () => {
    const { ask } = heldAsk()
    for (const opening of [undefined, 'soon', 'trying', 'waits'] as const) {
      draw(opening, ask)
      expect(now.press, String(opening)).toBeNull()
    }
    draw('ended', null)
    expect(now.press).toBeNull()
    draw('ended', ask)
    expect(now.press).not.toBeNull()
  })

  it('asks once while there is no answer', () => {
    const { ask, calls } = heldAsk()
    draw('ended', ask)
    const first = now.press!
    act(() => {
      first()
      first()
    })
    expect(now.phase).toBe('asking')
    act(() => now.press!())
    expect(calls).toHaveLength(1)
  })

  it('an attempt that starts and fails at once can be asked for again', async () => {
    const { ask, calls } = heldAsk()
    draw('ended', ask)
    act(() => now.press!())
    await answer(() => calls[0]!.yes(true))
    // The server's word never moved: the press is there again.
    act(() => now.press!())
    expect(calls).toHaveLength(2)
  })

  it('an attempt that starts is known until it ends, whichever comes first, its answer or the new word', async () => {
    for (const wordFirst of [true, false]) {
      const { ask, calls } = heldAsk()
      draw(undefined, ask)
      draw('ended', ask)
      act(() => now.press!())
      if (wordFirst) draw('soon', ask)
      await answer(() => calls[0]!.yes(true))
      if (!wordFirst) draw('soon', ask)
      expect(now).toEqual({ phase: 'started', press: null })
      draw('trying', ask)
      expect(now).toEqual({ phase: 'started', press: null })
      draw('ended', ask)
      expect(now.phase).toBe('idle')
      expect(now.press).not.toBeNull()
    }
  })

  it('with no press of this page the server’s word stands alone', () => {
    const { ask } = heldAsk()
    for (const opening of ['ended', 'soon', 'trying'] as const) {
      draw(opening, ask)
      expect(now.phase, opening).toBe('idle')
    }
  })

  it('no attempt: no press until the word changes', async () => {
    const { ask, calls } = heldAsk()
    draw('ended', ask)
    act(() => now.press!())
    await answer(() => calls[0]!.yes(false))
    expect(now).toEqual({ phase: 'refused', press: null })
    draw('soon', ask)
    draw('ended', ask)
    expect(now.phase).toBe('idle')
    expect(now.press).not.toBeNull()
  })

  it('a saved first tip the account waits for ends the round: nothing of an earlier press comes back', async () => {
    for (const tried of [true, false]) {
      const { ask, calls } = heldAsk()
      draw(undefined, ask)
      draw('ended', ask)
      act(() => now.press!())
      await answer(() => calls[0]!.yes(tried))
      draw('soon', ask)
      draw('waits', ask)
      expect(now).toEqual({ phase: 'idle', press: null })
      draw('ended', ask)
      expect(now.phase).toBe('idle')
      expect(now.press).not.toBeNull()
    }
  })

  it('no answer: said, and it can be pressed again', async () => {
    const { ask, calls } = heldAsk()
    draw('ended', ask)
    act(() => now.press!())
    await answer(() => calls[0]!.no())
    expect(now.phase).toBe('no-answer')
    act(() => now.press!())
    expect(now.phase).toBe('asking')
    expect(calls).toHaveLength(2)
  })

  it('an answer that comes after the word changed says nothing of the next one', async () => {
    const { ask, calls } = heldAsk()
    draw('ended', ask)
    act(() => now.press!())
    draw('soon', ask)
    draw('ended', ask)
    // A press of the new state, and then the first one's answer.
    act(() => now.press!())
    expect(calls).toHaveLength(2)
    await answer(() => calls[0]!.yes(false))
    expect(now.phase).toBe('asking')
    await answer(() => calls[1]!.yes(false))
    expect(now.phase).toBe('refused')
  })
})

describe('the ask', () => {
  let ask: OpenAgain
  function Probe() {
    ask = useAskOpening()
    return null
  }

  it('gives the server’s answer, and passes a refusal on', async () => {
    act(() => root.render(createElement(Probe)))
    retry.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    await expect(ask()).resolves.toBe(true)
    await expect(ask()).resolves.toBe(false)
    retry.mockRejectedValueOnce(new Error('signed out'))
    await expect(ask()).rejects.toThrow('signed out')
    expect(retry.mock.calls).toEqual([[{}], [{}], [{}]])
  })

  it('without a connection it ends as no answer', async () => {
    vi.useFakeTimers()
    act(() => root.render(createElement(Probe)))
    retry.mockReturnValue(new Promise(() => {}))
    const ended = vi.fn()
    ask().catch(ended)
    await vi.advanceTimersByTimeAsync(ASK_OPENING_LIMIT_MS - 1)
    expect(ended).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(ended).toHaveBeenCalledOnce()
  })
})

describe('a first tip that can still be sent', () => {
  let still: boolean
  function Probe({ first }: { first?: string }) {
    still = useFirstTipStill({
      practice: {
        started: false,
        keyHere: false,
        grantsOn: true,
        grantWaiting: false,
        ...(first ? { first } : {}),
      },
    })
    return null
  }
  const draw = (first?: string) =>
    act(() => root.render(createElement(Probe, { first })))
  const enabled = firstTipState.enabled()
  beforeEach(() => firstTipState.setEnabled(true))
  afterEach(() => {
    firstTipState.setEnabled(enabled)
    firstTipState.write(IDLE)
    document.documentElement.removeAttribute(ON_WAY_ATTR)
  })

  it('only where the server says so, and only with the first tip switched on', () => {
    draw()
    expect(still).toBe(false)
    draw('pass-1')
    expect(still).toBe(true)
    firstTipState.setEnabled(false)
    draw('pass-1')
    expect(still).toBe(false)
  })

  it('not while one is being sent or is saved', () => {
    draw('pass-1')
    for (const phase of ['opening', 'ready', 'handed', 'saved'] as const) {
      act(() => firstTipState.write({ phase } as never))
      expect(still, phase).toBe(false)
      act(() => firstTipState.write(IDLE))
      expect(still, phase).toBe(true)
    }
  })

  it('not while its practice money may still arrive', () => {
    expect([ON_WAY_ATTR, ON_WAY_EVENT]).toEqual([
      GIFT_ON_WAY_ATTR,
      GIFT_ON_WAY_EVENT,
    ])
    draw('pass-1')
    act(() => {
      document.documentElement.setAttribute(ON_WAY_ATTR, '')
      window.dispatchEvent(new Event(ON_WAY_EVENT))
    })
    expect(still).toBe(false)
    act(() => {
      document.documentElement.removeAttribute(ON_WAY_ATTR)
      window.dispatchEvent(new Event(ON_WAY_EVENT))
    })
    expect(still).toBe(true)
  })
})
