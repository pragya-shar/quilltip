// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  firstPress,
  pressNames,
  savePress,
  underNumber,
  wasAccepted,
  type FirstPress,
} from '@/components/newcomer/firstPress'
import { leftOfFirst, leftTips } from '@/lib/payments/leftTips'
import { tipNumber } from '@/lib/payments/tipNumber'

/**
 * How the press of a first tip names itself: in its gift ask, and in its save
 * (components/newcomer/firstPress.ts).
 */

const PAIR = 'reader-1|s1'
const TEXT = 'g'.repeat(16)
const LATER = 'h'.repeat(16)
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const ofNumber = (text: string) =>
  expect.stringMatching(new RegExp(`^${text}-${UUID}$`)) as unknown as string
const choice = {
  articleId: 'a1',
  amountCents: 100,
  highlight: { text: 'A gate.', startOffset: 10, endOffset: 17 },
}

/** The finger goes down now, after everything that stands so far. */
async function down() {
  await new Promise((resolve) => setTimeout(resolve, 3))
  return { steady: performance.now(), wall: Date.now() }
}
/** The page knows the reader's number. */
const known = (text = TEXT) => tipNumber.took(PAIR, `${text}:1`)
/** A run of this press ended with its tip not signed here. */
const leaves = (press: FirstPress) => leftTips.leave(PAIR, leftOfFirst(press))

const fresh = () => {
  localStorage.clear()
  leftTips.clear()
  tipNumber.keepOnly(null)
}
beforeEach(fresh)
afterEach(fresh)

describe('the press of a first tip', () => {
  it('on a page that knows no number, its id is the press itself', async () => {
    const press = firstPress(PAIR, choice, await down())
    expect(press).toMatchObject(choice)
    expect(press.requestId).toBe(`none-${press.press.id}`)
    expect(press.press.names).toEqual([])
    expect(press).not.toHaveProperty('replaces')
    expect(pressNames(press)).toEqual({ pressId: press.press.id })
  })

  it('on a page that knows the number, its id begins with it', async () => {
    known()
    const press = firstPress(PAIR, choice, await down())
    expect(press.requestId).toEqual(ofNumber(TEXT))
    expect(pressNames(press)).toEqual({ pressId: press.press.id })
  })

  it('goes on with the tip that an earlier run left: under its id, naming its first press', async () => {
    known()
    const one = firstPress(PAIR, choice, await down())
    leaves(one)
    const two = firstPress(PAIR, choice, await down())
    expect(two.requestId).toBe(one.requestId)
    expect(two.press.id).not.toBe(one.press.id)
    expect(two.press).toMatchObject({
      names: [one.press.id],
      first: one.press.id,
    })
    // As old as the request that it goes on with.
    expect(two.madeAt.wall).toBe(one.madeAt.wall)
    expect(pressNames(two)).toEqual({
      pressId: two.press.id,
      firstPressId: one.press.id,
    })
    leaves(two)
    const three = firstPress(PAIR, choice, await down())
    expect(three.press).toMatchObject({
      names: [two.press.id, one.press.id],
      first: one.press.id,
    })
  })

  it('brings both ids of that tip', async () => {
    known()
    const one = firstPress(PAIR, choice, await down())
    leaves({ ...one, replaces: 'an-older-id' })
    const two = firstPress(PAIR, choice, await down())
    expect(pressNames(two)).toEqual({
      pressId: two.press.id,
      firstPressId: one.press.id,
      replacesRequestId: 'an-older-id',
    })
  })

  it('of a request that an earlier release left, its oldest id stands for its first press', async () => {
    leftTips.leave(PAIR, {
      requestId: 'an-old-id',
      ...choice,
      madeAt: { steady: null, wall: Date.now() },
    })
    const press = firstPress(PAIR, choice, await down())
    expect(press.requestId).toBe('an-old-id')
    expect(pressNames(press)).toEqual({
      pressId: press.press.id,
      firstPressId: 'an-old-id',
    })
  })

  it('goes on with nothing that was left after its finger went down, or for another tip or reader', async () => {
    const at = await down()
    await down()
    leaves(firstPress(PAIR, choice, at))
    for (const [pair, chosen, moment] of [
      [PAIR, choice, at],
      [PAIR, { ...choice, amountCents: 300 }, await down()],
      ['reader-2|s1', choice, await down()],
      [null, choice, await down()],
    ] as const) {
      const press = firstPress(pair, chosen, moment)
      expect(press.press.names).toEqual([])
      expect(press.press).not.toHaveProperty('first')
    }
  })
})

