/**
 * The rule that chooses which article opens Today. Pure functions, so the
 * query and its tests share them. The rule and its reasons are written down
 * in docs/architecture/v3/today-opening.md.
 *
 * In short: an hourly rotation among the writers with the most recent
 * eligible articles. Time is cut into windows of WINDOW_MS (one UTC hour).
 * The candidates are the newest eligible article of each writer, read from
 * the newest articles published before the hour began, until enough writers
 * are found (at most 200 articles read). Each candidate gets a score from a
 * hash of (hour, article id); the lowest opens Today, the next ones are "More
 * to read". When too few are found, the hour's own articles follow, newest
 * first, so Today is empty only when nothing eligible is published. Tips
 * play no part. A writer whose newest article is older than those of the
 * candidates found is not a candidate that hour.
 */

/** One UTC hour: Today's opening is the same for everyone that hour, and
 * an article published in it joins the candidates at the next hour. */
export const WINDOW_MS = 60 * 60 * 1000

/** Reading speed for "N min left". */
export const WORDS_PER_MINUTE = 230

/**
 * Candidates are read in pages of CANDIDATE_PAGE articles, newest first,
 * until enough distinct writers are eligible or CANDIDATE_PAGES pages were
 * read: at most 200 article documents per call, however the catalogue is
 * shaped. (A stored daily opening, with the reading-positions backend, is
 * the fix that reads less.)
 */
export const CANDIDATE_PAGE = 50
export const CANDIDATE_PAGES = 4

/** Skipped articles that may widen the read (the rest only reorder). */
export const SKIP_READ_LIMIT = 20

/** Articles a reader opened or finished that the caller may ask to skip:
 * the two cookies, at most 20 ids each. */
export const EXCLUDE_LIMIT = 40

/** "More to read" after the opening: a list of 12 that ends. */
export const MORE_LIMIT = 12

/** An article needs at least this many body paragraphs to open Today. */
export const MIN_PARAGRAPHS = 2

/** The opening shows whole paragraphs up to this many words, never more:
 * at 390 px with a title of two or three lines, the text and its Read more
 * fit the first screen, above the bar. */
export const OPENING_WORDS = 90

/** An article opens Today only with at least this many words after what
 * the opening shows, so Read more has a real article to give, with lines
 * to tip. Articles shorter than that stay in More to read. */
export const MIN_WORDS_AFTER_OPENING = 200

/** Below this many words the opening goes on into the next paragraph, cut
 * at a sentence, so it is never one short line under the fade. */
export const OPENING_MIN_WORDS = 40

import { canonicalText, sentencesOf } from '../../lib/passages/sentences'

export function windowOf(at: number) {
  const index = Math.floor(at / WINDOW_MS)
  return { index, startsAt: index * WINDOW_MS, endsAt: (index + 1) * WINDOW_MS }
}

/** FNV-1a, 32 bit: small, stable across runtimes, good enough to spread ids. */
export function fnv1a(text: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/** Lower opens first. The id breaks the rare tie, so the order is total. */
export function compareForWindow(window: number) {
  return (a: string, b: string) => {
    const diff = fnv1a(`${window}:${a}`) - fnv1a(`${window}:${b}`)
    return diff !== 0 ? diff : a < b ? -1 : a > b ? 1 : 0
  }
}

type Node = { type?: unknown; text?: unknown; content?: unknown }

function textOf(node: unknown): string {
  if (!node || typeof node !== 'object') return ''
  const record = node as Node
  if (record.type === 'text' && typeof record.text === 'string')
    return record.text
  if (record.type === 'hardBreak') return ' '
  if (!Array.isArray(record.content)) return ''
  return record.content.map(textOf).join('')
}

const clean = (text: string) => text.replace(/\s+/g, ' ').trim()

const wordCount = (text: string) =>
  text ? text.split(' ').filter(Boolean).length : 0

/** Every word of an article's text, in any block (a draft's length). */
export function countWords(content: unknown): number {
  return wordCount(clean(textOf(content)))
}

/**
 * The article's body paragraphs as nodes: top-level paragraphs and the
 * paragraphs inside top-level quotes, in order, skipping those with no
 * text. Headings, lists, images, embeds and code are not part of an
 * opening. The article view counts its paragraph anchors the same way.
 */
function bodyParagraphNodes(content: unknown): Node[] {
  if (!content || typeof content !== 'object') return []
  const blocks = (content as Node).content
  if (!Array.isArray(blocks)) return []
  const nodes: Node[] = []
  const add = (node: unknown) => {
    if (node && typeof node === 'object' && clean(textOf(node)))
      nodes.push(node as Node)
  }
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const type = (block as Node).type
    if (type === 'paragraph') add(block)
    else if (type === 'blockquote') {
      const inner = (block as Node).content
      if (!Array.isArray(inner)) continue
      for (const child of inner)
        if ((child as Node)?.type === 'paragraph') add(child)
    }
  }
  return nodes
}

