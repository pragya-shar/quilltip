// @vitest-environment happy-dom
/**
 * "Sign out anyway" signs out on the press, and what the question warned of
 * goes with it. The question comes after the press on "Sign out", at a moment
 * the person does not choose: the checks answer first, up to 1.6 s later. So
 * the second tap of a double tap, or a tap made because nothing seemed to
 * happen, can land on it. That button takes no pointer's press for a second
 * after the question comes (`shell/signOut/signOutFlow`); a press the person
 * means, after that, signs out. "Stay" is taken at once.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const WARNING = '2 drafts are only on this device.'
const ANYWAY = 'Sign out anyway'
/** How long the button takes no pointer's press (`SELF_CLOSE_HOLD_MS`). */
const HOLD_MS = 1000
/** The latest the question comes: two checks of `WARNING_LIMIT_MS` each. */
const LATEST_MS = 1600

/** The page's clock, as the guards read it. */
let clock = 0
let root: Root
let host: HTMLDivElement
let signOut: ReturnType<typeof vi.fn<() => Promise<void>>>
/** Lets the warning's check answer, where a case holds it back. */
let answer: (() => void) | null

const dispatch = (target: EventTarget, type: string, detail = 0) => {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    detail,
  })
  Object.defineProperty(event, 'timeStamp', { value: clock })
  target.dispatchEvent(event)
}
const button = (words: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === words)

/** A finger's tap on the button that reads `words`, at `at`. */
const tap = (words: string, at: number) => {
  clock = at
  const target = button(words)!
  return act(async () => {
    dispatch(target, 'pointerdown')
    dispatch(target, 'pointerup')
    dispatch(target, 'click', 1)
    await vi.dynamicImportSettled()
  })
}

/** Enter on the button that reads `words`, at `at`: a click with no pointer. */
const key = (words: string, at: number) => {
  clock = at
  const target = button(words)!
  return act(async () => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
    )
    dispatch(target, 'click')
  })
}

/**
 * A page load with the You page's control on it: the shell is there, the
 * sign-out's own code (the dialog) is not. `slow`: the warning's check
 * answers only when the case lets it.
 */
async function page(slow = false) {
  vi.resetModules()
  await import('@/system/pressGuard')
  const { SignOutControl } = await import('@/shell/signOut/SignOutControl')
  const { SignOutViewerContext } = await import('@/shell/signOut/viewer')
  const held = new Promise<void>((done) => (answer = done))
  act(() =>
    root.render(
      createElement(
        SignOutViewerContext.Provider,
        { value: async () => 'writer-1' },
        createElement(SignOutControl, {
          signOut,
          warnings: [
            {
              name: 'device drafts',
              check: async () => {
                if (slow) await held
                return WARNING
              },
            },
          ],
          limitMs: slow ? 5_000 : 100,
        })
      )
    )
  )
}

const asking = () => (document.body.textContent ?? '').includes(WARNING)

beforeEach(() => {
  // Nothing of a sign-out in the case before.
  localStorage.clear()
  sessionStorage.clear()
  answer = null
  signOut = vi.fn(async () => {})
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  act(() => root.unmount())
  // A dialog's exit ends 200 ms after it closes (system/components/useModal).
  await act(() => new Promise((done) => setTimeout(done, 250)))
  host.remove()
  vi.restoreAllMocks()
})

describe('"Sign out anyway", in the first question of a page load', () => {
  /** "Sign out" is tapped at `at`; the question comes `late` ms after. */
  async function asked(at: number, late = 0) {
    await page(late > 0)
    await tap('Sign out', at)
    if (late > 0) {
      expect(asking()).toBe(false)
      // The checks answer: the question comes now, not when the person chose.
      clock = at + late
      await act(async () => {
        answer!()
      })
    }
    await vi.waitFor(() => expect(asking()).toBe(true))
  }

  for (const gap of [120, 300])
    it(`the second tap of a double tap on "Sign out", ${gap} ms after the first, signs nobody out`, async () => {
      // Each case at a later time: the guard of the case before still
      // listens on this window, and its holds have ended by then.
      const at = 100_000 + gap * 100
      await asked(at)
      await tap(ANYWAY, at + gap)
      expect(signOut).not.toHaveBeenCalled()
      expect(asking()).toBe(true)
    })

  for (const gap of [120, 300])
    it(`the question comes 1.6 s after the press: a tap ${gap} ms after it signs nobody out`, async () => {
      const at = 200_000 + gap * 100
      await asked(at, LATEST_MS)
      await tap(ANYWAY, at + LATEST_MS + gap)
      expect(signOut).not.toHaveBeenCalled()
      expect(asking()).toBe(true)
    })

  it('one press after the hold signs out, once', async () => {
    await asked(300_000)
    await tap(ANYWAY, 300_000 + 300)
    await tap(ANYWAY, 300_000 + HOLD_MS - 1)
    expect(signOut).not.toHaveBeenCalled()
    await tap(ANYWAY, 300_000 + HOLD_MS + 1)
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('the question comes 1.6 s after the press: one press a second after it signs out, once', async () => {
    await asked(400_000, LATEST_MS)
    await tap(ANYWAY, 400_000 + LATEST_MS + 50)
    expect(signOut).not.toHaveBeenCalled()
    await tap(ANYWAY, 400_000 + LATEST_MS + HOLD_MS + 1)
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('a key press on "Sign out anyway" is taken at once', async () => {
    await asked(500_000)
    await key(ANYWAY, 500_000 + 150)
    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(1))
  })

  it('"Stay" is taken at once, and nobody is signed out', async () => {
    await asked(600_000, LATEST_MS)
    await tap('Stay', 600_000 + LATEST_MS + 50)
    await vi.waitFor(() => expect(asking()).toBe(false))
    expect(signOut).not.toHaveBeenCalled()
  })
})
