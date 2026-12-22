// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  crowded,
  fieldOf,
  fitToViewport,
  fitWhole,
  keepInViewDelta,
  needsWholeArea,
} from '@/system/components/modalViewport'
import { keyboardRoom } from '@/system/keyboardInset'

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

describe('a sheet in a page the reader pinch-zoomed', () => {
  // A phone's layout, 680 px tall. Zoomed in to 1.4, the visible area is
  // 486 px of it; 97 px down, it leaves 97 px of the layout below it, as a
  // keyboard does.
  let stop = () => {}
  let view: EventTarget & { offsetTop: number; height: number; scale: number }
  beforeEach(() => {
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      get: () => 680,
    })
    view = Object.assign(new EventTarget(), {
      offsetTop: 0,
      height: 680,
      scale: 1,
    })
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: view,
    })
  })
  afterEach(() => {
    stop()
    Reflect.deleteProperty(window, 'visualViewport')
    Reflect.deleteProperty(document.documentElement, 'clientHeight')
  })

  const viewAt = (offsetTop: number, height: number, scale: number) => {
    Object.assign(view, { offsetTop, height, scale })
    view.dispatchEvent(new Event('resize'))
  }

  /** A sheet whose body shows 100..200 px, with `control` at `at` px,
   * focused before the fit starts, as in useModal. */
  const sheet = (at: number, control = '<button>Withdraw</button>') => {
    document.body.innerHTML = `<dialog class="qt-modal" open><div class="qt-modal__panel"><div class="qt-modal__head"><h2 class="qt-modal__title" data-modal-title tabindex="-1">Withdraw</h2></div><div class="qt-modal__body"><p>$0.6825</p>${control}</div></div></dialog>`
    const dialog = document.querySelector('dialog')!
    const body = dialog.querySelector<HTMLElement>('.qt-modal__body')!
    const own = body.lastElementChild as HTMLElement
    let scrolled = 0
    Object.defineProperties(body, {
      scrollTop: {
        configurable: true,
        get: () => scrolled,
        set: (value: number) => {
          scrolled = value
        },
      },
      clientHeight: { configurable: true, get: () => 100 },
    })
    body.getBoundingClientRect = () => new DOMRect(0, 100, 300, 100)
    own.getBoundingClientRect = () => new DOMRect(0, at - scrolled, 300, 40)
    own.focus()
    stop = fitToViewport(dialog)
    return {
      dialog,
      own,
      scrolled: () => scrolled,
      setScrolled: (value: number) => {
        scrolled = value
      },
    }
  }

  it('fills the layout below what is visible, is no keyboard, and keeps the scroll', () => {
    const { dialog, own, scrolled, setScrolled } = sheet(140)
    setScrolled(30)
    viewAt(97, 486, 1.4)
    // The dialog reaches the foot of the layout, and its surface fills the
    // 97 px under the visible area (overlay.css).
    expect(dialog.hasAttribute('data-below')).toBe(true)
    expect(dialog.style.getPropertyValue('--qt-modal-below')).toBe('97px')
    expect(dialog.style.top).toBe('97px')
    expect(dialog.style.height).toBe('583px')
    expect(dialog.hasAttribute('data-keyboard')).toBe(false)
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(30)
  })

  it('fills what is left below in a pinch, however little, and nothing at scale 1', () => {
    const { dialog } = sheet(140)
    viewAt(180, 486, 1.4)
    expect(dialog.hasAttribute('data-below')).toBe(true)
    expect(dialog.style.getPropertyValue('--qt-modal-below')).toBe('14px')
    viewAt(0, 666, 1)
    expect(dialog.hasAttribute('data-below')).toBe(false)
    expect(dialog.style.getPropertyValue('--qt-modal-below')).toBe('')
    expect(dialog.style.height).toBe('666px')
  })

  it('takes the room below the visible area for a keyboard at scale 1, as before', () => {
    const { dialog, scrolled, setScrolled } = sheet(140)
    setScrolled(30)
    viewAt(0, 400, 1)
    expect(dialog.hasAttribute('data-below')).toBe(true)
    expect(dialog.style.getPropertyValue('--qt-modal-below')).toBe('280px')
    expect(dialog.style.height).toBe('680px')
    expect(scrolled()).toBe(30)
  })

  it('keeps a field in view when the reader pinches with the keyboard up', () => {
    const { dialog, own, scrolled, setScrolled } = sheet(
      250,
      '<input aria-label="Amount">'
    )
    viewAt(0, 400, 1)
    expect(dialog.hasAttribute('data-below')).toBe(true)
    expect(scrolled()).toBe(106)
    setScrolled(0)
    // Zoomed in above the keyboard: the sheet fits what is visible, its
    // surface fills the rest of the layout, and the field comes back into
    // view in it.
    viewAt(50, 286, 1.4)
    expect(dialog.style.top).toBe('50px')
    expect(dialog.style.height).toBe('630px')
    expect(dialog.style.getPropertyValue('--qt-modal-below')).toBe('344px')
    expect(document.activeElement).toBe(own)
    expect(scrolled()).toBe(106)
  })

  it('does not make a sheet with a focused text field whole for a pinch, only for a keyboard', () => {
    // An 80 px field does not fit a 100 px body with room: whole, but only
    // with the keyboard up.
    const { dialog } = sheet(
      140,
      '<input aria-label="Note"><input aria-label="Amount">'
    )
    const [note, amount] = dialog.querySelectorAll<HTMLElement>('input')
    for (const field of [note!, amount!])
      Object.defineProperty(field, 'offsetHeight', {
        configurable: true,
        get: () => 80,
      })
    viewAt(97, 486, 1.4)
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    note!.focus()
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    viewAt(0, 400, 1)
    expect(dialog.hasAttribute('data-whole')).toBe(true)
    amount!.focus()
    expect(dialog.hasAttribute('data-whole')).toBe(true)
  })
})

