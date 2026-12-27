import { expect, test, vi } from 'vitest'
import {
  cardCredit,
  cardSizeStep,
  cardTextRun,
  shareCardContent,
  wrapCardText,
} from '../../components/read/shareCardModel'

// Every width measured and every character checked reads the glyph table, so
// its reads count the work a text costs, on any machine.
const glyphs = vi.hoisted(() => ({ reads: 0 }))
vi.mock('@/system/fonts/cards/advances.json', async (importOriginal) => {
  const { default: advances } = await importOriginal<{ default: object }>()
  return {
    default: new Proxy(advances, {
      get(table, character, receiver) {
        glyphs.reads++
        return Reflect.get(table, character, receiver)
      },
    }),
  }
})

test.each([
  ['Stillness', 0],
  ['The morning came quietly through the blinds.', 1],
  [
    'The morning came quietly through the blinds. She waited for the street to stir, then opened her book.',
    2,
  ],
  ['The morning came quietly through the blinds. '.repeat(8), 3],
])('picks a reading size for %s', (text, step) => {
  expect(cardSizeStep(text)).toBe(step)
})

test('fits the final ellipsis without leaving a partial word', () => {
  expect(wrapCardText('still water runs deep', 5.5, 1)).toEqual(['still…'])
  expect(wrapCardText('small waves', 6, 3)).toEqual(['small waves'])
})

test('keeps an unbroken word within the measure', () => {
  const lines = wrapCardText('W'.repeat(60), 10, 2)
  expect(lines).toHaveLength(2)
  expect(lines[1]).toMatch(/^W+…$/)
})

test('a changed share leads with the title and has no marker or repeated title', () => {
  expect(
    shareCardContent({
      status: 'changed',
      article: {
        id: 'article',
        title: 'The Morning Street',
        writerName: 'Yasmin Patel',
        slug: 'the-morning-street',
        href: '/yasmin/the-morning-street',
      },
      passage: null,
    })
  ).toEqual({
    text: 'The Morning Street',
    marked: false,
    writer: 'Yasmin Patel',
    title: null,
    wordmark: 'Quilltip',
  })
})

test('a text of the Library is marked as one', () => {
  const card = shareCardContent({
    status: 'changed',
    article: {
      id: 'article',
      title: 'Landfalls and Departures',
      writerName: 'Joseph Conrad',
      library: true,
      slug: 'landfalls-and-departures',
      href: '/an_account/landfalls-and-departures',
    },
    passage: null,
  })
  expect(card.writer).toBe('Joseph Conrad')
  expect(card.wordmark).toBe('Quilltip Library')
})

const unsupported = [
  ['Devanagari', 'नदी के किनारे 🌿 हिंदी में लिखी पंक्ति'],
  ['Arabic', 'تغيّر لون النهر عند الفجر.'],
  ['Hebrew', 'הנהר שינה את צבעו עם שחר.'],
  ['Chinese', '清晨，河水变了颜色。'],
  ['Japanese', '夜明けに川の色が変わった。'],
  ['Korean', '새벽이 되자 강물의 색이 바뀌었다.'],
  ['Cyrillic', 'На рассвете река изменила цвет.'],
  ['Greek', 'Ο ποταμός άλλαξε χρώμα την αυγή.'],
  ['Thai', 'แม่น้ำเปลี่ยนสีเมื่อรุ่งสาง'],
] as const

const share = (text: string, title: string, writerName = 'Yasmin Patel') => ({
  status: 'exact' as const,
  article: {
    id: 'article',
    title,
    writerName,
    slug: 'river',
    href: '/yasmin/river',
  },
  passage: {
    passageId: 'line',
    text,
    startOffset: 0,
    endOffset: text.length,
    sentenceStart: 0,
    sentenceEnd: 0,
  },
})

test.each(unsupported)(
  'a line with unsupported %s uses the article title',
  (_, line) => {
    expect(shareCardContent(share(line, 'The River'))).toEqual({
      text: 'The River',
      marked: false,
      writer: 'Yasmin Patel',
      title: null,
      wordmark: 'Quilltip',
    })
  }
)

