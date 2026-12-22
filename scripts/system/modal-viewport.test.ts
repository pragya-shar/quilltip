// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  crowded,
  fieldOf,
  fitToViewport,
  keepInViewDelta,
  needsWholeArea,
} from '@/system/components/modalViewport'

// The sheet's body above a keyboard, and a field with its keep block (the
// password and both buttons), as client rectangles.
const span = (top: number, height: number) => ({
  top,
  height,
  bottom: top + height,
})

describe('a field and its keep block above a keyboard', () => {
  it('shows a block that fits whole, even with less than 16 px to spare', () => {
    const body = span(100, 278)
    // 223 px block: 27.5 px spare on each side would be room enough; 250
    // px leaves 14 px, still whole.
    const block = span(400, 250)
    const field = span(400, 60)
    const delta = keepInViewDelta(body, field, block)
    expect(block.top - delta).toBeGreaterThanOrEqual(body.top)
    expect(block.bottom - delta).toBeLessThanOrEqual(body.bottom)
  })

  it('shows a block taller than the body from the field down', () => {
    const body = span(100, 200)
    const block = span(400, 300)
    const field = span(400, 60)
    const delta = keepInViewDelta(body, field, block)
    // The field sits 16 px below the body's top, so what follows it shows.
    expect(field.top - delta).toBe(body.top + 16)
  })

  it('brings a field without a block into view with 16 px of room', () => {
    const body = span(100, 200)
    expect(keepInViewDelta(body, span(320, 40), null)).toBe(320 + 40 + 16 - 300)
    expect(keepInViewDelta(body, span(150, 40), null)).toBe(0)
    expect(keepInViewDelta(body, span(90, 40), null)).toBe(90 - 16 - 100)
  })
})

describe('the field a focused control belongs to', () => {
  it('is the whole field, label to error, so the label stays in view', () => {
    document.body.innerHTML =
      '<div class="qt-field"><label for="e">Email</label><div class="qt-field__control"><input id="e"></div><p>We never share it.</p></div>'
    const input = document.querySelector('input')!
    expect(fieldOf(input)).toBe(document.querySelector('.qt-field'))
  })

  it('is the control itself outside a field', () => {
    document.body.innerHTML = '<button>Go</button>'
    const button = document.querySelector('button')!
    expect(fieldOf(button)).toBe(button)
  })

  it('a taller field is shown from its label, not its input', () => {
    // The body 100..328; the label at 87 above the input at 117.
    const box = { top: 100, bottom: 328, height: 228 }
    const field = { top: 87, bottom: 163, height: 76 }
    const block = { top: 87, bottom: 335, height: 248 }
    // From 16 px above the label: up by 29.
    expect(keepInViewDelta(box, field, block)).toBe(-29)
  })
})

describe('when a sheet takes the whole visible area', () => {
  it('keeps its usual size while its body holds the field with room', () => {
    // A phone upright, keyboard up: 300 px of body for a 52 px field.
    expect(needsWholeArea(300, 52)).toBe(false)
    // Exactly the field and 16 px above and below.
    expect(needsWholeArea(84, 52)).toBe(false)
  })

  it('takes the whole area when the body cannot hold the field', () => {
    // A phone on its side, keyboard up: the head fills the strip.
    expect(needsWholeArea(0, 52)).toBe(true)
    expect(needsWholeArea(83, 52)).toBe(true)
  })
})

describe('when a sheet cannot hold its parts', () => {
  it('keeps its usual size when its body scrolls inside', () => {
    // A phone upright: a long body, 280 px of it in view.
    expect(
      crowded({ content: 700, room: 700 }, { content: 900, room: 280 })
    ).toBe(false)
    // A short body shown whole.
    expect(
      crowded({ content: 300, room: 300 }, { content: 40, room: 40 })
    ).toBe(false)
  })

  it('scrolls as one when the actions spill below the panel', () => {
    // Page Zoom at 200%: the head and the actions are taller than the
    // panel, and the body has no room at all.
    expect(
      crowded({ content: 520, room: 317 }, { content: 120, room: 0 })
    ).toBe(true)
  })

  it('scrolls as one when the body shows less than a few lines', () => {
    expect(
      crowded({ content: 317, room: 317 }, { content: 120, room: 20 })
    ).toBe(true)
  })

  it('allows a pixel of rounding', () => {
    expect(
      crowded({ content: 300.6, room: 300 }, { content: 64, room: 63.2 })
    ).toBe(false)
  })
})

describe('a focused place taller than the room (a step message)', () => {
  // The body shows 100..280; the message is 300 px tall.
  const box = span(100, 180)

  it('stays at the top when the message starts there', () => {
    expect(keepInViewDelta(box, span(100, 300), null, 16, true)).toBe(0)
  })

  it('comes to its first line when the message starts lower down', () => {
    // 16 px above its first line: 150 - 16 - 100.
    expect(keepInViewDelta(box, span(150, 300), null, 16, true)).toBe(34)
  })

  it('comes back to its first line when that is above the view', () => {
    expect(keepInViewDelta(box, span(-50, 300), null, 16, true)).toBe(-166)
  })

  it('shows a place that fits whole, as a field', () => {
    expect(keepInViewDelta(box, span(250, 100), null, 16, true)).toBe(
      keepInViewDelta(box, span(250, 100), null)
    )
  })

  it('still scrolls a field taller than the room to its bottom', () => {
    expect(keepInViewDelta(box, span(100, 300), null)).toBe(120)
  })
})

