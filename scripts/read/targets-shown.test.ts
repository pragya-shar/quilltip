// The bar sends only for the target it shows: this article, and the shown
// line by both of its offsets, or no line.
import { expect, it } from 'vitest'
import { targetsShown } from '@/components/read/targetsShown'
import type { TipTarget } from '@/lib/payments/types'
import type { Id } from '@/convex/_generated/dataModel'

const A = 'k17a8bcd9efgh0jkmnpqrstvwxyz12345' as Id<'articles'>
const B = 'k27a8bcd9efgh0jkmnpqrstvwxyz12345' as Id<'articles'>
const line = { text: 'x', startOffset: 10, endOffset: 40 }
const passage = (articleId: Id<'articles'>, start: number, end: number) =>
  ({
    kind: 'passage',
    articleId,
    passage: { text: 'x', startOffset: start, endOffset: end },
  }) as TipTarget

it('the article, with no line shown', () => {
  expect(targetsShown({ kind: 'article', articleId: A }, A, null)).toBe(true)
  expect(targetsShown({ kind: 'article', articleId: A }, A, line)).toBe(false)
  expect(targetsShown({ kind: 'article', articleId: B }, A, null)).toBe(false)
})

it('the shown line, by both offsets, on this article', () => {
  expect(targetsShown(passage(A, 10, 40), A, line)).toBe(true)
  expect(targetsShown(passage(A, 10, 40), A, { ...line, text: 'y' })).toBe(
    false
  )
  // A line widened or narrowed at its end is another target.
  expect(targetsShown(passage(A, 10, 25), A, line)).toBe(false)
  expect(targetsShown(passage(A, 5, 40), A, line)).toBe(false)
  expect(targetsShown(passage(B, 10, 40), A, line)).toBe(false)
  expect(targetsShown(passage(A, 10, 40), A, null)).toBe(false)
})
