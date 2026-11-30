// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

/**
 * The kit's own loading of the first tip's code (the press and the
 * preload), with the real import() calls: a failed or late load is answered
 * by sign-in, once, and the press is let go.
 */

vi.stubEnv('NEXT_PUBLIC_FIRST_TIP', 'passkey')

const loads = vi.hoisted(() => ({ bar: 0, parts: 0, opened: 0 }))
const PARTS = '@/components/read/firstTipParts'
const BAR = '@/shell/firstTipBar'
const barModule = () => {
  loads.bar += 1
  return {
    openFirstTip: () => {
      loads.opened += 1
      return true
    },
  }
}

type Kit = typeof import('@/components/read/firstTipKit')
type Bar =
  NonNullable<Kit['firstTipKit']> extends { useBar: () => infer B } ? B : never

let root: Root
let bar: Bar
async function mountKit(): Promise<Kit> {
  const kit = await import('@/components/read/firstTipKit')
  function Host() {
    bar = kit.firstTipKit!.useBar()
    return null
  }
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  act(() => root.render(createElement(Host)))
  return kit
}
const intent = { kind: 'tip' } as never
const settle = () =>
  act(async () => {
    for (let i = 0; i < 4; i++) {
      await vi.dynamicImportSettled()
      await vi.advanceTimersByTimeAsync(0)
    }
  })

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  loads.bar = 0
  loads.parts = 0
  loads.opened = 0
  vi.doMock(BAR, barModule)
})
afterEach(() => {
  act(() => root.unmount())
  vi.doUnmock(PARTS)
  vi.doUnmock(BAR)
  vi.useRealTimers()
})

describe("the kit's loading of the first tip's code", () => {
  it('a failed load: sign-in answers the press, once, and the press is let go', async () => {
    vi.doMock(PARTS, () => {
      throw new Error('[test] chunk')
    })
    await mountKit()
    const toSignIn = vi.fn()
    const release = vi.fn()
    expect(bar.open(intent, null, 'The Ledger', toSignIn, release)).toBe(true)
    await settle()
    // At once, not at the limit.
    const atOnce = toSignIn.mock.calls.length
    await act(async () => vi.advanceTimersByTime(20_000))
    expect({
      atOnce,
      signIn: toSignIn.mock.calls.length,
      release: release.mock.calls.length,
      opened: loads.opened,
    }).toEqual({ atOnce: 1, signIn: 1, release: 1, opened: 0 })
  })

  it('a load that does not come in time: sign-in answers at the limit, and a late arrival opens nothing', async () => {
    let arrive = () => {}
    const late = new Promise<void>((resolve) => (arrive = resolve))
    vi.doMock(PARTS, async () => {
      await late
      loads.parts += 1
      return { pressedOn: () => {}, barParts: () => ({}) }
    })
    const kit = await mountKit()
    const toSignIn = vi.fn()
    const release = vi.fn()
    bar.open(intent, null, 'The Ledger', toSignIn, release)
    await settle()
    await act(async () =>
      vi.advanceTimersByTime(kit.FIRST_TIP_LOAD_LIMIT_MS - 1)
    )
    const before = toSignIn.mock.calls.length
    await act(async () => vi.advanceTimersByTime(1))
    arrive()
    await settle()
    expect({
      before,
      signIn: toSignIn.mock.calls.length,
      release: release.mock.calls.length,
      opened: loads.opened,
    }).toEqual({ before: 0, signIn: 1, release: 1, opened: 0 })
  })

  it("the preload asks for the first tip's code, and a failed one is quiet", async () => {
    vi.doMock(PARTS, () => {
      loads.parts += 1
      throw new Error('[test] chunk')
    })
    await mountKit()
    bar.preload()
    await settle()
    expect({ bar: loads.bar, parts: loads.parts }).toEqual({ bar: 1, parts: 1 })
  })
})
