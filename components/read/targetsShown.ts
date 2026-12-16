import type { TipTarget } from '@/lib/payments/types'

/**
 * Whether `target` is what the bar shows: this article, and the shown line
 * by its offsets (or no line). The same identity as the money layer's
 * `targetKey`, compared part by part, so no payments code beyond the store
 * and its types loads with the page.
 */
export function targetsShown(
  target: TipTarget,
  articleId: string,
  passage: { startOffset: number; endOffset: number } | null
): boolean {
  if (target.articleId !== articleId) return false
  if (target.kind === 'article') return passage === null
  return (
    passage !== null &&
    target.passage.startOffset === passage.startOffset &&
    target.passage.endOffset === passage.endOffset
  )
}