describe('the press that saves its tip', () => {
  it('is like any first press where nothing was asked for before', async () => {
    known()
    const press = savePress(PAIR, choice, await down())
    expect(press.requestId).toEqual(ofNumber(TEXT))
    expect(pressNames(press)).toEqual({ pressId: press.press.id })
  })

  it.each([
    ['a number', true],
    ['no number', false],
  ])(
    'beside a tip that a gift ask left, it has an id of its own (%s)',
    async (_name, knows) => {
      if (knows) known()
      const asked = firstPress(PAIR, choice, await down())
      leaves(asked)
      const press = savePress(PAIR, choice, await down())
      expect(press.requestId).toEqual(
        knows ? ofNumber(TEXT) : `none-${press.press.id}`
      )
      expect(press.requestId).not.toBe(asked.requestId)
      expect(pressNames(press)).toEqual({
        pressId: press.press.id,
        firstPressId: asked.press.id,
        replacesRequestId: asked.requestId,
      })
    }
  )

  it('after one whose minutes went by unsigned: a press of its own that names that one', async () => {
    const one = savePress(PAIR, choice, await down())
    const two = savePress(PAIR, choice, await down(), one)
    expect(two.requestId).toBe(`none-${two.press.id}`)
    expect(two.press.id).not.toBe(one.press.id)
    expect(pressNames(two)).toEqual({
      pressId: two.press.id,
      firstPressId: one.press.id,
      replacesRequestId: one.requestId,
    })
    // And the first press stays the first one.
    const three = savePress(PAIR, choice, await down(), two)
    expect(pressNames(three)).toMatchObject({
      firstPressId: one.press.id,
      replacesRequestId: two.requestId,
    })
  })

  it('once more under the present number: the same press, naming the old id', async () => {
    known()
    const old = savePress(PAIR, choice, await down())
    const press = underNumber(PAIR, old, `${LATER}:4`)
    expect(press.requestId).toEqual(ofNumber(LATER))
    expect(press.press).toEqual(old.press)
    expect(pressNames(press)).toEqual({
      pressId: old.press.id,
      replacesRequestId: old.requestId,
    })
    // The next press begins with it as well.
    expect(tipNumber.text(PAIR)).toBe(LATER)
  })
})

describe('what a call says of the press', () => {
  it('nothing for a request of an earlier release', () => {
    expect(pressNames({})).toEqual({})
    expect(pressNames({ replaces: 'an-old-id' })).toEqual({})
  })
})

describe('a tip that the server had accepted before', () => {
  it('is left for no later press, under none of its ids or names', async () => {
    known()
    const one = firstPress(PAIR, choice, await down())
    leaves({ ...one, replaces: 'an-older-id' })
    const two = firstPress(PAIR, choice, await down())
    wasAccepted(PAIR, two, {
      accepted: true,
      requestId: 'the-accepted-id',
      receipt: { receiptId: 'r1' },
      revision: { from: `${TEXT}:1`, to: `${TEXT}:2` },
    })
    expect(leftTips.has(PAIR, one.requestId)).toBe(false)
    expect(leftTips.under(PAIR, 'an-older-id')).toBeNull()
    const three = firstPress(PAIR, choice, await down())
    expect(three.press.names).toEqual([])
    expect(three.requestId).not.toBe(one.requestId)
    // Its step is one that this page knows of.
    expect(tipNumber.after(PAIR, `${TEXT}:1`)).toBe(`${TEXT}:2`)
    // A run that ends now does not offer it again.
    leaves(two)
    expect(leftTips.has(PAIR, two.requestId)).toBe(false)
  })

  it.each(['requestId', 'replaces'] as const)(
    'also where another tab left it for a press of its own (%s)',
    async (field) => {
      known()
      const one = firstPress(PAIR, choice, await down())
      leaves(one)
      const two = firstPress(PAIR, choice, await down())
      expect(two.replaces ?? two.requestId).toBe(one.requestId)
      const press = {
        ...two,
        requestId: 'the-newest-id',
        replaces: 'the-other',
      }
      leftTips.clear()
      const { press: _, ...request } = press
      leftTips.leave(PAIR, {
        ...request,
        requestId: press[field],
        replaces: undefined,
        names: ['another-press'],
        first: 'another-press',
      })
      expect(leftTips.has(PAIR, press[field])).toBe(true)
      wasAccepted(PAIR, press, {
        accepted: true,
        requestId: 'the-accepted-id',
        receipt: { receiptId: 'r1' },
        revision: null,
      })
      expect(leftTips.has(PAIR, press[field])).toBe(false)
    }
  )
})
