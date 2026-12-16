/**
 * A title is kept without direction controls (embedding, override and
 * isolate characters): typed in the title field and saved by the account
 * with the same rule.
 */
import { describe, expect, it } from 'vitest'
import { cleanTitle } from '@/lib/drafts/titleText'

describe('cleanTitle', () => {
  it('drops every embedding, override and isolate character', () => {
    const controls = ['‪', '‫', '‬', '‭', '‮', '⁦', '⁧', '⁨', '⁩']
    expect(cleanTitle(`A${controls.join('')}B`)).toBe('AB')
  })

  it('keeps letters of every script, marks and emoji', () => {
    for (const title of [
      'Ferry times',
      'رحلة العبّارة',
      'Chuyến phà lúc bảy giờ',
      'نص‏ mixed', // a right-to-left mark is not a control here
      'Ferry ⛴️',
    ])
      expect(cleanTitle(title)).toBe(title)
  })
})
