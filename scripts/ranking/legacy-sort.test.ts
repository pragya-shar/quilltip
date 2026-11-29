import { createHash } from 'crypto'
import { describe, expect, it } from 'vitest'

import { legacySortArticlesForBrowse } from './legacyBrowseSort'
import { generatedLists, SORTS, VIEWS } from './legacyFixtures'

/**
 * The digest of the pre-#818 sort's output on the generated lists, from
 * the function this file copies as it was at commit 63246001 (where this
 * test compared the two directly). The copy must keep producing it.
 */
const PRE_818_DIGEST =
  '28da833a173a76448f44651de125fa22df49cf54334dce096bde44c34262a092'

describe('the frozen pre-#818 browse sort', () => {
  it('reproduces the old function on 500 generated lists', () => {
    const hash = createHash('sha256')
    let compared = 0
    for (const rows of generatedLists(500)) {
      for (const view of VIEWS) {
        for (const sort of SORTS) {
          const result = legacySortArticlesForBrowse(rows, view, sort)
          hash.update(
            JSON.stringify([result.articles.map((a) => a.id), result.meta])
          )
          compared++
        }
      }
    }
    expect(compared).toBe(501 * 12)
    expect(hash.digest('hex')).toBe(PRE_818_DIGEST)
  })

  it('ranks by the stored count, which the app no longer reads', () => {
    const rows = [
      { id: 'old', publishedAt: 1, tipCount: 9 },
      { id: 'new', publishedAt: 2, tipCount: 0 },
    ]
    expect(
      legacySortArticlesForBrowse(rows, 'featured', 'newest').articles.map(
        (r) => r.id
      )
    ).toEqual(['old'])
  })
})
