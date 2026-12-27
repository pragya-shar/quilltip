// @vitest-environment happy-dom
import { beforeEach, describe, expect, test } from 'vitest'
import { tipsToShow } from '../../components/today/tipsNotice'
import {
  noteTipsSeen,
  onTipsSeen,
  TIPS_SEEN_KEY,
  tipsSeenAt,
} from '../../components/today/tipsSeen'

const pending = (count: number, newestAt = 500) => ({
  count,
  newestAt,
  article: { title: 'A field of rye' },
})

describe('what the tips row says', () => {
  test('it names the newest tip’s article, however many have no thanks', () => {
    for (const count of [1, 3, 20])
      expect(tipsToShow(pending(count), null)).toEqual({
        title: 'A field of rye',
        passage: null,
      })
  })

  test('it has the words the tip was for, when the server says them', () => {
    const passage = 'The rye stood as high as the horse.'
    expect(tipsToShow({ ...pending(1), passage }, null)).toEqual({
      title: 'A field of rye',
      passage,
    })
    expect(tipsToShow({ ...pending(1), passage: null }, null)).toHaveProperty(
      'passage',
      null
    )
  })

  test('it shows only for a tip later than the last one seen', () => {
    expect(tipsToShow(pending(3), 500)).toBeNull()
    expect(tipsToShow(pending(3), 900)).toBeNull()
    expect(tipsToShow(pending(3), 499)).not.toBeNull()
  })

  test('no answer is not "none"', () => {
    expect(tipsToShow(undefined, null)).toBeUndefined()
    expect(tipsToShow(null, null)).toBeNull()
  })
})

describe('the seen time on this device', () => {
  beforeEach(() => localStorage.clear())

  test('it only moves forward, and each account has its own', () => {
    noteTipsSeen('writer1', 500)
    noteTipsSeen('writer1', 400)
    expect(tipsSeenAt('writer1')).toBe(500)
    expect(tipsSeenAt('writer2')).toBeNull()
    noteTipsSeen('writer2', 100)
    expect(tipsSeenAt('writer2')).toBe(100)
    expect(tipsSeenAt('writer1')).toBe(500)
    expect(tipsSeenAt(null)).toBeNull()
    expect(tipsSeenAt(undefined)).toBeNull()
  })

  test('five accounts are kept, and the one written longest ago goes', () => {
    for (const n of [1, 2, 3, 4, 5]) noteTipsSeen(`writer${n}`, n)
    noteTipsSeen('writer1', 10)
    noteTipsSeen('writer6', 6)
    expect(tipsSeenAt('writer2')).toBeNull()
    expect([1, 3, 4, 5, 6].map((n) => tipsSeenAt(`writer${n}`))).toEqual([
      10, 3, 4, 5, 6,
    ])
  })

  test('the one record kept before is taken over, once', () => {
    localStorage.setItem(TIPS_SEEN_KEY, '{"account":"writer1","at":500}')
    expect(tipsSeenAt('writer1')).toBe(500)
    expect(JSON.parse(localStorage.getItem(TIPS_SEEN_KEY)!)).toEqual({
      writer1: 500,
    })
    noteTipsSeen('writer2', 100)
    expect(tipsSeenAt('writer1')).toBe(500)
  })

  test('a stored value that is not ours reads as nothing seen', () => {
    for (const value of ['{not json', '7', '{"account":"writer1","at":"x"}']) {
      localStorage.setItem(TIPS_SEEN_KEY, value)
      expect(tipsSeenAt('writer1')).toBeNull()
      noteTipsSeen('writer1', 5)
      expect(tipsSeenAt('writer1')).toBe(5)
    }
  })

  test('Today hears of it when another tab saw them', () => {
    const told: (number | null)[] = []
    const stop = onTipsSeen(() => told.push(tipsSeenAt('writer1')))
    localStorage.setItem(TIPS_SEEN_KEY, '{"writer1":700}')
    const event = () =>
      window.dispatchEvent(new StorageEvent('storage', { key: TIPS_SEEN_KEY }))
    event()
    expect(told).toEqual([700])
    stop()
    event()
    expect(told).toEqual([700])
  })

  test('Today hears of it at once in the same tab', () => {
    let heard = 0
    const stop = onTipsSeen(() => heard++)
    noteTipsSeen('writer1', 500)
    expect(heard).toBe(1)
    stop()
    noteTipsSeen('writer1', 600)
    expect(heard).toBe(1)
  })
})
