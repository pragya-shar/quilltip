import type { ResolvedShare } from '@/lib/share/landing'
import advances from '@/system/fonts/cards/advances.json'

export const PREVIEW_CARD_SIZE = { width: 1200, height: 630 }

const graphemes = new Intl.Segmenter()
const glyphs: Record<string, readonly number[]> = advances
const combiningMark = /\p{Mark}/u

function width(text: string): number {
  let units = 0
  for (const { segment } of graphemes.segment(text)) {
    if (/\p{Extended_Pictographic}/u.test(segment)) {
      units += glyphs[segment]?.[0] ?? 1300
      continue
    }
    for (const char of segment)
      units += glyphs[char]?.[0] ?? (combiningMark.test(char) ? 0 : 1000)
  }
  return units / 1000
}

export function cardSizeStep(text: string) {
  // A line of wide capitals needs the same room as a longer line of prose.
  const length = Math.max(text.length, width(text) * 1.7)
  if (length <= 24) return 0
  if (length <= 80) return 1
  if (length <= 175) return 2
  return 3
}

function fitEllipsis(text: string, measure: number, wholeWords: boolean) {
  const last = Array.from(graphemes.segment(text), ({ segment }) => segment)
  const clipped = width(text + '…') > measure
  while (width(last.join('') + '…') > measure && last.length > 0) last.pop()
  const kept = last.join('').trimEnd()
  const space = kept.lastIndexOf(' ')
  return (
    (wholeWords && clipped && space > 0 ? kept.slice(0, space) : kept) + '…'
  )
}

export function cardCredit(text: string, measure: number): string {
  return width(text) > measure ? fitEllipsis(text, measure, false) : text
}

export function wrapCardText(text: string, measure: number, maxLines: number) {
  const words = text.trim().split(/\s+/u)
  const lines: string[] = []
  let line = ''
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word
    if (width(candidate) <= measure) {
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
    for (const { segment } of graphemes.segment(word)) {
      if (width(line + segment) > measure && line) {
        if (lines.length === maxLines - 1) {
          lines.push(fitEllipsis(line, measure, false))
          return lines
        }
        lines.push(line)
        line = ''
      }
      line += segment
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

/** These four faces cover no right-to-left scripts. Also reject explicit
 * bidi controls, which can reverse otherwise covered left-to-right text. */
export function cardField(text: string): string | null {
  if (/\p{Bidi_Control}/u.test(text)) return null
  const value = text.normalize('NFC').trim().replace(/\s+/gu, ' ')
  for (const { segment } of graphemes.segment(value)) {
    const characters = Array.from(segment)
    const coverage = glyphs[characters[0]!]?.[1] ?? 0
    // The renderer chooses the first face for the first character of a
    // grapheme. Check that face can also draw the marks or joiners after it.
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
  }
}
