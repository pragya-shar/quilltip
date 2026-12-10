import type { ResolvedShare } from '@/lib/share/landing'
import advances from '@/system/fonts/cards/advances.json'

export const PREVIEW_CARD_SIZE = { width: 1200, height: 630 }
export const PORTRAIT_CARD_SIZE = { width: 1080, height: 1350 }

const graphemes = new Intl.Segmenter()
const glyphAdvances: Record<string, number> = advances
const combiningMark = /\p{Mark}/u

function width(text: string): number {
  let units = 0
  for (const { segment } of graphemes.segment(text)) {
    if (/\p{Extended_Pictographic}/u.test(segment)) {
      units += glyphAdvances[segment] ?? 1300
      continue
    }
    for (const char of segment)
      units += glyphAdvances[char] ?? (combiningMark.test(char) ? 0 : 1000)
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

export function shareCardContent(share: NonNullable<ResolvedShare>) {
  const passage = share.status === 'changed' ? null : share.passage
  return {
    text: passage?.text ?? share.article.title,
    marked: Boolean(passage),
    writer: share.article.writerName,
    title: passage ? share.article.title : null,
  }
}
