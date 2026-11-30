import { describe, expect, it } from 'vitest'
import { deskTipsWords } from '../../lib/drafts/deskTips'

describe('a published row’s tips on the desk', () => {
  it('says what is true, and nothing it cannot know', () => {
    const published = true
    expect(deskTipsWords(undefined)).toBeNull()
    expect(deskTipsWords(null)).toBeNull()
    expect(deskTipsWords({ state: 'unavailable', published })).toBeNull()
    expect(
      deskTipsWords({ state: 'not_registered', published, next: 'turn_on' })
    ).toBe('Tips not on yet')
    expect(deskTipsWords({ state: 'pending', published })).toBe(
      'Turning tips on'
    )
    expect(deskTipsWords({ state: 'held_for_review', published })).toBe(
      'Tips being checked'
    )
    expect(
      deskTipsWords({ state: 'registered', published, payoutOutdated: false })
    ).toBe('Tips on')
    expect(
      deskTipsWords({ state: 'registered', published, payoutOutdated: true })
    ).toBe('Tips paused')
  })

  it('reads the same from the desk row’s own tips', () => {
    expect(deskTipsWords({ state: 'unavailable' })).toBeNull()
    expect(deskTipsWords({ state: 'not_registered' })).toBe('Tips not on yet')
    expect(deskTipsWords({ state: 'pending' })).toBe('Turning tips on')
    expect(deskTipsWords({ state: 'held_for_review' })).toBe(
      'Tips being checked'
    )
    expect(deskTipsWords({ state: 'registered', payoutOutdated: false })).toBe(
      'Tips on'
    )
    expect(deskTipsWords({ state: 'registered', payoutOutdated: true })).toBe(
      'Tips paused'
    )
  })
})
