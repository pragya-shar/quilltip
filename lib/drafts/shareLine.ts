/**
 * One sentence for the line card and its link. A unique sentence can move
 * after edits. For a repeated one, require the same position and number of
 * matches. Never silently choose the first copy on the writer's behalf.
 */
import type { JSONContent } from '@tiptap/core'
import {
  canonicalText,
  normalizePassageText,
  sentencesOf,
} from '@/lib/passages/sentences'

export type ChosenSentence = {
  text: string
  /** Older drafts kept just the text. */
  startOffset?: number
  occurrences?: number
}

export type PublishedSentence = {
  text: string
  startOffset: number
  endOffset: number
  /** The published edition had more than one copy. */
  repeated?: true
}

// Same UTF-16 bound as shares.create, before promising a link to the author.
export const canLinkLine = (line: string | null) =>
  !!line && normalizePassageText(line).length <= 500

// An explicit choice that stopped matching must survive a reload, without
// retaining words the author deleted. Only null allows a default sentence.
export const LOST_SHARE_LINE: ChosenSentence = { text: '' }
const words = normalizePassageText
const ENDED = /[.!?…]["'”’)\]]*$/

export function matchesOf<T extends { text: string }>(all: T[], text: string) {
  const wanted = words(text)
  return wanted ? all.filter((s) => words(s.text) === wanted) : []
}

export function chosenSentence<T extends { text: string; startOffset: number }>(
  all: T[],
  choice: ChosenSentence
): T | null {
  const matches = matchesOf(all, choice.text)
  if (matches.length === 1 && (choice.occurrences ?? 1) === 1)
    return matches[0]!
  if (matches.length !== choice.occurrences) return null
  return matches.find((s) => s.startOffset === choice.startOffset) ?? null
}

// Read it offers only body sentences. Identity uses the whole article,
// including matches in headings and code, just like shares.create.
export function chooseSentence(
  doc: JSONContent,
  passage: PublishedSentence
): ChosenSentence {
  const { text, startOffset, endOffset } = passage
  const matches = matchesOf(sentencesOf(canonicalText(doc)), text)
  return matches.some((s) => s.start === startOffset && s.end === endOffset)
    ? { text: words(text), startOffset, occurrences: matches.length }
    : LOST_SHARE_LINE
}

export function publishedSentence(
  doc: JSONContent | null | undefined,
  choice: ChosenSentence | null
): PublishedSentence | null {
  if (!doc || choice?.text === '') return null
  const all = sentencesOf(canonicalText(doc)).map(({ text, start, end }) => ({
    text: words(text),
    startOffset: start,
    endOffset: end,
  }))
  const selected = choice
    ? chosenSentence(all, choice)
    : (all.find((s) => ENDED.test(s.text)) ?? all[0] ?? null)
  if (!selected) return null
  // After an edit only the publishing tab knows there was a twin.
  return all.some((s) => s !== selected && s.text === selected.text)
    ? { ...selected, repeated: true }
    : selected
}

export function hasSentence(
  doc: JSONContent | null | undefined,
  text: string
): boolean {
  return !!doc && matchesOf(sentencesOf(canonicalText(doc)), text).length > 0
}

export function firstFullSentence(
  doc: JSONContent | null | undefined
): string | null {
  return publishedSentence(doc, null)?.text ?? null
}
