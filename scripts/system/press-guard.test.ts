// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PRESS_HOLD_MS,
  clickPasses,
  isPointerClick,
  holdPresses,
  noteModalOpened,
  pressedAt,
  pressesHeld,
  resetPresses,
} from '@/system/pressGuard'

afterEach(() => {
  vi.restoreAllMocks()
  resetPresses()
})

const at = (ms: number) => vi.spyOn(performance, 'now').mockReturnValue(ms)

describe('the press hold', () => {
  it('holds every pointer click on the page for 400 ms after a close', () => {
    const page = document.createElement('button')
    at(1000)
    holdPresses()
    expect(clickPasses(page, 1000, true)).toBe(false)
    expect(clickPasses(page, 1000 + PRESS_HOLD_MS - 1, true)).toBe(false)
    expect(clickPasses(page, 1000 + PRESS_HOLD_MS, true)).toBe(true)
    expect(pressesHeld()).toBe(true)
  })

  it('always lets a keyboard or assistive click through', () => {
    const page = document.createElement('button')
    at(1000)
    holdPresses()
    expect(clickPasses(page, 1001, false)).toBe(true)
  })

  it('lets through only a modal opened after the close', () => {
    const before = document.createElement('dialog')
    const after = document.createElement('dialog')
    const inBefore = before.appendChild(document.createElement('button'))
    const inAfter = after.appendChild(document.createElement('button'))
    at(900)
    noteModalOpened(before) // the lower sheet, open under the one that closed
    at(1000)
    holdPresses()
    at(1050)
    noteModalOpened(after)
    expect(clickPasses(inBefore, 1060, true)).toBe(false)
    expect(clickPasses(inAfter, 1060, true)).toBe(true)
  })

  it('extends with each close, and the exception moves with it', () => {
    const page = document.createElement('button')
    const b = document.createElement('dialog')
    const inB = b.appendChild(document.createElement('button'))
    at(1000)
    holdPresses()
    at(1100)
    noteModalOpened(b)
    at(1300)
    holdPresses() // a second close, 300 ms later
    expect(clickPasses(page, 1650, true)).toBe(false)
    expect(clickPasses(inB, 1650, true)).toBe(false) // opened before the second
    expect(clickPasses(page, 1700, true)).toBe(true)
  })
})

describe('a pointer click', () => {
  it('is one with a pointer type or a click count', () => {
    const t = document.createElement('button')
    expect(
      isPointerClick({ target: t, detail: 0, pointerType: 'touch' }, 0)
    ).toBe(true)
    expect(isPointerClick({ target: t, detail: 1, pointerType: '' }, 0)).toBe(
      true
    )
    expect(isPointerClick({ target: t, detail: 1 }, 0)).toBe(true)
  })

  it('is one with no count when a pointer went down on it just before', () => {
    const t = document.createElement('button')
    document.body.appendChild(t)
    at(1000)
    holdPresses() // installs the pointer listener
    t.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(
      isPointerClick({ target: t, detail: 0, pointerType: '' }, 1200)
    ).toBe(true)
    expect(
      isPointerClick({ target: t, detail: 0, pointerType: '' }, 2300)
    ).toBe(false)
    t.remove()
  })

  describe('a tap, then the keyboard', () => {
    // Taps that carry no click count (an engine that sends `detail` 0).
    const down = (el: Element) =>
      el.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const key = (el: Element, k: string, options: KeyboardEventInit = {}) =>
      el.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, ...options })
      )
    const noCount = (el: Element, ms: number) =>
      isPointerClick({ target: el, detail: 0, pointerType: '' }, ms)
    let a: HTMLButtonElement
    let b: HTMLButtonElement
    beforeEach(() => {
      a = document.createElement('button')
      b = document.createElement('button')
      document.body.append(a, b)
      at(1000)
      holdPresses() // installs the listeners; the hold runs to 1400
    })
    afterEach(() => {
      a.remove()
      b.remove()
    })

    it('Space or Enter on the tapped control within a second is the keyboard’s', () => {
      down(a)
      key(a, ' ')
      expect(noCount(a, 1100)).toBe(false)
      expect(clickPasses(a, 1100, noCount(a, 1100))).toBe(true)
      down(a)
      key(a, 'Enter')
      expect(noCount(a, 1150)).toBe(false)
    })

    it('a tap after the key is a tap again', () => {
      key(a, ' ')
      down(a)
      expect(noCount(a, 1100)).toBe(true)
      expect(clickPasses(a, 1100, true)).toBe(false)
    })

    it('a key on one control, then a tap on another, holds the tap', () => {
      key(a, 'Enter')
      down(b)
      expect(noCount(b, 1100)).toBe(true)
      expect(clickPasses(b, 1100, noCount(b, 1100))).toBe(false)
    })

    it('a key a script handled still makes the click that follows the keyboard’s', () => {
      down(a)
      a.addEventListener('keydown', (event) => event.preventDefault(), {
        once: true,
      })
      key(a, ' ', { cancelable: true })
      // The script then clicks the control itself (a count of 0).
      expect(noCount(a, 1100)).toBe(false)
    })

    it('Space held down and repeating is the keyboard’s throughout', () => {
      down(a)
      key(a, ' ')
      key(a, ' ', { repeat: true })
      key(a, ' ', { repeat: true })
      expect(noCount(a, 1300)).toBe(false)
    })

    it('another key is not a press: the tap stays a tap', () => {
      down(a)
      key(a, 'Tab')
      key(a, 'a')
      expect(noCount(a, 1100)).toBe(true)
    })
  })

  it('is not one from the keyboard or an assistive technology', () => {
    const t = document.createElement('button')
    expect(isPointerClick({ target: t, detail: 0, pointerType: '' }, 0)).toBe(
      false
    )
    expect(isPointerClick({ target: t, detail: 0 }, 0)).toBe(false)
  })
})

