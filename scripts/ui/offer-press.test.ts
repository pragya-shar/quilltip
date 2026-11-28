import { describe, expect, it } from 'vitest'

import {
  OFFER_PRESS_GRACE_MS,
  OFFER_PRESS_MAX_MS,
  createOfferPress,
  type OfferPress,
} from '../../components/articles/offerPress'

// The touch offer's press guard (#751): one owner, and it cannot stay on.

describe('the offer press guard', () => {
  it('is off until the offer is pressed', () => {
    expect(createOfferPress().active(0)).toBe(false)
  })

  it('holds while pressed, up to its maximum age', () => {
    const press = createOfferPress()
    press.begin(1000, 1)
    expect(press.active(1000)).toBe(true)
    expect(press.active(1000 + OFFER_PRESS_MAX_MS - 1)).toBe(true)
    expect(press.active(1000 + OFFER_PRESS_MAX_MS)).toBe(false)
  })

  it('holds for the grace after a release, then ends', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    press.end(100, 1)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS - 1)).toBe(true)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS)).toBe(false)
  })

  it('a release after the maximum still holds for the grace', () => {
    // A finger that rests on the offer longer than the maximum, then lifts:
    // the selection may empty on that release, and the click follows.
    const press = createOfferPress()
    press.begin(0, 1)
    expect(press.active(OFFER_PRESS_MAX_MS + 500)).toBe(false)
    press.end(OFFER_PRESS_MAX_MS + 500, 1)
    expect(press.active(OFFER_PRESS_MAX_MS + 500)).toBe(true)
    expect(
      press.active(OFFER_PRESS_MAX_MS + 500 + OFFER_PRESS_GRACE_MS - 1)
    ).toBe(true)
    expect(press.active(OFFER_PRESS_MAX_MS + 500 + OFFER_PRESS_GRACE_MS)).toBe(
      false
    )
  })

  it('a later release does not move the end the first release set', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    press.end(100, 1)
    press.end(400, 1)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS)).toBe(false)
  })

  it('a release with no press in course does nothing', () => {
    const press = createOfferPress()
    press.end(0, 1)
    press.begin(1000, 1)
    expect(press.active(1000 + OFFER_PRESS_GRACE_MS)).toBe(true)
  })

  it('a new press on the offer starts over', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    press.end(100, 1)
    press.begin(1000, 1)
    expect(press.active(1000 + OFFER_PRESS_GRACE_MS)).toBe(true)
  })

  it('only the pressing pointer ends the press', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    // A second finger lifts somewhere else: the press goes on.
    press.end(100, 2)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS)).toBe(true)
    // The pressing finger lifts: the grace starts.
    press.end(200, 1)
    expect(press.active(200 + OFFER_PRESS_GRACE_MS - 1)).toBe(true)
    expect(press.active(200 + OFFER_PRESS_GRACE_MS)).toBe(false)
  })

  it('a mouse press released off the offer ends it: the same pointer', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    press.end(300, 1)
    expect(press.active(300 + OFFER_PRESS_GRACE_MS)).toBe(false)
  })

  it('a press whose release never comes still ends by age', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    press.end(100, 7)
    expect(press.active(OFFER_PRESS_MAX_MS - 1)).toBe(true)
    expect(press.active(OFFER_PRESS_MAX_MS)).toBe(false)
  })

  it('the click or a new press in the article ends it at once', () => {
    const press = createOfferPress()
    press.begin(0, 1)
    press.reset()
    expect(press.active(1)).toBe(false)
  })
})

/** A small seeded generator (mulberry32), so a failing run can be replayed. */
function random(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * What the page can do to the guard. Leaks are events that never reach the
 * module: the offer unmounted mid-press, or a release off the offer that the
 * document heard but a button handler would not have.
 */
const STEPS = [
  'press offer',
  'release at document',
  'cancel at document',
  'other finger released',
  'release never heard',
  'offer unmounted',
  'click offer',
  'touch in article',
  'long press in article',
  'handle drag (no touch event)',
] as const
type Step = (typeof STEPS)[number]

function apply(press: OfferPress, step: Step, now: number) {
  switch (step) {
    case 'press offer':
      return press.begin(now, 1)
    case 'release at document':
    case 'cancel at document':
      return press.end(now, 1)
    case 'click offer':
    case 'touch in article':
    case 'long press in article':
      return press.reset()
    // These reach the module by no event at all.
    case 'release never heard':
    case 'offer unmounted':
    case 'handle drag (no touch event)':
      return
  }
}

describe('the offer press guard cannot stay on', () => {
  const runs = 5000
  it(`after any of ${runs} random sequences it is on only as the rules say, and ends by itself`, () => {
    for (let run = 0; run < runs; run++) {
      const seed = 0x701 * 1_000_003 + run
      const next = random(seed)
      const press = createOfferPress()
      // The rules, kept apart from the module: on only while a press with no
      // release is younger than the maximum, or within the grace after its
      // release, and never after a reset.
      let began: number | null = null
      let ended: number | null = null
      let now = next() * 10_000
      const steps: string[] = []
      const length = 1 + Math.floor(next() * 12)
      for (let i = 0; i < length; i++) {
        now += Math.floor(next() * 3000)
        const step = STEPS[Math.floor(next() * STEPS.length)]!
        steps.push(`${now} ${step}`)
        apply(press, step, now)
        if (step === 'press offer') {
          began = now
          ended = null
        } else if (
          step === 'release at document' ||
          step === 'cancel at document'
        ) {
          if (began !== null && ended === null) ended = now
        } else if (
          step === 'click offer' ||
          step === 'touch in article' ||
          step === 'long press in article'
        ) {
          began = null
          ended = null
        }
        const expected =
          began !== null &&
          (ended === null
            ? now - began < OFFER_PRESS_MAX_MS
            : now - ended < OFFER_PRESS_GRACE_MS)
        if (press.active(now) !== expected) {
          throw new Error(
            `seed ${seed}: active ${!expected} where the rules say ${expected}\n${steps.join('\n')}`
          )
        }
      }
      const label = `seed ${seed}\n${steps.join('\n')}`
      // With no further event, it ends by itself.
      const later = now + Math.max(OFFER_PRESS_MAX_MS, OFFER_PRESS_GRACE_MS)
      expect(press.active(later), label).toBe(false)
      // A new press in the article: off at once.
      apply(press, 'long press in article', now)
      expect(press.active(now), label).toBe(false)
    }
  })
})
