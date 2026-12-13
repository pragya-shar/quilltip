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
  test('one tip names the article, more are counted', () => {
    expect(tipsToShow(pending(1), null)).toEqual({
      newestAt: 500,
      label: 'A reader tipped',
      title: '“A field of rye”',
    })
    expect(tipsToShow(pending(3), null)).toEqual({
      newestAt: 500,
      label: '3 new tips',
    })
    // The server counts among the newest 20.
    expect(tipsToShow(pending(20), null)?.label).toBe('20+ new tips')
  })

  test('it shows only for a tip later than the last one seen', () => {
    expect(tipsToShow(pending(3), 500)).toBeNull()
    expect(tipsToShow(pending(3), 900)).toBeNull()
    expect(tipsToShow(pending(3), 499)).not.toBeNull()
  })

  test('after the first look, tips seen and not thanked are not called new', () => {
    expect(tipsToShow(pending(3), 499)).toEqual({
      newestAt: 500,
      label: 'A reader tipped',
      title: '“A field of rye”',
    })
  })

  test('no answer is not "none"', () => {
    expect(tipsToShow(undefined, null)).toBeUndefined()
    expect(tipsToShow(null, null)).toBeNull()
  })
})

describe('the seen time on this device', () => {
  beforeEach(() => localStorage.clear())

  test('it only moves forward, and belongs to one account', () => {
    noteTipsSeen('writer1|s1', 500)
    noteTipsSeen('writer1|s2', 400)
    expect(tipsSeenAt('writer1|s3')).toBe(500)
    expect(tipsSeenAt('writer2|s1')).toBeNull()
    noteTipsSeen('writer2|s1', 100)
    expect(tipsSeenAt('writer2|s1')).toBe(100)
  })

  test('no account, no tip: nothing is kept', () => {
    noteTipsSeen(null, 500)
    noteTipsSeen('writer1|s1', undefined)
    expect(localStorage.getItem(TIPS_SEEN_KEY)).toBeNull()
    expect(tipsSeenAt(null)).toBeNull()
  })

  test('a stored value that is not ours reads as nothing seen', () => {
    for (const value of ['{not json', '7', '{"account":"writer1","at":"x"}']) {
      localStorage.setItem(TIPS_SEEN_KEY, value)
      expect(tipsSeenAt('writer1|s1')).toBeNull()
    }
  })

  test('Today hears of it at once in the same tab', () => {
    let heard = 0
    const stop = onTipsSeen(() => heard++)
    noteTipsSeen('writer1|s1', 500)
    expect(heard).toBe(1)
    stop()
    noteTipsSeen('writer1|s1', 600)
    expect(heard).toBe(1)
  })
})
