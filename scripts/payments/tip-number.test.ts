/**
 * The number a press carries, from the read, the page's own tips and a refusal
 * (lib/payments/tipNumber.ts).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { tipNumber } from '@/lib/payments/tipNumber'

const ME = 'user-a|session-1'
const n = (step: number, text = 'a'.repeat(16)) => `${text}:${step}`
/** Two steps of one tip: prepared and accepted. */
const step = (from: number) => ({ from: n(from), to: n(from + 1) })

beforeEach(() => tipNumber.keepOnly(null))

describe('the number at a press', () => {
  it('is the one that was read before the finger came down, and none before or in the same instant', () => {
    expect(tipNumber.at(ME, 1_000)).toBeNull()
    tipNumber.took(ME, n(1), 500)
    expect([499, 500, 501].map((at) => tipNumber.at(ME, at))).toEqual([
      null,
      null,
      n(1),
    ])
    // The same answer again is nothing new. The next number is.
    tipNumber.took(ME, n(1), 700)
    expect(tipNumber.at(ME, 600)).toBe(n(1))
    tipNumber.took(ME, n(5), 800)
    expect([600, 801].map((at) => tipNumber.at(ME, at))).toEqual([null, n(5)])
  })

  it('is not known while the read is not, and counts from its return', () => {
    tipNumber.took(ME, n(1), 0)
    tipNumber.took(ME, null, 100)
    expect(tipNumber.at(ME, 200)).toBeNull()
    tipNumber.took(ME, n(1), 300)
    expect(tipNumber.at(ME, 250)).toBeNull()
    expect(tipNumber.at(ME, 301)).toBe(n(1))
  })

  it('follows the tips of this page until the read has caught up', () => {
    tipNumber.took(ME, n(1), 0)
    tipNumber.stepped(ME, step(1), 100)
    tipNumber.stepped(ME, step(2), 200)
    expect(tipNumber.at(ME, 150)).toBeNull()
    expect(tipNumber.at(ME, 201)).toBe(n(3))
    // The read comes one step behind, then level: nothing changes.
    for (const at of [2, 3]) {
      tipNumber.took(ME, n(at), 300)
      expect(tipNumber.at(ME, 201)).toBe(n(3))
    }
  })

  it('does not follow over the step of somebody else', () => {
    tipNumber.took(ME, n(1), 0)
    tipNumber.stepped(ME, step(7), 100)
    expect(tipNumber.at(ME, 200)).toBe(n(1))
    tipNumber.took(ME, n(8), 300)
    expect(tipNumber.at(ME, 301)).toBe(n(8))
  })

  it('a refusal counts only while the read still shows the refused number', () => {
    tipNumber.took(ME, n(1), 0)
    tipNumber.refused(ME, n(1), n(4), 100)
    expect(tipNumber.at(ME, 100)).toBeNull()
    expect(tipNumber.at(ME, 101)).toBe(n(4))
    // A tip of this page goes on from there.
    tipNumber.stepped(ME, step(4), 200)
    expect(tipNumber.at(ME, 201)).toBe(n(5))
    tipNumber.took(ME, n(9), 300)
    expect(tipNumber.at(ME, 301)).toBe(n(9))
  })

  it('a refusal says nothing where the read does not show that number', () => {
    tipNumber.took(ME, n(5), 0)
    tipNumber.refused(ME, n(1), n(4), 100)
    expect(tipNumber.at(ME, 101)).toBe(n(5))
    // Nor where the press carried none, or the number was not the reason.
    tipNumber.refused(ME, null, n(4), 200)
    tipNumber.refused(ME, n(5), n(5), 200)
    expect(tipNumber.at(ME, 201)).toBe(n(5))
    // And a page that has read nothing learns none from it.
    tipNumber.took(ME, null, 300)
    expect(tipNumber.at(ME, 301)).toBeNull()
  })

  it('belongs to one session of one reader', () => {
    tipNumber.took(ME, n(1), 0)
    tipNumber.stepped(ME, step(1), 0)
    for (const other of ['user-a|session-2', 'user-b|session-1', null]) {
      expect(tipNumber.at(other, 100)).toBeNull()
      expect(tipNumber.text(other)).toBeNull()
      expect(tipNumber.after(other, n(1))).toBe(n(1))
    }
    tipNumber.keepOnly(ME)
    expect(tipNumber.at(ME, 100)).toBe(n(2))
    // Another one here, and back: nothing of the first time is left.
    tipNumber.took('user-b|session-1', n(6), 200)
    expect(tipNumber.at(ME, 300)).toBeNull()
    tipNumber.took(ME, n(1), 400)
    expect(tipNumber.at(ME, 500)).toBe(n(1))
    tipNumber.keepOnly(null)
    expect(tipNumber.at(ME, 500)).toBeNull()
  })
})

it('a waiting press moves with the steps of this page, as far as they join, and one with no number stays so', () => {
  tipNumber.stepped(ME, step(1), 0)
  tipNumber.stepped(ME, step(2), 0)
  tipNumber.stepped(ME, step(7), 0)
  expect([1, 2, 3, 7].map((at) => tipNumber.after(ME, n(at)))).toEqual(
    [3, 3, 3, 8].map((at) => n(at))
  )
  expect(tipNumber.after(ME, null)).toBeNull()
})

it('a new id begins with the text of the newest answer, whichever brought it', () => {
  const [old, next] = ['0'.repeat(16), 'b'.repeat(16)]
  expect(tipNumber.text(ME)).toBeNull()
  tipNumber.took(ME, n(0, old), 0)
  expect(tipNumber.text(ME)).toBe(old)
  tipNumber.refused(ME, null, n(1, next), 100)
  expect(tipNumber.text(ME)).toBe(next)
  // The read is drawn again as it was: that is no newer answer.
  tipNumber.took(ME, n(0, old), 200)
  expect(tipNumber.text(ME)).toBe(next)
  tipNumber.took(ME, null, 300)
  expect(tipNumber.text(ME)).toBe(next)
  const later = 'c'.repeat(16)
  tipNumber.stepped(ME, { from: n(1, next), to: n(2, later) }, 400)
  expect(tipNumber.text(ME)).toBe(later)
})
