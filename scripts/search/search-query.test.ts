// @vitest-environment node
import { expect, test } from 'vitest'
import { normalizeQuery, QUERY_MAX } from '@/components/search/query'
import {
  SEARCH_TERMS_MAX,
  WRITER_WORDS_MAX,
  searchQueryOf,
  writerSearchTermsOf,
} from '@/convex/search'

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

test('the writer index is searched by at most 16 pieces and 3 words', () => {
  const total = (searches: string[][]) =>
    searches.reduce((sum, pieces) => sum + pieces.length, 0)
  // One long word, with and without accents: more than 16 pieces each.
  for (const word of [
    'abcdefghij'.repeat(10),
    'éàüöçñåøîâ'.repeat(10),
    'abcdefghijklmnopqrs',
  ]) {
    const searches = writerSearchTermsOf([word])
    expect(searches).toHaveLength(1)
    expect(total(searches)).toBeLessThanOrEqual(SEARCH_TERMS_MAX)
  }
  // 19 letters, all different: 17 pieces, cut to 16.
  expect(total(writerSearchTermsOf(['abcdefghijklmnopqrs']))).toBe(
    SEARCH_TERMS_MAX
  )
  // Many words: the longest first, three at most, 16 pieces in all.
  const many = writerSearchTermsOf(
    Array.from({ length: 16 }, (_, i) => `word${i}`).concat('extraordinary')
  )
  expect(many.length).toBeLessThanOrEqual(WRITER_WORDS_MAX)
  expect(total(many)).toBeLessThanOrEqual(SEARCH_TERMS_MAX)
  expect(many[0]!.length).toBe(11)
  // On a tie the earlier word comes first.
  expect(writerSearchTermsOf(['anna', 'lind'])).toHaveLength(2)
})
