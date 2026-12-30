import type { CanonicalText } from './sentences'

/** At most this much of the text before a place. */
const WORDS = 6
const UNITS = 48

/** Not a place to cut: inside a pair of units, or before a mark or a joiner
 * that belongs to the character before it. */
const INSIDE = /^[\uDC00-\uDFFF\p{M}\u200D]/u

/**
 * The few words just before a place in an article, which tell it from
 * another place with the same words: from its own block, or, where it begins
 * one, from the end of the block before. "…" stands for what is left out.
 * Null where nothing comes before.
 */
export function wordsBefore(
  { text, blocks }: CanonicalText,
  at: number
): string | null {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const { start, end, gaps } = blocks[i]!
    if (start >= at) continue
    const to = Math.min(at, end)
    let before = ''
    let from = start
    // A hard break or a picture between two words is a space.
    for (const gap of gaps) {
      if (gap <= from || gap >= to) continue
      before += `${text.slice(from, gap)} `
      from = gap
    }
    const words = `${before}${text.slice(from, to)}`
      .split(/\s+/)
      .filter(Boolean)
    if (!words.length) continue
    const kept = words.splice(-WORDS)
    while (kept.length > 1 && kept.join(' ').length > UNITS)
      words.push(kept.shift()!)
    const last = kept.join(' ')
    let cut = Math.max(0, last.length - UNITS)
    while (cut && INSIDE.test(last.slice(cut, cut + 2))) cut++
    return `${words.length || cut ? '…' : ''}${last.slice(cut)}`
  }
  return null
}