/**
 * The article's body as plain paragraphs: top-level paragraphs and the
 * paragraphs inside top-level quotes, in order. Headings, lists, images,
 * embeds and code are not part of an opening.
 */
export function bodyParagraphs(content: unknown): string[] {
  return bodyParagraphNodes(content).map((node) => clean(textOf(node)))
}

/**
 * Minutes left to read: the words still ahead, at 230 a minute,
 * rounded up; 0 when none are left. A pure function of the article's length
 * and the reader's position: the opening passes the words after the shown
 * paragraphs, and a server-side reading position can pass the words after
 * the reader's place.
 */
export function minutesLeft(remainingWords: number): number {
  if (!(remainingWords > 0)) return 0
  return Math.ceil(remainingWords / WORDS_PER_MINUTE)
}

/**
 * Words up to the end of each sentence of a paragraph, by the shared
 * sentence rule (`sentencesOf`, the article view's and the passages'): the
 * paragraph's own text up to the sentence's end, with a space at each hard
 * break, as Today's paragraph text has one.
 */
function wordsThroughSentences(paragraph: Node): number[] {
  const canonical = canonicalText(paragraph)
  const gaps = canonical.blocks.flatMap((block) => block.gaps)
  return sentencesOf(canonical).map(({ end }) => {
    let text = ''
    let from = 0
    for (const gap of gaps) {
      if (gap >= end) break
      text += `${canonical.text.slice(from, gap)} `
      from = gap
    }
    return wordCount(clean(text + canonical.text.slice(from, end)))
  })
}

/**
 * A paragraph cut to at most `max` words: after the last whole sentence
 * that keeps at least half of them (or the opening's minimum), else at a
 * word with an ellipsis (`wordCut`). `sentence` is the index, among the paragraph's
 * sentences, of the first one not fully shown: where reading continues.
 */
function cutParagraph(
  paragraph: Node,
  text: string,
  max: number
): { text: string; words: number; sentence: number } {
  const words = text.split(' ')
  const through = wordsThroughSentences(paragraph)
  let whole = 0
  while (whole < through.length && through[whole]! <= max) whole++
  if (whole === through.length)
    return { text, words: words.length, sentence: whole }
  const shown = whole > 0 ? through[whole - 1]! : 0
  const enough = Math.min(max / 2, OPENING_MIN_WORDS)
  if (whole > 0 && shown >= enough)
    return {
      text: words.slice(0, shown).join(' '),
      words: shown,
      sentence: whole,
    }
  const cut = wordCut(text, max)
  return {
    text: `${words.slice(0, cut).join(' ')}…`,
    words: cut,
    sentence: whole,
  }
}

/**
 * The opening of an article: whole paragraphs from the start, up to
 * OPENING_WORDS words and never more. When that shows fewer than
 * OPENING_MIN_WORDS, the next paragraph is added, cut at a sentence (or a
 * word). `continues` says the article goes on after
 * what is shown. Null when the body has fewer than MIN_PARAGRAPHS paragraphs.
 */
export function openingOf(content: unknown): {
  paragraphs: string[]
  continues: boolean
  totalWords: number
  shownWords: number
  /** The `bodyParagraphs` index where reading continues: the first
   * paragraph not shown, or the paragraph the opening cut. */
  nextParagraph: number
  /** In that paragraph, the index of the first sentence not fully shown
   * (`sentencesOf`): 0 unless the opening cut the paragraph. Not part of
   * Read more (see `readAnchor`). */
  nextSentence: number
  /** The first words not shown, from where reading continues (PEEK_WORDS
   * at most): drawn faded under the opening, so the fade never covers text
   * the reader was shown. Empty when the article does not continue. */
  peek: string
} | null {
  const nodes = bodyParagraphNodes(content)
  const all = nodes.map((node) => clean(textOf(node)))
  if (all.length < MIN_PARAGRAPHS) return null
  const total = all.reduce((sum, text) => sum + wordCount(text), 0)
  const paragraphs: string[] = []
  let words = 0
  for (const text of all) {
    const count = wordCount(text)
    if (words + count > OPENING_WORDS) break
    paragraphs.push(text)
    words += count
  }
  let nextParagraph = paragraphs.length
  let nextSentence = 0
  let cutWords = 0
  // Too little shown (a short first paragraph before a long one, or a
  // first paragraph longer than the whole opening): go on into the next
  // paragraph, cut at a sentence within what is left of OPENING_WORDS, and
  // let Read more continue in that paragraph.
  if (words < OPENING_MIN_WORDS && paragraphs.length < all.length) {
    const next = paragraphs.length
    const cut = cutParagraph(nodes[next]!, all[next]!, OPENING_WORDS - words)
    paragraphs.push(cut.text)
    cutWords = cut.words
    words += cutWords
    nextParagraph = next
    nextSentence = cut.sentence
  }
  const continues = words < total
  return {
    paragraphs,
    continues,
    totalWords: total,
    shownWords: words,
    nextParagraph,
    nextSentence,
    peek: continues ? peekAfter(all, nextParagraph, cutWords) : '',
  }
}

