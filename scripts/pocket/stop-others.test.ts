/**
 * Quick tips off on the reader's other devices (lib/pocket/stopOthers.ts):
 * what a press, its answer and the balance's own list make of each other,
 * and what is said. "Off" only when no other device can tip.
 */
import { describe, expect, it } from 'vitest'
import {
  STOP_BUSY,
  STOP_DONE,
  STOP_LABEL,
  STOP_LINE,
  STOP_SAID,
  STOP_WHY,
  STOP_START,
  stillLive,
  stopNext,
  stopView,
  type StopEvent,
} from '@/lib/pocket/stopOthers'

const after = (...events: StopEvent[]) => events.reduce(stopNext, STOP_START)
const read = (...live: number[]): StopEvent => ({ type: 'read', live })
const press: StopEvent = { type: 'press' }
const answer = (
  stopped: number[],
  why: 'refused' | 'no-answer' | null = null
): StopEvent => ({ type: 'answer', answer: { stopped, why } })

describe('what is drawn', () => {
  it('nothing until another device is seen', () => {
    expect(stopView(STOP_START, [])).toBeNull()
    expect(stopView(after(read()), [])).toBeNull()
    expect(stopView(after(read(3)), [3])).toEqual({
      on: true,
      busy: false,
      line: null,
    })
  })

  it('busy while asked, with nothing said yet', () => {
    expect(stopView(after(read(3), press), [3])).toEqual({
      on: true,
      busy: true,
      line: null,
    })
  })

  it('every key stopped is off at once, before the balance shows it', () => {
    const state = after(read(3, 5), press, answer([3, 5]))
    const off = { on: false, busy: false, line: STOP_DONE }
    expect(stopView(state, [3, 5])).toEqual(off)
    expect(stopView(state, [])).toEqual(off)
  })

  it('some keys refused: the press stays, for those keys only', () => {
    const state = after(read(3, 5), press, answer([3], 'refused'))
    expect(stopView(state, [3, 5])).toEqual({
      on: true,
      busy: false,
      line: STOP_SAID.refused,
    })
    expect(stillLive(state, [3, 5])).toEqual([5])
  })

  it('no answer, then the balance shows it off: off, and no old doubt', () => {
    const lost = after(read(3), press, answer([], 'no-answer'))
    expect(stopView(lost, [3])?.line).toBe(STOP_SAID['no-answer'])
    const caughtUp = stopNext(lost, read())
    expect(stopView(caughtUp, [])?.line).toBe(STOP_DONE)
    // Another device later is a new matter: no line about the old press.
    expect(stopView(stopNext(caughtUp, read(9)), [9])).toEqual({
      on: true,
      busy: false,
      line: null,
    })
  })

  it('a key made after the stop brings the press back', () => {
    const state = after(read(3), press, answer([3]), read(3, 7))
    expect(stopView(state, [3, 7])).toEqual({
      on: true,
      busy: false,
      line: null,
    })
    expect(stillLive(state, [3, 7])).toEqual([7])
  })

  it('devices that end by themselves are said to be off, not left unsaid', () => {
    expect(stopView(after(read(3), read()), [])?.line).toBe(STOP_DONE)
  })
})

describe('one press', () => {
  it('a second press while busy, and an answer to no press, change nothing', () => {
    const busy = after(read(3), press)
    expect(stopNext(busy, press)).toBe(busy)
    const idle = after(read(3))
    expect(stopNext(idle, answer([3]))).toBe(idle)
  })

  it('a press takes back what the last one said', () => {
    const again = after(read(3), press, answer([], 'refused'), press)
    expect(again.why).toBeNull()
  })

  it('a balance that shows the keys off while asked does not answer for the server', () => {
    const state = after(read(3), press, read())
    expect(stopView(state, [])).toEqual({ on: true, busy: true, line: null })
    expect(stopView(stopNext(state, answer([3])), [])?.line).toBe(STOP_DONE)
  })
})

describe('the words', () => {
  it('name no wallet, no number of devices, and no refused device', () => {
    const all = [
      STOP_LINE,
      STOP_WHY,
      STOP_LABEL,
      STOP_BUSY,
      STOP_DONE,
      ...Object.values(STOP_SAID),
    ].join(' ')
    expect(all).not.toMatch(/wallet|network|stellar|\d|forever/i)
    // The devices stay signed in, a tip that lands later was sent before
    // the press, and a sign-in there lets it tip again.
    expect(STOP_DONE).toContain('They stay signed in')
    expect(STOP_DONE).toContain('tips already sent still go through')
    expect(STOP_WHY).toContain('sign in on it with your passkey')
  })

  it('no answer never says that other devices can tip, or that they cannot', () => {
    expect(STOP_SAID['no-answer']).toContain('may still be able to tip')
  })
})
