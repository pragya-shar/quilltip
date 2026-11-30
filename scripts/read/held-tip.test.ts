// @vitest-environment happy-dom
// A tip on its way when the money layer's code throws stays "checking":
// through the reload, until the layer reports a phase for it again.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it } from 'vitest'
import { useHeldTip } from '@/components/read/useHeldTip'
import type { LiveTipValue } from '@/components/read/LiveTip'
import { tipOutcome } from '@/components/read/tipOutcome'

const amount = { cents: 100, display: '$1.00' } as never
const report = (state: {
  phase: string
  code?: string
  [k: string]: unknown
}) =>
  ({
    tip: { state },
    balance: null,
    short: (m: unknown) => m,
    // As LiveTip works it out.
    outcome: state.phase === 'failed' ? tipOutcome(state.code!) : null,
    keyHold: 'unknown',
    keyCause: null,
  }) as never as LiveTipValue

let api: ReturnType<typeof useHeldTip>
function Probe() {
  api = useHeldTip(() => {})
  return null
}

beforeEach(() => {
  ;(
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true
})

function mount() {
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
  return root
}

for (const [name, state] of [
  ['sending', { phase: 'sending', requestId: 'r1', amount }],
  ['checking', { phase: 'failed', code: 'UNCONFIRMED', amount }],
] as const)
  it(`a throw while ${name} holds that tip, through an idle redraw, until a phase comes back`, () => {
    const root = mount()
    act(() => api.onLive(report(state)))
    act(() => api.threw())
    expect(api.phase).toEqual(state)
    // The code drawn again starts idle: still held.
    act(() => api.onLive(report({ phase: 'idle' })))
    expect(api.phase).toEqual(state)
    // The layer reports the tip again: the bar follows it.
    act(() => api.onLive(report({ phase: 'sent', requestId: 'r1', amount })))
    expect(api.phase).toBeNull()
    act(() => root.unmount())
  })

it('a throw with nothing on its way, or after a refusal, holds nothing', () => {
  const root = mount()
  act(() => api.onLive(report({ phase: 'idle' })))
  act(() => api.threw())
  expect(api.phase).toBeNull()
  act(() =>
    api.onLive(report({ phase: 'failed', code: 'TAB_DAILY_LIMIT', amount }))
  )
  act(() => api.threw())
  expect(api.phase).toBeNull()
  act(() => root.unmount())
})