describe('a pinch as iOS Safari reports it', () => {
  // An iPhone at 100%: a 714 px layout, and a sheet whose body holds 690 px
  // and shows the visible height less 102 px, so 612 px of it at rest. As
  // in a browser, a scroll past the end is cut to it.
  let stop = () => {}
  let page = 0
  let view: EventTarget & {
    offsetTop: number
    width: number
    height: number
    scale: number
  }
  const scrolls: number[] = []
  const pageScrollTo = window.scrollTo
  beforeEach(() => {
    page = 900
    scrolls.length = 0
    Object.defineProperty(document.documentElement, 'clientHeight', {
      configurable: true,
      get: () => 714,
    })
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      get: () => 402,
    })
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => page,
    })
    window.scrollTo = ((_x: number, y: number) => {
      scrolls.push(y)
      page = y
    }) as typeof window.scrollTo
    view = Object.assign(new EventTarget(), {
      offsetTop: 0,
      width: 402,
      height: 714,
      scale: 1,
    })
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: view,
    })
  })
  afterEach(() => {
    stop()
    window.scrollTo = pageScrollTo
    Reflect.deleteProperty(window, 'scrollY')
    Reflect.deleteProperty(window, 'visualViewport')
    Reflect.deleteProperty(document.documentElement, 'clientHeight')
    Reflect.deleteProperty(document.documentElement, 'clientWidth')
  })

  const viewAt = (
    offsetTop: number,
    height: number,
    scale: number,
    width = 402
  ) => {
    Object.assign(view, { offsetTop, width, height, scale })
    view.dispatchEvent(new Event('resize'))
  }

  const sheet = () => {
    document.body.innerHTML =
      '<dialog class="qt-modal" open><div class="qt-modal__panel"><div class="qt-modal__head"><h2 class="qt-modal__title" data-modal-title tabindex="-1">Withdraw your balance</h2></div><div class="qt-modal__body"><p>In about 3 days</p></div></div></dialog>'
    const dialog = document.querySelector('dialog')!
    const body = dialog.querySelector<HTMLElement>('.qt-modal__body')!
    const room = () =>
      parseFloat(dialog.style.height) -
      parseFloat(dialog.style.getPropertyValue('--qt-modal-below') || '0') -
      102
    let top = 0
    const scrollTop = () => {
      top = Math.max(0, Math.min(top, 690 - room()))
      return top
    }
    Object.defineProperties(body, {
      scrollTop: {
        configurable: true,
        get: scrollTop,
        set: (value: number) => {
          top = value
          scrollTop()
        },
      },
      scrollHeight: { configurable: true, get: () => Math.max(690, room()) },
      clientHeight: { configurable: true, get: room },
    })
    stop = fitToViewport(dialog)
    return {
      dialog,
      body,
      /** The reader scrolls with a finger. */
      scrollTo: (value: number) => {
        body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        body.scrollTop = value
        body.dispatchEvent(new Event('scroll'))
      },
    }
  }

  it('leaves the page where the pinch has it, and puts it back at scale 1', () => {
    const { dialog } = sheet()
    // The page's scroll moves with the visible area while zoomed in.
    page = 900 + 127
    viewAt(127, 557, 1.28, 314)
    expect(scrolls).toEqual([])
    expect(dialog.style.top).toBe('127px')
    expect(dialog.style.getPropertyValue('--qt-modal-below')).toBe('30px')
    viewAt(0, 714, 1)
    expect(scrolls).toEqual([900])
  })

  it('puts the page back at Page Zoom 200%, which reads as scale 2 with no pinch', () => {
    sheet()
    page = 900 + 60
    viewAt(0, 300, 2)
    expect(scrolls).toEqual([900])
  })

  it("keeps the reader's place when a pinch out springs back from a view larger than the phone", () => {
    const { body, scrollTo } = sheet()
    for (const place of [78, 50]) {
      scrollTo(place)
      for (const height of [731, 768, 986, 714]) {
        viewAt(0, height, 1)
        body.dispatchEvent(new Event('scroll'))
      }
      expect(body.scrollTop).toBe(place)
    }
  })

  it('takes the scroll of a reader who scrolls while the view is larger', () => {
    const { body, scrollTo } = sheet()
    scrollTo(78)
    viewAt(0, 754, 1)
    expect(body.scrollTop).toBe(38)
    scrollTo(20)
    viewAt(0, 714, 1)
    expect(body.scrollTop).toBe(20)
  })
})

