// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sheet } from '@/system/components/Sheet'
import { focusStandIn, modalOpeners } from '@/system/components/useModal'
import { resetPresses } from '@/system/pressGuard'

// Where focus goes when a sheet's exit ends (200 ms after its close), and
// that the end of an exit after a navigation acts on the new page only.
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
let main: HTMLElement
let opener: HTMLButtonElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  history.replaceState(null, '', '/reading')
  main = document.createElement('main')
  main.id = 'content'
  // A control the next screen keeps (the rail's Balance link).
  opener = document.createElement('button')
  opener.textContent = 'Balance'
  vi.spyOn(opener, 'getClientRects').mockReturnValue([
    {},
  ] as unknown as DOMRectList)
  host = document.createElement('div')
  document.body.append(opener, main, host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  act(() => vi.runAllTimers())
  vi.useRealTimers()
  document.body.replaceChildren()
  resetPresses()
  vi.restoreAllMocks()
})

const sheet = (open: boolean) =>
  createElement(Sheet, { open, onClose: () => {}, title: 'Balance' })

function openFromOpener() {
  opener.focus()
  act(() => root.render(sheet(true)))
  expect(document.querySelector('dialog[open]')).not.toBeNull()
}

describe('the end of a sheet’s exit', () => {
  it('does nothing, and does not throw, when it ends after the page is gone', () => {
    openFromOpener()
    // Unmounted during the exit's delay, and then the document is torn down
    // (a test environment between files): the delayed end must not throw.
    act(() => root.render(null))
    vi.stubGlobal('document', undefined)
    try {
      expect(() => vi.runAllTimers()).not.toThrow()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('returns focus to the opener on the same page', () => {
    openFromOpener()
    act(() => root.render(sheet(false)))
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(opener)
  })

  it('after a navigation, sends focus to the new page’s content, not the old opener', () => {
    openFromOpener()
    // A link inside the sheet: the address changes, the sheet unmounts.
    history.pushState(null, '', '/writer/article')
    act(() => root.render(null))
    ;(document.activeElement as HTMLElement | null)?.blur()
    act(() => vi.runAllTimers())
    expect(document.activeElement).not.toBe(opener)
    expect(document.activeElement).toBe(main)
  })

  it('reads the page content’s layout before it gives it focus', () => {
    openFromOpener()
    history.pushState(null, '', '/writer/article')
    act(() => root.render(null))
    ;(document.activeElement as HTMLElement | null)?.blur()
    const read = vi.spyOn(main, 'getClientRects')
    const focus = vi.spyOn(main, 'focus')
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(main)
    expect(read).toHaveBeenCalled()
    expect(focus).toHaveBeenCalled()
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(
      focus.mock.invocationCallOrder[0]!
    )
  })

  it('after a navigation, leaves focus where the new page put it', () => {
    openFromOpener()
    history.pushState(null, '', '/writer/article')
    act(() => root.render(null))
    const heading = document.createElement('h1')
    heading.tabIndex = -1
    main.append(heading)
    heading.focus()
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(heading)
  })
})

describe('a view opened from inside a sheet that closes as it opens', () => {
  // The first-tip sheet's "I have an account": the sheet closes and the
  // sign-in view opens from its button, which is gone once the sheet is.
  let inner: Root
  let innerHost: HTMLDivElement
  beforeEach(() => {
    innerHost = document.createElement('div')
    document.body.append(innerHost)
    inner = createRoot(innerHost)
  })
  afterEach(() => {
    act(() => inner.unmount())
  })

  const outer = (open: boolean) =>
    createElement(
      Sheet,
      { open, onClose: () => {}, title: 'Your first tip' },
      createElement('button', { type: 'button' }, 'I have an account')
    )
  const view = (open: boolean) =>
    createElement(Sheet, { open, onClose: () => {}, title: 'Sign in' })

  function openViewFromSheet() {
    opener.focus()
    act(() => root.render(outer(true)))
    const have = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === 'I have an account'
    )!
    vi.spyOn(have, 'getClientRects').mockImplementation(() =>
      (have.closest('dialog') as HTMLDialogElement).open
        ? ([{}] as unknown as DOMRectList)
        : ([] as unknown as DOMRectList)
    )
    have.focus()
    act(() => {
      root.render(outer(false))
      inner.render(view(true))
    })
    // The sheet's exit ends while the view is open.
    act(() => vi.runAllTimers())
    expect(document.querySelector('dialog[open]')?.textContent ?? '').toContain(
      'Sign in'
    )
  }

  it('returns focus to the control that opened the sheet', () => {
    openViewFromSheet()
    act(() => inner.render(view(false)))
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(opener)
  })

  it('returns focus to the control in that control’s place when it is gone', () => {
    // The tip bar's one button, replaced by a state change while the
    // view was open: "Tip this line $1" in its place.
    const slot = document.createElement('div')
    slot.dataset.focusSlot = ''
    slot.append(opener)
    document.body.prepend(slot)
    openViewFromSheet()
    const next = document.createElement('button')
    next.textContent = 'Tip this line $1'
    vi.spyOn(next, 'getClientRects').mockReturnValue([
      {},
    ] as unknown as DOMRectList)
    opener.replaceWith(next)
    act(() => inner.render(view(false)))
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(next)
  })
})

describe('the stand-in for a gone opener', () => {
  it('ends when two closed modals name each other: no endless walk', () => {
    const a = document.createElement('dialog')
    const b = document.createElement('dialog')
    // Openers that are gone (not in the document), in no focus slot.
    const gone = () => document.createElement('button')
    modalOpeners.set(a, { opener: gone(), slot: null, outer: b })
    modalOpeners.set(b, { opener: gone(), slot: null, outer: a })
    expect(focusStandIn({ opener: gone(), slot: null, outer: a })).toBeNull()
  })
})
