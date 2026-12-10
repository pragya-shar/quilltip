import { expect, test } from 'vitest'
import {
  cardSizeStep,
  shareCardContent,
  wrapCardText,
} from '../../components/read/shareCardModel'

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
  })
})
