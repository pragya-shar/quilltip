/**
 * Where words that were marked in an article stand in its text now. The
 * answer is one place, or a reason why no place can be named: it never names
 * a place that could hold the same words by chance.
 *
 * - `here`: the text is the version the words were marked in, or their
 *   sentence stands in it exactly once and stood exactly once then.
 * - `twice`: the words stand in more than one place, and which of them was
 *   meant cannot be told.
 * - `changed`: the words stand once, but their sentence was changed, or stood
 *   more than once when they were marked.
 * - `gone`: the words are not in the text.
 */
import {
  identifyRange,
  LEGACY_PASSAGE_PREFIX,
  sentenceRange,
  type CanonicalText,
  type PassageIndex,
  type Sentence,
} from './sentences'

export type WordsNow =
  | { at: 'here'; startOffset: number; endOffset: number }
  | { at: 'twice' | 'changed' | 'gone' }

export type MarkedWords = {
  /** The words as they were stored, and their offsets in the text of then. */
  text: string
  startOffset: number
  endOffset: number
  /** The passage they were counted for (`passageIdOf`); null: not known. */
  passageId: string | null
  /** The text has not changed since the words were marked. */
  sameVersion: boolean
}

/** At most this many places are compared; words that stand in more stand in
 * more than one. */
export const PLACES_COMPARED = 200

const SPACE = /\s/
const MARK_AT_START = /^\p{M}/u

/**
 * Text without its whitespace, and where each unit kept came from: a hard
 * break, two spaces for one, or a block's end does not hide the words.
 */
function solid(text: string): { units: string; from: Int32Array } {
  const from = new Int32Array(text.length)
  let units = ''
  for (let i = 0; i < text.length; i++) {
    if (SPACE.test(text[i]!)) continue
    from[units.length] = i
    units += text[i]
  }
  return { units, from }
}

export async function wordsNow(
  articleId: string,
  article: {
    canonical: CanonicalText
    sentences: Sentence[]
    index: PassageIndex
  },
  marked: MarkedWords
): Promise<WordsNow> {
  const { canonical, sentences, index } = article
  const words = solid(marked.text).units
  if (!words) return { at: 'gone' }
  if (
    marked.sameVersion &&
    marked.startOffset >= 0 &&
    marked.startOffset < marked.endOffset &&
    solid(canonical.text.slice(marked.startOffset, marked.endOffset)).units ===
      words
  )
    return {
      at: 'here',
      startOffset: marked.startOffset,
      endOffset: marked.endOffset,
    }
  const text = solid(canonical.text)
  const own =
    marked.passageId && !marked.passageId.startsWith(LEGACY_PASSAGE_PREFIX)
      ? marked.passageId
      : null
  let places = 0
  const same: { startOffset: number; endOffset: number }[] = []
  for (
    let i = text.units.indexOf(words);
    i !== -1 && places <= PLACES_COMPARED;
    i = text.units.indexOf(words, i + 1)
  ) {
    const startOffset = text.from[i]!
    const endOffset = text.from[i + words.length - 1]! + 1
    // "cafe" is not in "café" written with a combining accent.
    if (MARK_AT_START.test(canonical.text.slice(endOffset, endOffset + 2)))
      continue
    places++
    if (!own) continue
    // The id of a sentence that stands once names its text alone, so an
    // equal id is the same sentence, once then and once now. One that
    // stood more than once is named by its number, which an edit moves.
    const range = sentenceRange(sentences, startOffset, endOffset)
    if (!range) continue
    const now = await identifyRange(
      articleId,
      canonical,
      sentences,
      range,
      index
    )
    if (!now.ambiguous && now.passageId === own)
      same.push({ startOffset, endOffset })
  }
  if (same.length === 1 && places <= PLACES_COMPARED)
    return { at: 'here', ...same[0]! }
  if (places === 0) return { at: 'gone' }
  return { at: places > 1 ? 'twice' : 'changed' }
}