/** The fewest words a shorter opening shows: about three lines on a phone. */
export const SHORTER_FLOOR_WORDS = 20

/**
 * Word budgets of the shorter openings, in order. A phone too short for
 * the whole opening shows the longest of them whose Read more clears the
 * bar (the page measures before its first paint); the last is a floor, and
 * where even the floor does not clear the bar, it stays and Read more needs
 * a scroll. Each is a part of the whole opening.
 */
export const SHORTER_WORDS = [60, 35, SHORTER_FLOOR_WORDS] as const

export type ShorterOpening = {
  /** The body's first `words` words are shown; never 0. */
  words: number
  /** The cut ends inside a sentence: the page shows "…" after it. */
  ellipsis: boolean
  /** The `bodyParagraphs` index where reading continues. */
  nextParagraph: number
  /** The first words not shown (PEEK_WORDS at most). */
  peek: string
}

/** Quotes and brackets that open: a word cut never ends on one left open. */
const OPENERS: Record<string, string> = {
  '“': '”',
  '‘': '’',
  '"': '"',
  "'": "'",
  '(': ')',
  '[': ']',
  '{': '}',
  '«': '»',
  '‹': '›',
}

/** Closing quotes and brackets, looked past when a word is tested for a
 * comma (`yes,”`). */
const CLOSERS = /["'”’»›)\]}]+$/
/** Dashes, looked past when a word is tested for an opening quote (`—“so`). */
const DASHES = /^[—–-]+/

/** The word ends with a comma, before any closing quotes or brackets. */
function endsAfterComma(word: string): boolean {
  return /[,،，、]$/.test(word.replace(CLOSERS, ''))
}

/** The word opens a quote or a bracket, after any dashes, and does not close
 * it. */
function opensUnclosed(word: string): boolean {
  const bare = word.replace(DASHES, '')
  const close = OPENERS[bare[0] ?? '']
  return close !== undefined && !bare.slice(1).includes(close)
}

/**
 * At most `max` whole words of `text`: it steps back past a word that opens
 * a quote or a bracket it does not close, or that ends with a comma, but
 * not below `least` words. When no word from `max` down to `least` ends
 * well, the cut stays at `max`.
 */
function wordCut(text: string, max: number, least = 1): number {
  const words = text.split(' ').filter(Boolean)
  const most = Math.min(Math.max(max, 1), words.length)
  for (let shown = most; shown >= Math.max(least, 1); shown--) {
    const last = words[shown - 1]!
    if (!opensUnclosed(last) && !endsAfterComma(last)) return shown
  }
  return most
}

/**
 * The shorter openings of an article whose opening is `whole`, one per
 * SHORTER_WORDS budget: whole paragraphs up to the budget and, when that
 * shows less than half of it, the next paragraph cut after its last
 * sentence that fits; when no sentence fits, or the sentences that fit show
 * fewer than half the budget or the floor (whichever is less), a cut at a
 * word with an ellipsis. None shows more than `whole` or than
 * the budget before it, so a page can always shorten to any of them, and
 * none shows 0 words.
 */
export function shorterOpeningsOf(
  content: unknown,
  whole: { shownWords: number }
): ShorterOpening[] {
  const nodes = bodyParagraphNodes(content)
  const all = nodes.map((node) => clean(textOf(node)))
  const counts = all.map(wordCount)
  const cuts = SHORTER_WORDS.map((budget) => {
    let words = 0
    let index = 0
    while (index < all.length && words + counts[index]! <= budget)
      words += counts[index++]!
    if (words < budget / 2 && index < all.length) {
      // The next paragraph, through its last sentence that fits, when that
      // shows at least half the budget or the floor, whichever is less;
      // otherwise a cut at a word, so no level opens on a few words.
      const room = budget - words
      const enough = Math.min(budget / 2, SHORTER_FLOOR_WORDS)
      const sentences = wordsThroughSentences(nodes[index]!).filter(
        (end) => end <= room && end < counts[index]!
      )
      const sentence = sentences[sentences.length - 1] ?? 0
      if (words + sentence >= enough) words += sentence
      // Never below that to end on a better word.
      else words += wordCut(all[index]!, room, Math.ceil(enough) - words)
    }
    return words
  })
  // Never more than the whole opening, nor than the budget before; never
  // fewer than one word.
  for (let i = 0; i < cuts.length; i++)
    cuts[i] = Math.max(
      1,
      Math.min(cuts[i]!, i ? cuts[i - 1]! : whole.shownWords)
    )
  return cuts.map((words) => {
    let paragraph = 0
    let before = 0
    while (paragraph < all.length && before + counts[paragraph]! <= words)
      before += counts[paragraph++]!
    const inside = words - before
    return {
      words,
      ellipsis:
        inside > 0 &&
        paragraph < all.length &&
        !wordsThroughSentences(nodes[paragraph]!).includes(inside),
      nextParagraph: Math.min(paragraph, Math.max(all.length - 1, 0)),
      peek: peekAfter(all, paragraph, inside),
    }
  })
}

/** Words in the faded line under the opening: about one line at 390 px. */
export const PEEK_WORDS = 12

/** The first words not shown: paragraph `index` after its first `skip`
 * words (the ones an opening cut already showed), or the next paragraph's
 * when none are left. */
function peekAfter(all: string[], index: number, skip: number): string {
  const rest = (all[index] ?? '').split(' ').filter(Boolean).slice(skip)
  const words = rest.length
    ? rest
    : (all[index + 1] ?? '').split(' ').filter(Boolean)
  return words.slice(0, PEEK_WORDS).join(' ')
}

/**
 * The opening of an article the rule cannot open (a body of one
 * paragraph): that paragraph, up to OPENING_WORDS words, cut at a sentence.
 * Today opens on it only when no article passes the rule, so a catalogue
 * with any published article is never shown as empty; its Read more goes to
 * the article's top. Null when the body has no paragraph.
 */
export function fallbackOpeningOf(
  content: unknown
): NonNullable<ReturnType<typeof openingOf>> | null {
  const nodes = bodyParagraphNodes(content)
  if (nodes.length === 0) return null
  const all = nodes.map((node) => clean(textOf(node)))
  const total = all.reduce((sum, text) => sum + wordCount(text), 0)
  const first = all[0]!
  const cut =
    wordCount(first) <= OPENING_WORDS
      ? { text: first, words: wordCount(first), sentence: 0 }
      : cutParagraph(nodes[0]!, first, OPENING_WORDS)
  const continues = cut.words < total
  return {
    paragraphs: [cut.text],
    continues,
    totalWords: total,
    shownWords: cut.words,
    nextParagraph: 0,
    nextSentence: cut.words < wordCount(first) ? cut.sentence : 0,
    peek: continues ? peekAfter(all, 0, cut.words) : '',
  }
}

/**
 * Where "Read more" continues: `s-{p}-0`, the start of body paragraph `p`.
 * The article view gives every body paragraph `id="s-{p}-0"` in its server
 * HTML, counting paragraphs exactly as `bodyParagraphs` does, so the link
 * lands there with no script and nothing moves once scripts run. A later
 * sentence (`s-{p}-{k}`, counted by `sentencesOf`) has no id in that HTML,
 * so Read more never names one, even when the opening cut paragraph `p`.
 * The anchor is positional, so it is built from the content at the time of
 * the read.
 */
export function readAnchor(paragraph: number, sentence = 0): string {
  return `s-${paragraph}-${sentence}`
}

/**
 * The first sentence of a paragraph, cut at a word near `max` characters.
 * The sentence ends where the shared sentence rule ends it (`sentencesOf`,
 * the article view's and the passages'), so a stop after a title ("Mr."),
 * an initial or a dotted abbreviation does not end a card's line early.
 */
export function firstSentence(paragraph: string, max = 180): string {
  // The rule reads only as far as a card can show. A sentence that runs past
  // this is longer than `max` and is cut below, whatever follows it.
  const head = paragraph.slice(0, max * 4)
  const sentence =
    sentencesOf(
      canonicalText({
        type: 'paragraph',
        content: [{ type: 'text', text: head }],
      })
    )[0]?.text ?? paragraph
  if (sentence.length <= max) return sentence
  const cut = sentence.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/** The cleaned list of article ids to skip: strings only, short, at most EXCLUDE_LIMIT. */
export function cleanExclude(
  exclude: readonly string[] | undefined
): Set<string> {
  const ids = new Set<string>()
  for (const id of exclude ?? []) {
    if (ids.size === EXCLUDE_LIMIT) break
    if (typeof id === 'string' && /^[a-z0-9]{1,64}$/i.test(id)) ids.add(id)
  }
  return ids
}
