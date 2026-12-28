// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { followTwin } from '@/components/read/followTwin'

// The tip bar draws its control twice, and the session marker on <html> shows
// one of the two. When the page turns from signed out to signed in, the copy
// that had the focus is hidden, and the browser gives the focus to none.

let slot: HTMLElement
let stop: () => void

const drawn = (el: HTMLElement) => {
  vi.spyOn(el, 'getClientRects').mockImplementation(
    () => (el.closest('[hidden]') ? [] : [{}]) as unknown as DOMRectList
  )
  return el
}
const button = (words: string, main = true) => {
  const el = document.createElement('button')
  el.textContent = words
  if (main) el.dataset.focusMain = ''
  return drawn(el)
}
/** The two copies' places: the first is shown. */
const places = () => [...slot.children] as HTMLElement[]
const draw = (...controls: (HTMLElement | null)[]) => {
  slot.replaceChildren(
    ...controls.map((control, at) => {
      const place = document.createElement('div')
      place.hidden = at > 0
      if (control) place.append(control)
      return place
    })
  )
  const stops = places().map(followTwin)
  stop = () => stops.forEach((end) => end())
}
/** The marker changes: the other copy is shown, and the browser takes the
 * focus from the hidden one. */
const swap = () => {
  const had = document.activeElement
  for (const place of places()) place.hidden = !place.hidden
  if (had instanceof HTMLElement && had.closest('[hidden]')) had.blur()
}
const settled = () => vi.advanceTimersByTime(10)
const press = (type: string, on: Element) =>
  on.dispatchEvent(new Event(type, { bubbles: true }))
/** What has the focus: a control by its words, or the page. */
const focused = () =>
  document.activeElement === document.body
    ? 'the page'
    : document.activeElement?.textContent

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  slot = document.createElement('div')
  slot.dataset.focusSlot = ''
  document.body.append(slot)
})
afterEach(() => {
  stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('a focused control that is hidden while its twin is shown', () => {
  it('gives the focus to the twin', () => {
    const [first, twin] = [button('Sending $1'), button('Sending $1')]
    draw(first, twin)
    first.focus()
    swap()
    settled()
    expect(document.activeElement).toBe(twin)
    // And back again.
    swap()
    settled()
    expect(document.activeElement).toBe(first)
  })

  it('gives it nothing when it did not have the focus', () => {
    draw(button('Sending $1'), button('Sending $1'))
    swap()
    settled()
    expect(focused()).toBe('the page')
  })

  it.each<[string, () => HTMLElement | null]>([
    ['there is none', () => null],
    ['it has other words', () => button('Tip $1')],
    ['it is another control', () => button('Sending $1', false)],
    [
      'it takes no press',
      () => {
        const off = button('Sending $1') as HTMLButtonElement
        off.disabled = true
        return off
      },
    ],
  ])('leaves the focus with none when %s', (_name, other) => {
    const first = button('Sending $1')
    draw(first, other())
    first.focus()
    swap()
    settled()
    expect(focused()).toBe('the page')
  })

  it('leaves the focus with none when the twin is hidden too', () => {
    const first = button('Sending $1')
    draw(first, button('Sending $1'))
    first.focus()
    slot.hidden = true
    first.blur()
    settled()
    expect(focused()).toBe('the page')
  })

  it.each(['pointerup', 'pointercancel'])(
    'moves nothing under a press, and moves again after its %s',
    (end) => {
      const [first, twin] = [button('Sending $1'), button('Sending $1')]
      draw(first, twin)
      first.focus()
      press('pointerdown', first)
      swap()
      settled()
      expect(focused()).toBe('the page')
      press(end, first)
      settled()
      expect(focused()).toBe('the page')
      twin.focus()
      swap()
      settled()
      expect(document.activeElement).toBe(first)
    }
  )

  it('moves nothing when a press comes before the twin has the focus', () => {
    const first = button('Sending $1')
    draw(first, button('Sending $1'))
    first.focus()
    swap()
    press('pointerdown', document.body)
    press('pointerup', document.body)
    settled()
    expect(focused()).toBe('the page')
  })

  it('takes back no focus that the reader moved', () => {
    const [first, elsewhere] = [button('Sending $1'), button('A link')]
    draw(first, button('Sending $1'))
    document.body.append(elsewhere)
    first.focus()
    elsewhere.focus()
    swap()
    settled()
    expect(focused()).toBe('A link')
  })

  it('takes no focus back from an embedded page, which sends no event', () => {
    const [first, twin] = [button('Sending $1'), button('Sending $1')]
    draw(first, twin)
    const embedded = document.createElement('iframe')
    document.body.append(embedded)
    first.focus()
    swap()
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(embedded)
    const taken = vi.spyOn(twin, 'focus')
    settled()
    expect(taken).not.toHaveBeenCalled()
  })

  it('moves nothing when the control loses the focus and is still shown', () => {
    const first = button('Sending $1')
    draw(first, button('Sending $1'))
    // Even with both copies shown.
    places()[1]!.hidden = false
    first.focus()
    first.blur()
    settled()
    expect(focused()).toBe('the page')
  })

  it('leaves a control that is gone to the slot itself', () => {
    const [first, twin] = [button('Sending $1'), button('Sending $1')]
    draw(first, twin)
    first.focus()
    swap()
    first.remove()
    settled()
    expect(focused()).toBe('the page')
  })

  it('moves nothing when it is stopped before the twin has the focus', () => {
    const [first, twin] = [button('Sending $1'), button('Sending $1')]
    draw(first, twin)
    first.focus()
    swap()
    stop()
    settled()
    expect(focused()).toBe('the page')
  })

  it('moves nothing once it is stopped', () => {
    const first = button('Sending $1')
    draw(first, button('Sending $1'))
    first.focus()
    stop()
    swap()
    settled()
    expect(focused()).toBe('the page')
  })
})
