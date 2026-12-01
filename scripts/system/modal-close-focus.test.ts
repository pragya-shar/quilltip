// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Sheet } from '@/system/components/Sheet'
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
