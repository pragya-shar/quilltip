/**
 * Where marked words stand in an article now (`lib/passages/wordsNow.ts`),
 * and the address that points at them (`lib/passages/textVersion.ts`): the
 * right place, or a reason, and never a place that only looks right.
 */
import { describe, expect, test } from 'vitest'
import {
  canonicalText,
  highlightTextAt,
  identifyPassage,
  passageIndexOf,
  passageText,
  sentencesOf,
} from '../../lib/passages/sentences'
import {
  parseWordsAnchor,
  textVersion,
  wordsAnchor,
} from '../../lib/passages/textVersion'
import {
  PLACES_COMPARED,
  wordsNow,
  type MarkedWords,
} from '../../lib/passages/wordsNow'

const ARTICLE = 'article-1'

type Node = { type: string; [key: string]: unknown }
const text = (value: string): Node => ({ type: 'text', text: value })
const p = (...content: (string | Node)[]): Node => ({
  type: 'paragraph',
  content: content.map((part) =>
    typeof part === 'string' ? text(part) : part
  ),
})
const br: Node = { type: 'hardBreak' }
const doc = (...content: (string | Node)[]) => ({
  type: 'doc',
  content: content.map((block) =>
    typeof block === 'string' ? p(block) : block
  ),
})

function read(content: unknown) {
  const canonical = canonicalText(content)
  const sentences = sentencesOf(canonical)
  return { canonical, sentences, index: passageIndexOf(sentences) }
}

/** The words as a tip stores them: the `n`th place of `words` in the text. */
async function mark(
  content: unknown,
  words: string,
  { n = 0, stored }: { n?: number; stored?: string } = {}
): Promise<MarkedWords> {
  const { canonical, sentences } = read(content)
  let start = canonical.text.indexOf(words)
  for (let i = 0; i < n; i++) start = canonical.text.indexOf(words, start + 1)
  expect(start).toBeGreaterThanOrEqual(0)
  const end = start + words.length
  const id = await identifyPassage(ARTICLE, canonical, sentences, start, end)
  return {
    text: stored ?? passageText(canonical, start, end),
    startOffset: start,
    endOffset: end,
    passageId: id?.passageId ?? null,
    sameVersion: false,
  }
}

const now = (content: unknown, marked: MarkedWords) =>
  wordsNow(ARTICLE, read(content), marked)

/** What the answer points at, as the article has it. */
async function words(content: unknown, marked: MarkedWords) {
  const place = await now(content, marked)
  return place.at === 'here'
    ? read(content).canonical.text.slice(place.startOffset, place.endOffset)
    : place.at
}

const FERRY = doc(
  'The ferry left at six. Nobody waved.',
  'It cost four coins. Nobody waved.'
)

describe('the same version', () => {
  test('the place itself, and of words that stand twice the one tipped', async () => {
    const second = await mark(FERRY, 'Nobody waved.', { n: 1 })
    expect(await now(FERRY, { ...second, sameVersion: true })).toEqual({
      at: 'here',
      startOffset: second.startOffset,
      endOffset: second.endOffset,
    })
    const first = await mark(FERRY, 'Nobody waved.')
    expect(first.startOffset).toBeLessThan(second.startOffset)
    expect(await now(FERRY, { ...first, sameVersion: true })).toMatchObject({
      at: 'here',
      startOffset: first.startOffset,
    })
  })

  test.each([
    [
      'emoji before and in the words',
      doc('👩‍👩‍👧 One 🚢. Two 🚢 left.'),
      'Two 🚢 left.',
    ],
    ['right-to-left', doc('שלום לכולם. הספינה יצאה בשש.'), 'הספינה יצאה בשש.'],
    ['a combining accent', doc('Un cafe\u0301 noir. Deux.'), 'cafe\u0301 noir'],
    ['words in a sentence', doc('The ferry left at six.'), 'ferry left'],
    [
      'a heading',
      doc(
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [text('What it cost')],
        },
        'Four coins.'
      ),
      'What it cost',
    ],
    [
      'a list',
      doc({
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [p('One coin.')] },
          { type: 'listItem', content: [p('Two coins.')] },
        ],
      }),
      'Two coins.',
    ],
  ])('%s', async (_name, content, wanted) => {
    const marked = await mark(content, wanted)
    expect(await words(content, { ...marked, sameVersion: true })).toBe(wanted)
    // And found again with no trust in the offsets.
    expect(await words(content, marked)).toBe(wanted)
  })

  test('words across a hard break, however the break was stored', async () => {
    const content = doc(p('One line', br, 'and the next. End.'))
    const { canonical, sentences } = read(content)
    const start = 0
    const end = canonical.text.indexOf(' End.')
    const id = await identifyPassage(ARTICLE, canonical, sentences, start, end)
    for (const stored of [
      passageText(canonical, start, end),
      highlightTextAt(canonical, start, end),
    ])
      for (const sameVersion of [true, false])
        expect(
          await now(content, {
            text: stored,
            startOffset: start,
            endOffset: end,
            passageId: id!.passageId,
            sameVersion,
          })
        ).toEqual({ at: 'here', startOffset: start, endOffset: end })
  })

  test('offsets that hold other words are not believed', async () => {
    const marked = await mark(FERRY, 'It cost four coins.')
    expect(
      await words(FERRY, {
        ...marked,
        startOffset: 0,
        endOffset: 10,
        sameVersion: true,
      })
    ).toBe('It cost four coins.')
  })
})

