import type { ReadingPosition } from '@/lib/articles/readingProgress'

/** The body's box against the viewport: `getBoundingClientRect()`. */
export type BodyBounds = { top: number; height: number }

/**
 * Where the reader is in the body: `ratio` is how much of it has passed the
 * bottom of the screen, `offset` how much has passed the top; above 1 once
 * they are past its end. Null before the body has a height.
 */
export function positionIn(
  id: string,
  bounds: BodyBounds,
  viewportHeight: number
): ReadingPosition | null {
  if (!bounds.height) return null
  return {
    id,
    ratio: (viewportHeight - bounds.top) / bounds.height,
    offset: Math.max(0, -bounds.top / bounds.height),
  }
}

/**
 * How far to scroll to return to `position`. With the body still below the
 * top of the screen (`offset` 0), the saved visible share is used, so the
 * page never jumps further than the reader had read.
 */
export function scrollDeltaFor(
  position: Omit<ReadingPosition, 'id'>,
  bounds: BodyBounds,
  viewportHeight: number
): number {
  return position.offset
    ? bounds.top + bounds.height * position.offset
    : bounds.top + bounds.height * position.ratio - viewportHeight
}

/**
 * Whether to return the reader to their place on this open. Always, unless
 * the address names a place (`#section`), a line (`?highlight=`) or words
 * (`#:~:text=`) and no place of this same visit is known (`sameVisit`: the
 * reader read on). That includes Back from another site: the article often
 * loads again then, and not every engine puts the scroll back on that load.
 * A page the back-forward cache keeps comes back as it was and runs nothing
 * again.
 */
export function shouldRestore(input: {
  hash: string
  /** The navigation's type; a back or forward load restores too. */
  navigationType?: string
  /** The address names a line (`?highlight=`): that wins over the place. */
  aimed?: boolean
  /**
   * The page is below its top and no reader took it there: on a new open, the
   * browser went to words the address names. It may not tell the page of them.
   */
  placed?: boolean
  /** The place is from this same visit. */
  sameVisit?: boolean
}): boolean {
  if (input.sameVisit) return true
  const atWords = input.navigationType === 'navigate' && input.placed
  return !input.hash && !input.aimed && !atWords
}

/** The block at the reading line (a third down the screen), for the tick. */
export const READING_LINE = 1 / 3