describe('the keyboard room, the same for the sheets and the toasts', () => {
  it('is none while the page is pinch-zoomed', () => {
    expect(keyboardRoom(1.4, 680, 97, 486)).toBe(0)
  })

  it('is the layout below the visible area at scale 1', () => {
    expect(keyboardRoom(1, 680, 0, 400)).toBe(280)
    expect(keyboardRoom(1.01, 680, 0, 400)).toBe(280)
  })
})

describe('the scroll when a sheet starts or stops scrolling as one', () => {
  // A 60 px head over a body that holds 1000 px. Without `data-whole` the
  // body scrolls; with it the panel scrolls, head and body as one, in
  // 255 px. As in a browser, a part that does not scroll reads 0, and a
  // change of the part that scrolls starts both at 0. Tight, the body has
  // only 40 px of room and the sheet is crowded.
  const HEAD = 60
  const sheet = (tight: boolean) => {
    let crowdedNow = tight
    document.body.innerHTML = `<dialog class="qt-modal" open><div class="qt-modal__panel"><div class="qt-modal__head"></div><div class="qt-modal__body"><p>Withdraw in about 3 days.</p><input aria-label="Amount"></div></div></dialog>`
    const dialog = document.querySelector('dialog')!
    const panel = dialog.querySelector<HTMLElement>('.qt-modal__panel')!
    const body = dialog.querySelector<HTMLElement>('.qt-modal__body')!
    const field = dialog.querySelector<HTMLElement>('input')!
    const whole = () => dialog.hasAttribute('data-whole')
    let was = whole()
    const at = { panel: 0, body: 0 }
    const layout = () => {
      if (whole() === was) return
      was = whole()
      at.panel = 0
      at.body = 0
    }
    const room = { panel: 255 }
    const content = () => ({
      panel: whole() ? HEAD + 1000 : crowdedNow ? 300 : 255,
      body: 1000,
    })
    const bodyRoom = () => (whole() ? 1000 : crowdedNow ? 40 : 200)
    const scrolls = { panel: () => whole(), body: () => !whole() }
    for (const [name, el] of [
      ['panel', panel],
      ['body', body],
    ] as const) {
      const max = () =>
        name === 'panel' ? content().panel - room.panel : 1000 - bodyRoom()
      Object.defineProperties(el, {
        scrollTop: {
          configurable: true,
          get: () => {
            layout()
            return scrolls[name]() ? at[name] : 0
          },
          set: (value: number) => {
            layout()
            if (scrolls[name]()) at[name] = Math.max(0, Math.min(value, max()))
          },
        },
        scrollHeight: {
          configurable: true,
          get: () => {
            layout()
            return content()[name]
          },
        },
        clientHeight: {
          configurable: true,
          get: () => {
            layout()
            return name === 'panel' ? room.panel : bodyRoom()
          },
        },
      })
    }
    panel.getBoundingClientRect = () => new DOMRect(0, 0, 300, room.panel)
    body.getBoundingClientRect = () =>
      new DOMRect(0, HEAD - panel.scrollTop, 300, bodyRoom())
    Object.defineProperty(field, 'offsetHeight', {
      configurable: true,
      get: () => 48,
    })
    /** Where the body's line `y` is, in px below the panel's top. */
    const line = (y: number) =>
      body.getBoundingClientRect().top - body.scrollTop + y
    const setTight = (value: boolean) => {
      crowdedNow = value
    }
    return { dialog, panel, body, field, line, setTight }
  }

  it("puts the body's first shown line at the panel's top when the sheet becomes whole", () => {
    const { dialog, panel, body, line } = sheet(true)
    body.scrollTop = 500
    expect(line(500)).toBe(HEAD)
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(true)
    // The head scrolls away; line 500 of the body is the first shown.
    expect(panel.scrollTop).toBe(HEAD + 500)
    expect(line(500)).toBe(0)
  })

  it('keeps the head in view when the body was at its top', () => {
    const { dialog, panel } = sheet(true)
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(true)
    expect(panel.scrollTop).toBe(0)
  })

  it("gives the body the panel's first shown line when the sheet stops being whole", () => {
    const { dialog, panel, body, line } = sheet(false)
    dialog.setAttribute('data-whole', '')
    panel.scrollTop = HEAD + 500
    expect(line(500)).toBe(0)
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    expect(body.scrollTop).toBe(500)
    expect(line(500)).toBe(HEAD)
  })

  it('gives the body its top while the panel still shows part of its head', () => {
    const { dialog, panel, body } = sheet(false)
    dialog.setAttribute('data-whole', '')
    panel.scrollTop = 30
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    expect(body.scrollTop).toBe(0)
  })

  it("keeps the panel's scroll when the sheet stays whole, as before", () => {
    const { dialog, panel } = sheet(true)
    dialog.setAttribute('data-whole', '')
    panel.scrollTop = 500
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(true)
    expect(panel.scrollTop).toBe(500)
  })

  it('comes back to the same scroll when the sheet becomes whole and then not', () => {
    const { dialog, panel, body, setTight } = sheet(true)
    body.scrollTop = 437
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(true)
    setTight(false)
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    expect(Math.abs(body.scrollTop - 437)).toBeLessThanOrEqual(1)
    expect(panel.scrollTop).toBe(0)
  })

  it('comes back to the same scroll when the keyboard comes and goes', () => {
    // 40 px of body cannot hold the 48 px field with room: whole.
    const { dialog, panel, body, field, setTight } = sheet(true)
    body.scrollTop = 437
    field.focus()
    fitWhole(dialog, true)
    expect(dialog.hasAttribute('data-whole')).toBe(true)
    expect(panel.scrollTop).toBe(HEAD + 437)
    setTight(false)
    fitWhole(dialog, false)
    expect(dialog.hasAttribute('data-whole')).toBe(false)
    expect(Math.abs(body.scrollTop - 437)).toBeLessThanOrEqual(1)
  })
})

