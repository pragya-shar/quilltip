// @vitest-environment happy-dom
// A hold that ends before the line motion's code has loaded draws nothing
// once it loads: no band is left on the line.
import { describe, expect, it } from 'vitest'
import { holdBandIn } from '@/components/read/bandHold'

const LINE = 'You cannot write a person next to a tap at a gate.'
const BEFORE = 'I have tried to keep a ledger like hers. '
const span = {
  startOffset: BEFORE.length,
  endOffset: BEFORE.length + LINE.length,
}

describe('a hold ended before the motion loads', () => {
  for (const end of ['release', 'flood'] as const)
    it(`${end} first: the motion arrives later and draws no band`, async () => {
      const root = document.createElement('div')
      root.className = 'qt-prose'
      root.innerHTML = `<p>${BEFORE}<mark class="qt-mark" data-state="chosen">${LINE}</mark> After.</p>`
      document.body.append(root)
      let arrive!: (m: typeof import('@/system/lineMotion')) => void
      const load = () =>
        new Promise<typeof import('@/system/lineMotion')>((done) => {
          arrive = done
        })
      const hold = holdBandIn(root, span, { load })!
      expect(hold).not.toBeNull()
      hold[end]()
      arrive(await import('@/system/lineMotion'))
      await new Promise((done) => setTimeout(done, 0))
      expect(root.querySelector('.qt-line-motion')).toBeNull()
      root.remove()
    })
})
