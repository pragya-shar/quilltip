// Property checks over Today's cutting rules (convex/lib/todayOpening.ts):
// thousands of seeded random articles and hand-made hard cases. Runs under
// vitest with the reader suite (`bun run test:reader`).
import { describe, expect, test } from 'vitest'
import {
  fallbackOpeningOf,
  openingOf,
  SHORTER_FLOOR_WORDS,
  SHORTER_WORDS,
  shorterOpeningsOf,
} from '../../convex/lib/todayOpening'
import { canonicalText, sentencesOf } from '../../lib/passages/sentences'

const para = (text: string) => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})
const doc = (ps: string[]) => ({ type: 'doc', content: ps.map(para) })
const clean = (t: string) => t.replace(/\s+/g, ' ').trim()

// A fixed seed: the same articles on every run.
let seed = 12345
const rnd = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
  return seed / 2 ** 32
}
const pick = <T>(a: T[]) => a[Math.floor(rnd() * a.length)]!

const VOCAB = [
  'the',
  'ledger',
  'sat',
  'in',
  'drawer',
  'bread',
  'river',
  'morning',
  'Mr.',
  'e.g.',
  'U.S.',
  '3.14',
  'list,',
  'and,',
  '“quoted',
  'end”',
  '(aside',
  'aside)',
  '[note',
  'note]',
  '"plain',
  'plain"',
  "'single",
  '«guillemet',
  'guillemet»',
  '—“dash',
  'yes,”',
  'no,’',
  'item,)',
  'café',
  'naïve',
  '👩‍👩‍👧',
  '🇮🇳',
  'שלום',
  'مرحبا،',
  'عالم',
  '漢字かな',
  '中文，',
  'https://example.com/a.b?c=d,e',
  'www.x.org.',
  'co­op',
  'non break',
  '...',
  '?!',
  '—',
  '‘q',
  'q’',
  '{brace',
  'Dr.',
  'No.',
  'wait…',
  'ok;',
  'so:',
]
const ENDS = ['.', '!', '?', '…', '.”', '?”', '.)', '."', '!’']

function randomParagraph(): string {
  const n = 1 + Math.floor(rnd() ** 2 * 150)
  const words: string[] = []
  for (let i = 0; i < n; i++) {
    let w = pick(VOCAB)
    if (rnd() < 0.12) w += pick(ENDS)
    words.push(w)
  }
  if (rnd() < 0.8) words[words.length - 1] += pick(ENDS)
  return words.join(' ')
}