test('when the title and line are both unsupported, no fields appear', () => {
  expect(shareCardContent(share('River 河', '川の夜明け'))).toEqual({
    text: null,
    marked: false,
    writer: null,
    title: null,
    wordmark: 'Quilltip',
  })
})

test('checks credits separately and rejects directional controls', () => {
  expect(
    shareCardContent(share('The river rose.', 'River \u202eDawn', '李明'))
  ).toEqual({
    text: 'The river rose.',
    marked: true,
    writer: null,
    title: null,
    wordmark: 'Quilltip',
  })
})

test.each([
  ['family joined with zero-width joiners', '👩‍👩‍👧‍👦'],
  ['heart on fire', '❤️‍🔥'],
  ['skin-tone modifier', '👍🏽'],
  ['regional-indicator flag', '🇮🇳'],
  ['lone regional indicator', '🇮'],
  [
    'tag flag',
    '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}',
  ],
])('falls back to the title for a %s', (_, emoji) => {
  expect(shareCardContent(share(`The river ${emoji}`, 'The River'))).toEqual({
    text: 'The River',
    marked: false,
    writer: 'Yasmin Patel',
    title: null,
    wordmark: 'Quilltip',
  })
})

test('shows the wordmark when the title also needs unsupported shaping', () => {
  expect(shareCardContent(share('क्षत्रिय श्री प्रेम', 'नदी का गीत'))).toEqual({
    text: null,
    marked: false,
    writer: null,
    title: null,
    wordmark: 'Quilltip',
  })
})

test('keeps an individual covered emoji', () => {
  const line = 'On the banks of the river 🌿'
  expect(shareCardContent(share(line, 'The River')).text).toBe(line)
})

test.each(['line', 'title', 'writer name'] as const)(
  'fits a 20,000-character %s without measuring it again and again',
  (field) => {
    const measure = 40
    const maxLines = 7
    const text = 'M'.repeat(20_000)
    // Four characters per em is more than enough of this input to fill the
    // measured space, even at the maximum number of lines.
    const bounded = text.slice(
      0,
      measure * 4 * (field === 'line' ? maxLines : 1)
    )
    function visible(value: string) {
      const content = shareCardContent(
        share(
          field === 'line' ? value : 'The river rose.',
          field === 'title' ? value : 'The River',
          field === 'writer name' ? value : 'Yasmin Patel'
        )
      )
      if (field === 'line')
        return wrapCardText(content.text!, measure, maxLines)
      return cardCredit(
        field === 'title' ? content.title! : content.writer!,
        measure
      )
    }
    const expected = visible(bounded)
    glyphs.reads = 0
    const actual = visible(text)
    // Checking that the card can draw a character takes two reads. Past that,
    // only the characters that can fit are measured, never the whole text.
    expect(glyphs.reads).toBeGreaterThanOrEqual(2 * text.length)
    expect(glyphs.reads).toBeLessThan(3 * text.length)
    expect(actual).toEqual(expected)
    expect(actual.at(-1)).toMatch(/…$/u)
  }
)

test('uses single spaces throughout a line and a credit', () => {
  const content = shareCardContent(
    share(
      'In the valley,  some mornings',
      'The River',
      'Montgomery\t Fitzwilliam'
    )
  )
  expect(content).toMatchObject({
    text: 'In the valley, some mornings',
    writer: 'Montgomery Fitzwilliam',
  })
  expect(cardTextRun(content.text!)).toBe(
    'In\u00a0the\u00a0valley,\u00a0some\u00a0mornings'
  )
  expect(cardTextRun(content.writer!)).toBe('Montgomery\u00a0Fitzwilliam')
})

test('a long credit ends with an ellipsis directly after the last glyph', () => {
  const credit = cardCredit('Montgomery Fitzwilliam Valentina de la Cruz', 10)
  expect(credit).toMatch(/\S…$/u)
})

test('a grapheme must be covered by the face that draws its first character', () => {
  expect(shareCardContent(share('The river 1️⃣', 'The River'))).toMatchObject({
    text: 'The River',
    marked: false,
  })
  expect(shareCardContent(share('The river ☕️', 'The River')).text).toBe(
    'The river ☕️'
  )
})
