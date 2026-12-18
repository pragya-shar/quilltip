// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/**
 * The kit's half of a press that waits for its challenge: the bar going
 * with its page ends the wait, and while it waits only a held Enter or
 * Space repeats the press. The bar's parts are stand-ins that record what
 * the kit asks of them.
 */

vi.stubEnv('NEXT_PUBLIC_FIRST_TIP', 'passkey')

const asks = vi.hoisted(() => ({
  stopWait: [] as unknown[],
  heldKey: 0,
  setAsking: null as ((asking: unknown) => void) | null,
}))
vi.mock('@/shell/firstTipBar', () => ({
  openFirstTip: () => true,
  warmFirstTip: () => {},
  preloadFirstTip: () => {},
}))
vi.mock('@/components/read/firstTipParts', () => ({
  waitWords: 'Getting ready. Press again to stop.',
  barParts: () => ({}),
  keepReady: () => () => {},
  warmWhenIdle: () => () => {},
  pressReady: (
    _ready: unknown,
    _asked: unknown,
    _passage: unknown,
    _hold: unknown,
    setAsking: (asking: unknown) => void
  ) => {
    asks.setAsking = setAsking
    setAsking('waiting')
    return true
  },
  stopWait: (bar?: unknown) => {
    asks.stopWait.push(bar)
  },
  heldKey: () => {
    asks.heldKey += 1
  },
}))

type Bar = import('@/components/read/firstTipKit').FirstTipBar

let root: Root | null
let bar: Bar
async function mountWaiting() {
  const kit = await import('@/components/read/firstTipKit')
  function Host() {
    bar = kit.firstTipKit!.useBar(true)
    return null
  }
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  act(() => root!.render(createElement(Host)))
  // The signed-out bar loads the parts before any press.
  await act(async () => {
    for (let i = 0; i < 4; i++) await vi.dynamicImportSettled()
  })
  act(() => {
    bar.now({} as never, null, null)
  })
  expect(bar.waiting).toBe('Getting ready. Press again to stop.')
}
const key = (k: string, repeat: boolean) =>
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: k, repeat }))
  })

beforeEach(() => {
  asks.stopWait = []
  asks.heldKey = 0
  asks.setAsking = null
})
afterEach(() => {
  if (root) act(() => root!.unmount())
  root = null
})

describe('a press that waits for its challenge, on the kit', () => {
  it('the bar going with its page ends the wait for its own press', async () => {
    await mountWaiting()
    expect(asks.stopWait).toEqual([])
    act(() => root!.unmount())
    root = null
    // Its own bar's press (`ready`), never any wait (no argument).
    expect(asks.stopWait).toHaveLength(1)
    expect(asks.stopWait[0]).toHaveProperty('current')
  })

  it('only a held Enter or Space repeats the press; a held arrow, or a first key down, does not', async () => {
    await mountWaiting()
    key('ArrowDown', true)
    key('PageDown', true)
    key('Enter', false)
    expect(asks.heldKey).toBe(0)
    key('Enter', true)
    key(' ', true)
    expect(asks.heldKey).toBe(2)
    // Escape ends the wait, for whichever press waits.
    key('Escape', false)
    expect(asks.stopWait).toEqual([undefined])
  })

  it('once the wait is over, a held key says nothing to the press', async () => {
    await mountWaiting()
    act(() => asks.setAsking!(false))
    key('Enter', true)
    key('Escape', false)
    expect({ heldKey: asks.heldKey, stopWait: asks.stopWait }).toEqual({
      heldKey: 0,
      stopWait: [],
    })
  })
})
