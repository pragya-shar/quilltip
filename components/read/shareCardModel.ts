import type { ResolvedShare } from '@/lib/share/landing'
import { LIBRARY_NAME } from '@/lib/library/credit'
import advances from '@/system/fonts/cards/advances.json'

const graphemes = new Intl.Segmenter()
const glyphs: Record<string, readonly number[]> = advances
const combiningMark = /\p{Mark}/u
const pictographic = /\p{Extended_Pictographic}/u
const unsupportedShape =
  /[\p{Bidi_Control}\p{Script=Devanagari}\u200D\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/u

function advance(segment: string): number {
  if (pictographic.test(segment)) return glyphs[segment]?.[0] ?? 1300
  let units = 0
  for (const char of segment)
    units += glyphs[char]?.[0] ?? (combiningMark.test(char) ? 0 : 1000)
  return units
}

function width(text: string, limit = Infinity): number {
  let units = 0
  const maxUnits = limit * 1000
  for (const { segment } of graphemes.segment(text)) {
    units += advance(segment)
    if (units > maxUnits) break
  }
  return units / 1000
}

export function cardSizeStep(text: string) {
  if (text.length > 175) return 3
  // A line of wide capitals needs the same room as a longer line of prose.
  const length = Math.max(text.length, width(text) * 1.7)
  if (length <= 24) return 0
  if (length <= 80) return 1
  if (length <= 175) return 2
  return 3
}

function fitEllipsis(text: string, measure: number, wholeWords: boolean) {
  const available = measure * 1000 - advance('…')
  let units = 0
  let end = 0
  for (const { segment, index } of graphemes.segment(text)) {
    units += advance(segment)
    if (units > available) break
    end = index + segment.length
  }
  const kept = text.slice(0, end).trimEnd()
  const space = kept.lastIndexOf(' ')
  return (
    (wholeWords && end < text.length && space > 0
      ? kept.slice(0, space)
      : kept) + '…'
  )
}

export function cardCredit(text: string, measure: number): string {
  return width(text, measure) > measure
    ? fitEllipsis(text, measure, false)
    : text
}

export function wrapCardText(text: string, measure: number, maxLines: number) {
  const words = text.trim().split(/\s+/u)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (width(candidate, measure) <= measure) {
      line = candidate
      continue
    }
    if (line) {
      if (lines.length === maxLines - 1) {
        lines.push(fitEllipsis(line, measure, true))
        return lines
      }
      lines.push(line)
      line = ''
    }
    // Only an unbroken token can exceed the full measure on its own.
    let units = 0
    for (const { segment } of graphemes.segment(word)) {
      const segmentUnits = advance(segment)
      if (units + segmentUnits > measure * 1000 && line) {
        if (lines.length === maxLines - 1) {
          lines.push(fitEllipsis(line, measure, false))
          return lines
        }
        lines.push(line)
        line = ''
        units = 0
      }
      line += segment
      units += segmentUnits
    }
  }
  if (line) lines.push(line)
  const prior = lines.at(-2)
  if (prior && width(line) < measure * 0.45) {
    const split = prior.lastIndexOf(' ')
    const last = prior.slice(split + 1) + ' ' + line
    if (
      split > 0 &&
      width(last) <= measure &&
      width(prior.slice(0, split)) >= width(last)
    ) {
      lines.splice(-2, 2, prior.slice(0, split), last)
    }
  }
  return lines
}

export function cardField(text: string): string | null {
  const value = text.normalize('NFC').trim().replace(/\s+/gu, ' ')
  // The renderer cannot shape Devanagari or combine these emoji sequences.
  if (unsupportedShape.test(value)) return null
  for (const { segment } of graphemes.segment(value)) {
    const characters = Array.from(segment)
    const coverage = glyphs[characters[0]!]?.[1] ?? 0
    // The renderer chooses the first face for the first character of a
    // grapheme. Check that face can also draw the marks after it.
    const face = coverage & -coverage
    if (!face || characters.some((char) => !((glyphs[char]?.[1] ?? 0) & face)))
      return null
  }
  return value || null
}

/** The model already wrapped the passage. Shape each line as one run so
 * Satori measures and draws its kerned words with the same spacing. */
export function cardTextRun(text: string): string {
  return text.replace(/ /g, '\u00a0')
}

export function shareCardContent(share: NonNullable<ResolvedShare>) {
  const passage = share.status === 'changed' ? null : share.passage
  const line = passage ? cardField(passage.text) : null
  const title = cardField(share.article.title)
  const text = line ?? title
  return {
    text,
    marked: line !== null,
    writer: text ? cardField(share.article.writerName) : null,
    title: line ? title : null,
    wordmark: share.article.library ? LIBRARY_NAME : 'Quilltip',
  }
}