describe("the reader's place when the phone turns", () => {
  // Ten blocks of text in a body that shows 200 px. Upright (300 px wide)
  // the text is `tall` px; on its side (600 px wide) it wraps to half of
  // that, so the same scroll is another place. As in a browser, a scroll
  // past the new end is cut to it.
  let stop = () => {}
  let width = 300
  let view: EventTarget & { offsetTop: number; height: number; scale: number }
  beforeEach(() => {
    width = 300
    Object.defineProperty(document.documentElement, 'clientWidth', {
      configurable: true,
      get: () => width,
    })
    view = Object.assign(new EventTarget(), {
      offsetTop: 0,
      height: 680,
      scale: 1,
    })
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: view,
    })
  })
  afterEach(() => {
    stop()
    Reflect.deleteProperty(window, 'visualViewport')
    Reflect.deleteProperty(document.documentElement, 'clientWidth')
  })

  const sheet = (tall = 1000) => {
    const blocks = Array.from(
      { length: 10 },
      (_, i) => `<p${i === 0 ? ' tabindex="-1"' : ''}>Block ${i}</p>`
    ).join('')
    document.body.innerHTML = `<dialog class="qt-modal" open><div class="qt-modal__panel"><div class="qt-modal__head"><h2 class="qt-modal__title" data-modal-title tabindex="-1">Withdraw your balance</h2></div><div class="qt-modal__body">${blocks}</div></div></dialog>`
    const dialog = document.querySelector('dialog')!
    const body = dialog.querySelector<HTMLElement>('.qt-modal__body')!
    const content = () => (tall * 300) / width
    const max = () => Math.max(0, content() - 200)
    let top = 0
    const scrollTop = () => {
      top = Math.max(0, Math.min(top, max()))
      return top
    }
    Object.defineProperties(body, {
      scrollTop: {
        configurable: true,
        get: scrollTop,
        set: (value: number) => {
          top = value
          scrollTop()
        },
      },
      scrollHeight: { configurable: true, get: () => Math.max(200, content()) },
      clientHeight: { configurable: true, get: () => 200 },
    })
    body.getBoundingClientRect = () => new DOMRect(0, 100, width, 200)
    ;[...body.children].forEach((p, i) => {
      p.getBoundingClientRect = () =>
        new DOMRect(0, 100 + (i * content()) / 10 - scrollTop(), width, 0)
    })
    ;(body.firstElementChild as HTMLElement).focus()
    stop = fitToViewport(dialog)
    return {
      body,
      /** The reader scrolls with a finger. */
      scrollTo: (value: number) => {
        body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
        body.scrollTop = value
        body.dispatchEvent(new Event('scroll'))
      },
      turn: (to: number) => {
        width = to
        view.dispatchEvent(new Event('resize'))
      },
    }
  }

  it('keeps the top at the top', () => {
    const { body, turn } = sheet()
    turn(600)
    expect(body.scrollTop).toBe(0)
    turn(300)
    expect(body.scrollTop).toBe(0)
  })

  it('keeps the end at the end, on its side and upright again', () => {
    const { body, scrollTo, turn } = sheet()
    scrollTo(1e5)
    expect(body.scrollTop).toBe(800)
    turn(600)
    expect(body.scrollTop).toBe(300)
    turn(300)
    expect(body.scrollTop).toBe(800)
  })

  it("keeps the reader's share of the scroll in between, both ways", () => {
    const { body, scrollTo, turn } = sheet()
    scrollTo(400)
    turn(600)
    expect(body.scrollTop).toBe(150)
    turn(300)
    expect(body.scrollTop).toBe(400)
  })

  it('comes back to the place upright when the sheet does not scroll on its side', () => {
    // 350 px upright, 175 px on its side: all of it shows there.
    const { body, scrollTo, turn } = sheet(350)
    scrollTo(75)
    turn(600)
    expect(body.scrollTop).toBe(0)
    turn(300)
    expect(body.scrollTop).toBe(75)
  })

  it('takes no scroll for the place that the turn cut before the view reported it', () => {
    const { body, scrollTo, turn } = sheet()
    scrollTo(400)
    // Safari: the layout is on its side, the scroll is cut to its new end
    // and the scroll event comes, all before the resize of the view.
    width = 600
    expect(body.scrollTop).toBe(300)
    body.dispatchEvent(new Event('scroll'))
    turn(600)
    expect(body.scrollTop).toBe(150)
    turn(300)
    expect(body.scrollTop).toBe(400)
  })

  it('comes back to the end when the turn cut the scroll there first', () => {
    const { body, scrollTo, turn } = sheet()
    scrollTo(1e5)
    width = 600
    body.dispatchEvent(new Event('scroll'))
    turn(600)
    expect(body.scrollTop).toBe(300)
    turn(300)
    expect(body.scrollTop).toBe(800)
  })
})
