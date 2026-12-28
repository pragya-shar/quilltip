// @vitest-environment happy-dom
// The moment after a note leaves the tip bar: a tap follows no link of the
// bar, which can come to where Keep reading was.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdTips } from '@/components/read/holdTips'
import { SELF_CLOSE_HOLD_MS } from '@/system/pressGuard'

const followed: string[] = []
beforeEach(() => {
  vi.useFakeTimers()
  followed.length = 0
  document.body.innerHTML = `
    <a id="away" href="/away">Away</a>
    <div class="qt-read__dock">
      <button id="keep">Keep</button>
      <a id="terms" href="/terms"><span id="word">Terms</span></a>
    </div>`
  for (const id of ['away', 'keep', 'terms'])
    document.getElementById(id)!.addEventListener('click', (event) => {
      if (!event.defaultPrevented) followed.push(id)
      event.preventDefault()
    })
})
afterEach(() => vi.useRealTimers())

/** `detail` 1: a tap or a click. 0: a key. */
const click = (id: string, detail = 1) =>
  document
    .getElementById(id)!
    .dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, detail })
    )
const hold = () => holdTips(document.getElementById('keep'))

it('a tap on a link of the bar is not followed until the moment is over', () => {
  hold()
  click('word')
  vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1)
  click('terms')
  expect(followed).toEqual([])
  vi.advanceTimersByTime(1)
  click('terms')
  expect(followed).toEqual(['terms'])
})

it('a second note that leaves starts the moment again', () => {
  hold()
  vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1)
  hold()
  vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS - 1)
  click('terms')
  expect(followed).toEqual([])
})

it('a key on the link, another control of the bar and a link outside it work', () => {
  hold()
  click('terms', 0)
  click('keep')
  click('away')
  expect(followed).toEqual(['terms', 'keep', 'away'])
})

it('with no note that left, a tap on a link is followed at once', () => {
  click('terms')
  expect(followed).toEqual(['terms'])
})

it('a tap made in that moment is not followed when the page handles it later', () => {
  const late = (made: number) => {
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      detail: 1,
    })
    Object.defineProperty(event, 'timeStamp', { value: made })
    document.getElementById('terms')!.dispatchEvent(event)
  }
  vi.advanceTimersByTime(50)
  const from = performance.now()
  hold()
  vi.advanceTimersByTime(SELF_CLOSE_HOLD_MS + 700)
  late(from + 100)
  expect(followed).toEqual([])
  late(from + SELF_CLOSE_HOLD_MS)
  expect(followed).toEqual(['terms'])
})
