/**
 * The share line: the sentence a writer chose in Read it, kept by its
 * words. After each edit it is looked up again; when the sentence is gone
 * it is cleared (the Publish sheet says so). Sentences are cut by the
 * shared sentence rule the reading view uses.
 */
import type { JSONContent } from '@tiptap/core'
import { canonicalText, sentencesOf } from '@/hooks/read/sentenceRule'

const words = (text: string) => text.replace(/\s+/g, ' ').trim()

function sentences(doc: JSONContent | null | undefined): string[] {
  if (!doc) return []
  return sentencesOf(canonicalText(doc)).map((s) => words(s.text))
}

/** Whether the document still has this sentence, word for word. */
export function hasSentence(
  doc: JSONContent | null | undefined,
  text: string
): boolean {
  const wanted = words(text)
  return !!wanted && sentences(doc).includes(wanted)
}

const ENDED = /[.!?…]["'”’)\]]*$/

/** The line shown when none is chosen: the first full sentence. */
export function firstFullSentence(
  doc: JSONContent | null | undefined
): string | null {
  const all = sentences(doc).filter(Boolean)
  return all.find((s) => ENDED.test(s)) ?? all[0] ?? null
}
