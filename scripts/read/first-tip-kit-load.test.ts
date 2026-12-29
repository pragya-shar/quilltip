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
vi.mock('@/components/read/firstTipNote.css', () => ({}))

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
type Bar = import('@/components/read/firstTipKit').FirstTipBar

let root: Root
let bar: Bar
async function mountKit(signedOut = false): Promise<Kit> {
  const kit = await import('@/components/read/firstTipKit')
  function Host() {
    bar = kit.firstTipKit!.useBar(signedOut)
    return null
  }
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  act(() => root.render(createElement(Host)))
  return kit
}
const intent = { kind: 'tip' } as never
const ARTICLE = { title: 'The Ledger', payTo: null }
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
  act(() => root?.unmount())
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
    expect(bar.open(intent, null, ARTICLE, toSignIn, release)).toBe(true)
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
      return {
        openPress: () => {
          loads.opened += 1
          return true
        },
        barParts: () => ({}),
        stopWait: () => {},
      }
    })
    const kit = await mountKit()
    const toSignIn = vi.fn()
    const release = vi.fn()
    bar.open(intent, null, ARTICLE, toSignIn, release)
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

  it.each([
    ['signed out: nothing opens and nothing is said', undefined, 0],
    ['signed in: the bar says that nothing was sent', { pair: 'r|s' }, 1],
  ] as const)(
    'the page is put away before the code comes, %s',
    async (_name, signedIn, signIn) => {
      let arrive = () => {}
      const late = new Promise<void>((resolve) => (arrive = resolve))
      vi.doMock(PARTS, async () => {
        await late
        return {
          openPress: () => {
            loads.opened += 1
            return true
          },
          barParts: () => ({}),
          stopWait: () => {},
        }
      })
      await mountKit()
      const toSignIn = vi.fn()
      const release = vi.fn()
      bar.open(intent, null, ARTICLE, toSignIn, release, signedIn as never)
      await settle()
      await act(async () => window.dispatchEvent(new Event('pagehide')))
      await act(async () => window.dispatchEvent(new Event('pageshow')))
      arrive()
      await settle()
      await act(async () => vi.advanceTimersByTime(20_000))
      expect({
        signIn: toSignIn.mock.calls.length,
        release: release.mock.calls.length,
        opened: loads.opened,
      }).toEqual({ signIn, release: 1, opened: 0 })
    }
  )

  it('a load that fails after the limit: sign-in has answered once, and is not opened again', async () => {
    let fail = () => {}
    const late = new Promise<void>(
      (_, reject) => (fail = () => reject(new Error('[test] chunk')))
    )
    vi.doMock(PARTS, async () => {
      await late
      return { stopWait: () => {} }
    })
    const kit = await mountKit()
    const toSignIn = vi.fn()
    const release = vi.fn()
    bar.open(intent, null, ARTICLE, toSignIn, release)
    await settle()
    await act(async () => vi.advanceTimersByTime(kit.FIRST_TIP_LOAD_LIMIT_MS))
    const atLimit = toSignIn.mock.calls.length
    fail()
    await settle()
    expect({
      atLimit,
      signIn: toSignIn.mock.calls.length,
      release: release.mock.calls.length,
    }).toEqual({ atLimit: 1, signIn: 1, release: 1 })
  })

  it("signed out, the kit asks for the first tip's code before any press, and a failed load is quiet; signed in, it does not", async () => {
    vi.doMock(PARTS, () => {
      loads.parts += 1
      throw new Error('[test] chunk')
    })
    await mountKit(false)
    await settle()
    const signedIn = { bar: loads.bar, parts: loads.parts }
    act(() => root.unmount())
    await mountKit(true)
    await settle()
    expect({
      signedIn,
      signedOut: { bar: loads.bar, parts: loads.parts },
    }).toEqual({
      signedIn: { bar: 0, parts: 0 },
      signedOut: { bar: 1, parts: 1 },
    })
  })
})

describe("the live services' bridge, ahead of a press", () => {
  const BRIDGE = '@/components/newcomer/live/LiveBridge'
  /** The bar with no line chosen, its page loaded, then idle. */
  const idleAfterLoad = async () => {
    const asked = { bridge: 0, code: 0, offer: 0 }
    vi.doMock(BRIDGE, () => {
      asked.bridge += 1
      return { default: () => null }
    })
    const { warmWhenIdle } = await import('@/components/read/firstTipParts')
    const end = warmWhenIdle(
      {
        preloadFirstTip: () => void (asked.code += 1),
        warmFirstTip: () => void (asked.offer += 1),
      },
      () => {}
    )
    const before = { ...asked }
    await vi.advanceTimersByTimeAsync(2500)
    await vi.dynamicImportSettled()
    end()
    return { before, after: asked }
  }
  const NOTHING = { bridge: 0, code: 0, offer: 0 }
  afterEach(() => {
    vi.doUnmock(BRIDGE)
    vi.unstubAllGlobals()
  })

  it('its code loads once the page is idle, and the offer is still not asked', async () => {
    expect(await idleAfterLoad()).toEqual({
      before: NOTHING,
      after: { bridge: 1, code: 1, offer: 0 },
    })
  })

  it('with the browser saving data: not before a press', async () => {
    vi.stubGlobal(
      'navigator',
      Object.create(navigator, { connection: { value: { saveData: true } } })
    )
    expect(await idleAfterLoad()).toEqual({ before: NOTHING, after: NOTHING })
  })
})
