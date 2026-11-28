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
    press.begin(1000)
    expect(press.active(1000)).toBe(true)
    expect(press.active(1000 + OFFER_PRESS_MAX_MS - 1)).toBe(true)
    expect(press.active(1000 + OFFER_PRESS_MAX_MS)).toBe(false)
  })

  it('holds for the grace after a release, then ends', () => {
    const press = createOfferPress()
    press.begin(0)
    press.end(100)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS - 1)).toBe(true)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS)).toBe(false)
  })

  it('a later release does not move the end the first release set', () => {
    const press = createOfferPress()
    press.begin(0)
    press.end(100)
    press.end(400)
    expect(press.active(100 + OFFER_PRESS_GRACE_MS)).toBe(false)
  })

  it('a release with no press in course does nothing', () => {
    const press = createOfferPress()
    press.end(0)
    press.begin(1000)
    expect(press.active(1000 + OFFER_PRESS_GRACE_MS)).toBe(true)
  })

  it('a new press on the offer starts over', () => {
    const press = createOfferPress()
    press.begin(0)
    press.end(100)
    press.begin(1000)
    expect(press.active(1000 + OFFER_PRESS_GRACE_MS)).toBe(true)
  })

  it('the click or a new press in the article ends it at once', () => {
    const press = createOfferPress()
    press.begin(0)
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
      return press.begin(now)
    case 'release at document':
    case 'cancel at document':
      return press.end(now)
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
  it(`after any of ${runs} random sequences, age or a new article press ends it`, () => {
    for (let run = 0; run < runs; run++) {
      const seed = 0x701 * 1_000_003 + run
      const next = random(seed)
      const press = createOfferPress()
      let now = next() * 10_000
      let lastBegin: number | null = null
      const steps: string[] = []
      const length = 1 + Math.floor(next() * 12)
      for (let i = 0; i < length; i++) {
        now += Math.floor(next() * 3000)
        const step = STEPS[Math.floor(next() * STEPS.length)]!
        steps.push(`${now} ${step}`)
        apply(press, step, now)
        if (step === 'press offer') lastBegin = now
        // Never on longer than its maximum after the press that set it.
        if (lastBegin !== null && now - lastBegin >= OFFER_PRESS_MAX_MS) {
          if (press.active(now)) {
            throw new Error(
              `seed ${seed}: on past its maximum\n${steps.join('\n')}`
            )
          }
        }
      }
      const label = `seed ${seed}\n${steps.join('\n')}`
      // The maximum passes: off, whatever came before.
      expect(press.active(now + OFFER_PRESS_MAX_MS), label).toBe(false)
      // A new press in the article: off at once.
      const other = createOfferPress()
      let t = 0
      for (const line of steps) {
        const [at, ...rest] = line.split(' ')
        t = Number(at)
        apply(other, rest.join(' ') as Step, t)
      }
      apply(other, 'long press in article', t)
      expect(other.active(t), label).toBe(false)
    }
  })
})
