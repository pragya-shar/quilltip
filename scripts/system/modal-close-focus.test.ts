// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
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

describe('a sheet that closes over a sheet that stays', () => {
  // A receipt over the balance sheet: its account goes, the receipt closes by
  // itself, and the sheet under it no longer has the row that opened it. The
  // page content is inert under that sheet, so it cannot take the focus.
  let over: Root
  let overHost: HTMLDivElement
  let top: Root
  let topHost: HTMLDivElement
  beforeEach(() => {
    overHost = document.createElement('div')
    topHost = document.createElement('div')
    document.body.append(overHost, topHost)
    over = createRoot(overHost)
    top = createRoot(topHost)
  })
  afterEach(() => {
    act(() => top.unmount())
    act(() => over.unmount())
  })

  const under = (open: boolean, ...children: ReactNode[]) =>
    createElement(
      Sheet,
      { open, onClose: () => {}, title: 'Balance' },
      ...children
    )
  const above = (open: boolean, title = 'Receipt', ...children: ReactNode[]) =>
    createElement(Sheet, { open, onClose: () => {}, title }, ...children)
  const control = (label: string) =>
    createElement('button', { key: label, type: 'button' }, label)
  const line = createElement(
    'p',
    { key: 'out' },
    'Sign in to see your balance.'
  )
  const found = (label: string) =>
    Array.from(document.querySelectorAll('button')).find(
      (button) => button.textContent === label
    )!
  const titleOf = (name: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[data-modal-title]')
    ).find((title) => title.textContent === name)!
  const isShown = (el: HTMLElement) =>
    vi
      .spyOn(el, 'getClientRects')
      .mockReturnValue([{}] as unknown as DOMRectList)
  /** A control in a sheet: shown only while that sheet is open. */
  const shownWhileOpen = (el: HTMLElement) =>
    vi
      .spyOn(el, 'getClientRects')
      .mockImplementation(() =>
        (el.closest('dialog') as HTMLDialogElement).open
          ? ([{}] as unknown as DOMRectList)
          : ([] as unknown as DOMRectList)
      )
  const input = (type: 'pointerdown' | 'keydown') =>
    document.body.dispatchEvent(new Event(type, { bubbles: true }))

  /** The receipt, opened from the row "A tip" in the balance sheet. */
  function openOverTheRow() {
    opener.focus()
    act(() => root.render(under(true, control('A tip'))))
    found('A tip').focus()
    act(() => over.render(above(true)))
    expect(document.querySelectorAll('dialog[open]')).toHaveLength(2)
  }

  it('gives the focus to that sheet’s title when its opener there is gone', () => {
    openOverTheRow()
    act(() => {
      root.render(under(true, line))
      over.render(above(false))
    })
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(titleOf('Balance'))
    expect(titleOf('Balance').closest('dialog')!.open).toBe(true)
  })

  it.each([
    ['keydown', 'pointerdown', 'off'],
    ['pointerdown', 'keydown', 'on'],
  ] as const)(
    'opened after a %s, closed after a %s: that title’s ring is %s, as at an open',
    (first, last, ring) => {
      input(first)
      openOverTheRow()
      input(last)
      act(() => {
        root.render(under(true, line))
        over.render(above(false))
      })
      act(() => vi.runAllTimers())
      expect(document.activeElement).toBe(titleOf('Balance'))
      expect(titleOf('Balance').dataset.focusRing).toBe(ring)
    }
  )

  it('returns it to the opener there while that one is shown, as before', () => {
    openOverTheRow()
    isShown(found('A tip'))
    act(() => over.render(above(false)))
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(found('A tip'))
  })

  it('walks on outwards when that sheet closes in the same commit', () => {
    openOverTheRow()
    act(() => {
      root.render(under(false))
      over.render(above(false))
    })
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(opener)
  })

  it('leaves the focus to that sheet’s own exit while it is closing', () => {
    openOverTheRow()
    act(() => over.render(above(false)))
    act(() => vi.advanceTimersByTime(100))
    act(() => root.render(under(false)))
    // The upper sheet's exit ends inside the lower one's.
    act(() => vi.advanceTimersByTime(100))
    expect(document.activeElement).not.toBe(titleOf('Balance'))
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(main)
  })

  it('gives it to the control that took the opener’s place there, when one did', () => {
    const slot = (label: string) =>
      createElement(
        'div',
        { key: 'slot', 'data-focus-slot': '' },
        control(label)
      )
    opener.focus()
    act(() => root.render(under(true, slot('Add money to tip $1'))))
    found('Add money to tip $1').focus()
    act(() => over.render(above(true)))
    act(() => root.render(under(true, slot('Tip this line $1'))))
    isShown(found('Tip this line $1'))
    act(() => over.render(above(false)))
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(found('Tip this line $1'))
  })

  it('leaves the focus where the page put it while the sheet closed', () => {
    openOverTheRow()
    act(() => {
      root.render(under(true, control('Sign in')))
      over.render(above(false))
    })
    found('Sign in').focus()
    act(() => vi.runAllTimers())
    expect(document.activeElement).toBe(found('Sign in'))
  })

  describe('three deep, and the middle one has closed', () => {
    /** Add money over the balance sheet, Withdraw over Add money; then Add
     * money closes under Withdraw, and its exit ends. */
    function openThreeAndCloseTheMiddle() {
      opener.focus()
      act(() => root.render(under(true, control('Add money'))))
      found('Add money').focus()
      const middle = (open: boolean) =>
        above(open, 'Add money', control('Withdraw instead'))
      act(() => over.render(middle(true)))
      shownWhileOpen(found('Withdraw instead'))
      found('Withdraw instead').focus()
      act(() => top.render(above(true, 'Withdraw your balance')))
      act(() => over.render(middle(false)))
      act(() => vi.runAllTimers())
      expect(document.querySelectorAll('dialog[open]')).toHaveLength(2)
    }

    it('the outermost one’s title, when its opener there is gone too', () => {
      openThreeAndCloseTheMiddle()
      act(() => {
        root.render(under(true, line))
        top.render(above(false, 'Withdraw your balance'))
      })
      act(() => vi.runAllTimers())
      expect(document.activeElement).toBe(titleOf('Balance'))
    })

    it('the middle one’s opener in the outermost one while it is shown, as before', () => {
      openThreeAndCloseTheMiddle()
      isShown(found('Add money'))
      act(() => top.render(above(false, 'Withdraw your balance')))
      act(() => vi.runAllTimers())
      expect(document.activeElement).toBe(found('Add money'))
    })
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

  it('is the title of the modal the opener sat in while that one is open and stays', () => {
    const outer = document.createElement('dialog')
    const title = document.createElement('h2')
    title.dataset.modalTitle = ''
    outer.append(title)
    document.body.append(outer)
    const by = {
      opener: document.createElement('button'),
      slot: null,
      outer,
    }
    // Not open: nothing opened it, so the walk ends with nothing.
    expect(focusStandIn(by)).toBeNull()
    outer.setAttribute('open', '')
    expect(focusStandIn(by)).toBe(title)
    // Closing: its own exit places the focus.
    outer.dataset.closing = ''
    expect(focusStandIn(by)).toBeNull()
  })

  it('is nothing for an open modal with no title to give it to', () => {
    const outer = document.createElement('dialog')
    outer.setAttribute('open', '')
    document.body.append(outer)
    expect(
      focusStandIn({
        opener: document.createElement('button'),
        slot: null,
        outer,
      })
    ).toBeNull()
  })
})