const OPEN: Record<string, string> = {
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
const afterComma = (w: string) =>
  /[,،，、]$/.test(w.replace(/["'”’»›)\]}]+$/, ''))
const opensUnclosed = (w: string) => {
  const bare = w.replace(/^[—–-]+/, '')
  const close = OPEN[bare[0] ?? '']
  return close !== undefined && !bare.slice(1).includes(close)
}
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Every rule a shorter opening keeps, for one article. */
function check(ps: string[]) {
  const d = doc(ps)
  const whole = openingOf(d) ?? fallbackOpeningOf(d)
  if (!whole) return
  const all = ps.map(clean).filter(Boolean)
  const counts = all.map((t) => t.split(' ').length)
  const words = all.flatMap((p) => p.split(' '))
  const total = words.length
  let longer = Infinity
  shorterOpeningsOf(d, whole).forEach((cut, k) => {
    const budget = SHORTER_WORDS[k]!
    const at = `${JSON.stringify(ps).slice(0, 160)} level ${budget}`
    expect(cut.words, at).toBeGreaterThan(0)
    expect(cut.words, at).toBeLessThanOrEqual(budget)
    expect(cut.words, at).toBeLessThanOrEqual(longer)
    expect(cut.words, at).toBeLessThanOrEqual(whole.shownWords)
    longer = cut.words
    // Never fewer than half the budget or the floor, whichever is less,
    // while the opening shows that many.
    const enough = Math.ceil(Math.min(budget / 2, SHORTER_FLOOR_WORDS))
    if (whole.shownWords >= enough)
      expect(cut.words, at).toBeGreaterThanOrEqual(enough)
    // Where the cut ends.
    let p = 0
    let before = 0
    while (p < all.length && before + counts[p]! <= cut.words)
      before += counts[p++]!
    const inside = cut.words - before
    let atEnd = inside === 0
    if (!atEnd) {
      const text = all[p]!
      const offset = text.split(' ').slice(0, inside).join(' ').length
      atEnd = sentencesOf(
        canonicalText(para(ps.filter((x) => clean(x))[p]!))
      ).some((s) => s.end === offset)
      const bounds = new Set([...segmenter.segment(text)].map((g) => g.index))
      if (offset < text.length) expect(bounds.has(offset), at).toBe(true)
    }
    expect(cut.ellipsis, at).toBe(!atEnd)
    // A word cut steps back past a comma or an open quote, unless every
    // word it could end on is such a word.
    if (cut.ellipsis) {
      const last = words[cut.words - 1]!
      // The words it may end on: not before the minimum above.
      const choices = words.slice(Math.max(before, enough - 1), cut.words)
      const bad = (w: string) => afterComma(w) || opensUnclosed(w)
      if (!choices.every(bad))
        expect(bad(last), `${at} last=${last}`).toBe(false)
    }
    // Reading goes on in the paragraph where the cut ends.
    expect(cut.nextParagraph, at).toBe(cut.words >= total ? all.length - 1 : p)
    if (cut.words < total)
      expect(cut.peek.split(' ')[0], at).toBe(words[cut.words])
  })
}

const run = (n: number) =>
  Array.from({ length: n }, (_, i) => `Word${i}`).join(' ')
const S9 = 'The ledger sat in the drawer under the bread.'

/** 5,000 seeded random articles of 2 to 6 paragraphs, in ten batches. */
const BATCHES: string[][][] = Array.from({ length: 10 }, () =>
  Array.from({ length: 500 }, () => {
    const n = 2 + Math.floor(rnd() * 5)
    return Array.from({ length: n }, randomParagraph)
  })
)

describe('the shorter openings', () => {
  // The same 5,000 seeded articles every run, checked in ten batches so
  // each stays well inside the test time limit.
  test.each(BATCHES.map((batch, i) => [i + 1, batch] as const))(
    'hold every rule over seeded random articles, batch %i of 10',
    (_, batch) => {
      for (const ps of batch) check(ps)
    }
  )

  test.each([
    ['a 300-word sentence', [`${run(300)}.`, S9]],
    ['no punctuation', [run(120), run(50)]],
    ['only punctuation', ['. , ; ! ? … — “ ” ( )', '!!! ??? ...']],
    ['emoji and marks', [Array(80).fill('👩‍👩‍👧 é 🇮🇳').join(' ') + '.', S9]],
    ['right to left', [Array(40).fill('שלום עולם, مرحبا').join(' ') + '.', S9]],
    [
      'addresses',
      [Array(30).fill('see https://ex.com/a.b?c=1, then').join(' ') + '.', S9],
    ],
    ['nested quotes', [`“He said ‘(see [note] here’ and “${run(70)}”.”`, S9]],
    ['a first sentence of 60', [`${run(59)} end. ${run(30)}.`, S9]],
    ['a first sentence of 61', [`${run(60)} end. ${run(30)}.`, S9]],
    ['a first sentence of 20', [`${run(19)} end. ${run(60)}.`, S9]],
    ['fewer than 20 words', ['One two three.', 'Four five.']],
    ['a short first sentence, then a long one', [`Hi. ${run(80)}.`, S9]],
    [
      'a short first paragraph, then a long sentence',
      ['Hello there.', `${run(80)}.`, S9],
    ],
    ['every word with a comma', [Array(80).fill('a,').join(' ') + ' end.', S9]],
    ['a comma inside a closing quote', [`${run(19)} “yes,” ${run(60)}.`, S9]],
    ['a dash before an opening quote', [`${run(19)} —“dash ${run(60)}.`, S9]],
    ['a whole short article', ['Alpha beta gamma.', 'Delta.']],
  ])('hold every rule: %s', (_, ps) => check(ps))

  test('a short first sentence does not make a short opening', () => {
    const d = doc([`Hi. ${run(80)}.`, S9])
    const cuts = shorterOpeningsOf(d, openingOf(d)!)
    expect(cuts.map((c) => c.words)).toEqual([60, 35, 20])
    expect(cuts.every((c) => c.ellipsis)).toBe(true)
  })

  test('a word cut looks past closing quotes for a comma and past dashes for a quote', () => {
    const comma = doc([`${run(19)} “yes,” ${run(60)}.`, S9])
    expect(shorterOpeningsOf(comma, openingOf(comma)!)[2]!.words).toBe(19)
    const dash = doc([`${run(19)} —“dash ${run(60)}.`, S9])
    expect(shorterOpeningsOf(dash, openingOf(dash)!)[2]!.words).toBe(19)
  })

  test('a word cut never steps back below half its budget', () => {
    // Words 9 to 20 all end with a comma: the floor's cut (least 10) finds
    // no good word from 20 down to 10 and stays at 20.
    const words = Array.from({ length: 80 }, (_, i) =>
      i >= 8 && i < 20 ? `w${i},` : `w${i}`
    )
    const d = doc([`${words.join(' ')}.`, S9])
    expect(shorterOpeningsOf(d, openingOf(d)!)[2]!.words).toBe(20)
  })
})