describe('after an edit', () => {
  test('a sentence that moved is found where it is now', async () => {
    const marked = await mark(FERRY, 'It cost four coins.')
    const after = doc('New start. 🚢', 'It cost four coins.', 'The end.')
    expect(await words(after, marked)).toBe('It cost four coins.')
    expect(await now(after, marked)).not.toMatchObject({
      startOffset: marked.startOffset,
    })
  })

  test('words inside a sentence that moved', async () => {
    const marked = await mark(FERRY, 'four coins')
    expect(await words(doc('Before. It cost four coins.'), marked)).toBe(
      'four coins'
    )
  })

  test('the same words in another sentence are not taken for them', async () => {
    const marked = await mark(FERRY, 'four coins')
    // Its sentence is gone; the words stand once, in one nobody tipped.
    expect(await now(doc('He lost four coins.'), marked)).toEqual({
      at: 'changed',
    })
    // Its sentence stands, and another has the words too: its own is named.
    const both = doc('He lost four coins. It cost four coins.')
    const place = await now(both, marked)
    expect(place).toMatchObject({ at: 'here' })
    expect(place.at === 'here' && place.startOffset).toBeGreaterThan(20)
  })

  test('words twice in the one sentence, no version to say which', async () => {
    const content = doc('Row, row and row. End.')
    const marked = await mark(content, 'row', { n: 1 })
    expect(await now(content, marked)).toEqual({ at: 'twice' })
    expect(await now(content, { ...marked, sameVersion: true })).toMatchObject({
      at: 'here',
      startOffset: marked.startOffset,
    })
  })

  test('a sentence that got a twin', async () => {
    const marked = await mark(FERRY, 'It cost four coins.')
    expect(
      await now(doc('It cost four coins. It cost four coins.'), marked)
    ).toEqual({ at: 'twice' })
  })

  test('one of two equal sentences, when one of them is gone', async () => {
    // Which of the two was tipped is known; which one is left is not.
    for (const n of [0, 1]) {
      const marked = await mark(FERRY, 'Nobody waved.', { n })
      expect(
        await now(doc('It cost four coins. Nobody waved.'), marked)
      ).toEqual({ at: 'changed' })
      // Both still there, the text before them edited.
      expect(
        await now(
          doc('Early. The ferry left. Nobody waved. Nobody waved.'),
          marked
        )
      ).toEqual({ at: 'twice' })
    }
  })

  test('words that are gone, and words whose sentence was changed', async () => {
    const marked = await mark(FERRY, 'It cost four coins.')
    expect(await now(doc('It cost five coins.'), marked)).toEqual({
      at: 'gone',
    })
    const part = await mark(FERRY, 'four coins')
    expect(await now(doc('It cost only four coins.'), part)).toEqual({
      at: 'changed',
    })
    expect(await now({ type: 'doc', content: [] }, marked)).toEqual({
      at: 'gone',
    })
  })

  test('half of a character is not the words', async () => {
    const marked = await mark(doc('Un cafe noir.'), 'cafe')
    expect(await now(doc('Un cafe\u0301 noir.'), marked)).toEqual({
      at: 'gone',
    })
  })

  test('a passage with no sentence id is only ever found by its version', async () => {
    const marked = await mark(FERRY, 'It cost four coins.')
    for (const passageId of [null, 'legacy:abc']) {
      expect(await now(FERRY, { ...marked, passageId })).toEqual({
        at: 'changed',
      })
      expect(
        await now(FERRY, { ...marked, passageId, sameVersion: true })
      ).toMatchObject({ at: 'here' })
    }
  })

  test('words that stand very often are not looked at one by one', async () => {
    const many = doc('a b. '.repeat(PLACES_COMPARED + 50), 'This a b is mine.')
    const marked = await mark(many, 'a b', { n: PLACES_COMPARED + 50 })
    expect(await now(many, marked)).toEqual({ at: 'twice' })
    expect(await now(many, { ...marked, sameVersion: true })).toMatchObject({
      at: 'here',
      startOffset: marked.startOffset,
    })
  })

  test('no words, no place', async () => {
    const marked = await mark(FERRY, 'Nobody waved.')
    expect(await now(FERRY, { ...marked, text: ' ' })).toEqual({ at: 'gone' })
  })
})

describe('the address', () => {
  test('a version is letters and digits, and names one text', () => {
    const texts = [
      '',
      'a',
      'b',
      'ab',
      'ba',
      '🚢',
      'שלום',
      FERRY,
      'x'.repeat(90_000),
    ].map((value) => (typeof value === 'string' ? value : 'The ferry.'))
    const names = texts.map(textVersion)
    for (const name of names) expect(name).toMatch(/^[0-9a-z]{1,11}$/)
    expect(new Set(names).size).toBe(names.length)
    expect(textVersion('The ferry left.')).toBe(textVersion('The ferry left.'))
    expect(textVersion('The ferry left.')).not.toBe(
      textVersion('The ferry left!')
    )
  })

  test('is read back as it was written', () => {
    const place = { version: textVersion('text'), startOffset: 0, endOffset: 7 }
    expect(parseWordsAnchor(`#${wordsAnchor(place)}`)).toEqual(place)
  })

  test.each([
    '',
    '#',
    '#w-',
    '#w-abc-1',
    '#w-abc-7-7',
    '#w-abc-8-7',
    '#w-abc--1-7',
    '#w-ABC-1-7',
    '#w-abcdefghijkl-1-7',
    '#w-abc-1-12345678',
    '#w-abc-1-7-9',
    '#s-abc-1-7',
    'w-abc-1-7',
    '#w-abc-1.5-7',
  ])('%s is no place', (hash) => {
    expect(parseWordsAnchor(hash)).toBeNull()
  })
})