describe('a sheet that closes by itself', () => {
  it('holds keyboard and assistive clicks for its own time too', () => {
    const page = document.createElement('button')
    at(1000)
    holdPresses(1000, { keyboard: true })
    expect(clickPasses(page, 1500, false)).toBe(false)
    expect(clickPasses(page, 1999, true)).toBe(false)
    expect(clickPasses(page, 2000, false)).toBe(true)
    expect(clickPasses(page, 2000, true)).toBe(true)
  })

  it('an ordinary close inside it does not end its keyboard hold early', () => {
    const page = document.createElement('button')
    at(1000)
    holdPresses(1000, { keyboard: true })
    at(1500)
    holdPresses()
    expect(clickPasses(page, 1950, false)).toBe(false)
    expect(clickPasses(page, 2000, false)).toBe(true)
  })
})

describe('a busy page', () => {
  /** Made at `made`, handled at `handled`. */
  const click = (made: number, handled: number, detail = 1) => {
    at(handled)
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail,
    })
    Object.defineProperty(event, 'timeStamp', { value: made })
    let pressed = false
    const onClick = () => (pressed = true)
    document.body.addEventListener('click', onClick)
    document.body.dispatchEvent(event)
    document.body.removeEventListener('click', onClick)
    return pressed
  }
  const closedAt = (ms: number, ...hold: Parameters<typeof holdPresses>) => {
    at(ms)
    holdPresses(...hold)
  }

  it('a press made during the hold does nothing, however late it is handled', () => {
    closedAt(1000)
    expect(click(1100, 1101)).toBe(false)
    expect(click(1100, 1750)).toBe(false)
    expect(click(1399, 5000)).toBe(false)
  })

  it('nor does one made before the modal closed', () => {
    closedAt(1000)
    expect(click(950, 1750)).toBe(false)
  })

  it('a press made after the hold works, at once or late', () => {
    closedAt(1000)
    expect(click(1400, 1400)).toBe(true)
    expect(click(1500, 1501)).toBe(true)
    expect(click(1500, 2900)).toBe(true)
  })

  it('a key works, but not under a sheet that closed by itself', () => {
    closedAt(1000)
    expect(click(1100, 1101, 0)).toBe(true)
    closedAt(2000, 1000, { keyboard: true })
    expect(click(2100, 3500, 0)).toBe(false)
    expect(click(3000, 3500, 0)).toBe(true)
  })

  it('a time no press can have is not used: the clock is', () => {
    at(9000)
    // None, not a number, later than now, and from a clock that drifted.
    for (const timeStamp of [0, -5, NaN, Infinity, 9001, 1.7e12, 3999])
      expect(pressedAt({ timeStamp })).toBe(9000)
    expect(pressedAt({ timeStamp: 8300 })).toBe(8300)
    expect(pressedAt({ timeStamp: 4000 })).toBe(4000)
    // So a clock that stood still for minutes makes no press do nothing.
    closedAt(600_000)
    expect(click(120_000, 600_100)).toBe(false)
    expect(click(120_300, 600_400)).toBe(true)
  })

  it('a tap with no count is still one when both its events come late', () => {
    const t = document.createElement('button')
    document.body.append(t)
    closedAt(1000)
    at(3000)
    const down = new Event('pointerdown', { bubbles: true })
    Object.defineProperty(down, 'timeStamp', { value: 1050 })
    t.dispatchEvent(down)
    const tap = { target: t, detail: 0, pointerType: '' }
    expect(isPointerClick(tap, pressedAt({ timeStamp: 1120 }))).toBe(true)
    t.remove()
  })
})