describe('a sheet that focuses a control by itself', () => {
  let stop = () => {}
  // The layout's width: it changes when the phone turns, not in a pinch,
  // a pan or with the keyboard.
  let layoutWidth = 300
  Object.defineProperty(document.documentElement, 'clientWidth', {
    configurable: true,
    get: () => layoutWidth,
  })
  afterEach(() => {
    stop()
    Reflect.deleteProperty(window, 'visualViewport')
    layoutWidth = 300
  })

  /** The visible area: the whole window, no keyboard. Its resize runs the
   * fit again, as a turn of the phone does. */
  const view = () => {
    const viewport = Object.assign(new EventTarget(), {
      offsetTop: 0,
      get height() {
        return document.documentElement.clientHeight
      },
    })
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: viewport,
    })
    return viewport
  }

  /** A sheet whose body shows 100..200 px: the amount at its top, then
   * `control` at `at` px (as laid out with the body at its top). As in
   * useModal, the sheet has focused `control` before the fit starts. */
  const sheet = (at: number, control = '<button>Withdraw</button>') => {
    const viewport = view()
    document.body.innerHTML = `<dialog class="qt-modal" open><div class="qt-modal__panel"><div class="qt-modal__head"><h2 class="qt-modal__title" data-modal-title tabindex="-1">Withdraw</h2></div><div class="qt-modal__body"><p>$0.6825</p>${control}</div></div></dialog>`
    const dialog = document.querySelector('dialog')!
    const body = dialog.querySelector<HTMLElement>('.qt-modal__body')!
    const own = body.lastElementChild as HTMLElement
    let scrolled = 0
    Object.defineProperty(body, 'scrollTop', {
      configurable: true,
      get: () => scrolled,
      set: (value: number) => {
        scrolled = value
      },
    })
    body.getBoundingClientRect = () => new DOMRect(0, 100, 300, 100)
    own.getBoundingClientRect = () => new DOMRect(0, at - scrolled, 300, 40)
    own.focus()
    stop = fitToViewport(dialog)
    return {
      dialog,
      own,
      viewport,
      title: dialog.querySelector<HTMLElement>('[data-modal-title]')!,
      scrolled: () => scrolled,
      setScrolled: (value: number) => {
        scrolled = value
      },
    }
  }

  it('opens at its top, with focus on the title, when the control is below the view', () => {
    const { title, scrolled } = sheet(250)
    expect(scrolled()).toBe(0)
    expect(document.activeElement).toBe(title)
  })

  it('keeps focus on a control that is whole in view, at its top', () => {
    const { own, scrolled } = sheet(140)
    expect(scrolled()).toBe(0)
    expect(document.activeElement).toBe(own)
  })

  it('keeps it so when the view changes before the reader acts', () => {
    const { viewport, title, scrolled } = sheet(250)
    viewport.dispatchEvent(new Event('resize'))
    expect(scrolled()).toBe(0)
    expect(document.activeElement).toBe(title)
  })

  it('brings the control into view as before once the reader uses a key', () => {
    const { own, title, scrolled } = sheet(250)
    title.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })
    )
    own.focus()
    expect(document.activeElement).toBe(own)
    // 16 px under the control: 250 + 40 + 16 - 200.
    expect(scrolled()).toBe(106)
  })

  it('brings the control into view as before once the reader presses', () => {
    const { own, dialog, scrolled } = sheet(250)
    dialog.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    own.focus()
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it('leaves focus where the reader moves it with no key and no press (a screen reader)', () => {
    const { own, scrolled } = sheet(250)
    own.focus()
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it('keeps that focus, in view, when the view changes after it', () => {
    const { own, viewport, scrolled } = sheet(250)
    own.focus()
    viewport.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it("keeps the reader's scroll when the view changes after focus moved", () => {
    const { own, viewport, scrolled, setScrolled } = sheet(
      250,
      '<div tabindex="-1">Starting the withdrawal.</div>'
    )
    own.focus()
    expect(scrolled()).toBe(106)
    // The reader scrolls back up, then pans the pinch-zoomed page.
    setScrolled(30)
    viewport.dispatchEvent(new Event('scroll'))
    viewport.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(30)
  })

  it('brings a focused button back into view when the phone turns', () => {
    const { own, viewport, scrolled, setScrolled } = sheet(250)
    own.focus()
    setScrolled(30)
    layoutWidth = 568
    viewport.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it("keeps the reader's scroll on a focused button in a pinch or a pan", () => {
    const { own, viewport, scrolled, setScrolled } = sheet(250)
    own.focus()
    setScrolled(30)
    viewport.dispatchEvent(new Event('scroll'))
    viewport.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(30)
  })

  it("keeps the reader's scroll on a focused message when the phone turns", () => {
    const { own, viewport, scrolled, setScrolled } = sheet(
      250,
      '<div tabindex="-1">Starting the withdrawal.</div>'
    )
    own.focus()
    setScrolled(30)
    layoutWidth = 568
    viewport.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(30)
  })

  it('still brings a field that takes text back into view when the view changes', () => {
    const { own, viewport, scrolled, setScrolled } = sheet(
      250,
      '<input aria-label="Amount">'
    )
    setScrolled(0)
    // The keyboard comes up: the visible area changes.
    viewport.dispatchEvent(new Event('resize'))
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it('goes on as before when opened again during its exit', () => {
    const { dialog, own, scrolled } = sheet(250)
    // Closed by its own control: the exit is drawn, the dialog still open.
    stop()
    // Opened again: useModal focuses the control again, then the fit.
    own.focus()
    stop = fitToViewport(dialog)
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it('brings a field that takes text into view as before', () => {
    const { own, scrolled } = sheet(250, '<input aria-label="Amount">')
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })
})
