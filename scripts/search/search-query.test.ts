// @vitest-environment node
import { expect, test } from 'vitest'
import { normalizeQuery, QUERY_MAX } from '@/components/search/query'
import { searchQueryOf } from '@/convex/search'

test('the page keeps 100 characters and looks at no more than it needs', () => {
  expect(normalizeQuery('a'.repeat(100_000))).toBe('a'.repeat(QUERY_MAX))
  // Words far past the cut never reach the query.
  expect(normalizeQuery(`${' '.repeat(QUERY_MAX * 4)}lamp`)).toBe('')
  expect(normalizeQuery('  lamp \n\t post ')).toBe('lamp post')
})

test('the page and the server cut a query at the same character', () => {
  for (const text of [
    'é'.repeat(150),
    '👩‍👩‍👧'.repeat(40),
    `x${'🇮🇳'.repeat(80)}`,
    '漢字'.repeat(90),
  ])
    expect(searchQueryOf(normalizeQuery(text)), text.slice(0, 8)).toBe(
      normalizeQuery(text)
    )
})
