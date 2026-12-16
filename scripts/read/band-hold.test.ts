// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { holdBandIn, loadMotion, marksOver } from '@/components/read/bandHold'

let root: HTMLElement

const LINE = 'You cannot write a person next to a tap at a gate.'
const BEFORE = 'I have tried to keep a ledger like hers. '

function paint() {
  root.innerHTML = `<p>${BEFORE}<mark class="qt-mark" data-state="chosen">${LINE}</mark> After.</p>`
}
/** As the painter redraws: the mark is unwrapped and drawn again. */
function repaint(state: string) {
  const old = root.querySelector('mark')!
  const mark = document.createElement('mark')
  mark.className = 'qt-mark'
  mark.dataset.state = state
  mark.textContent = old.textContent
  old.replaceWith(mark)
}
const span = {
  startOffset: BEFORE.length,
  endOffset: BEFORE.length + LINE.length,
}
const layer = () => root.querySelector('.qt-line-motion')
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms))

beforeEach(async () => {
  await loadMotion()
  root = document.createElement('div')
  root.className = 'qt-prose'
  document.body.append(root)
  paint()
})
afterEach(() => root.remove())

describe('holdBandIn', () => {
  it('finds the mark over the span, and none elsewhere', () => {
    expect(marksOver(root, span)).toHaveLength(1)
    expect(marksOver(root, { startOffset: 0, endOffset: 5 })).toHaveLength(0)
  })

  it('is null when the span has no mark drawn', () => {
    expect(holdBandIn(root, { startOffset: 0, endOffset: 5 })).toBeNull()
  })

  it('draws the band at once, outside the text, and release lifts it', async () => {
    const text = root.textContent
    const hold = holdBandIn(root, span, { ms: 4000 })!
    expect(layer()).not.toBeNull()
    expect(layer()!.getAttribute('aria-hidden')).toBe('true')
    expect(layer()!.hasAttribute('data-read-skip')).toBe(true)
    // The band adds no text: offsets and copy stay the same.
    expect(root.textContent).toBe(text)
    hold.release()
    await tick(400)
    expect(layer()).toBeNull()
    // Twice, and a flood after it, are harmless.
    hold.release()
    hold.flood()
    expect(layer()).toBeNull()
  })

  it('a flood raises the band, then leaves it to the line', async () => {
    const hold = holdBandIn(root, span)!
    hold.flood()
    expect(layer()!.hasAttribute('data-flood')).toBe(true)
    // A release during the flood ends it at once; nothing is left behind.
    await tick(600)
    expect(layer()).toBeNull()
    hold.release()
  })

  it('follows the line when the painter redraws its marks', async () => {
    const hold = holdBandIn(root, span)!
    const first = layer()
    repaint('chosen')
    await tick()
    // One band, redrawn under the new mark.
    expect(root.querySelectorAll('.qt-line-motion')).toHaveLength(1)
    expect(layer()).not.toBe(first)
    hold.release()
    await tick(400)
    expect(layer()).toBeNull()
  })

  it('keeps the flooding band when the line is redrawn as tipped', async () => {
    const hold = holdBandIn(root, span)!
    hold.flood()
    const flooding = layer()
    repaint('mine')
    await tick()
    expect(layer()).toBe(flooding)
    hold.release()
  })
})
