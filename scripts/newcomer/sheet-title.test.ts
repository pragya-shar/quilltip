import { describe, expect, it } from 'vitest'
import { sheets } from '@/shell/sheets/newcomer'

const title = (props: unknown) =>
  (sheets['first-tip']!.title as (p: unknown) => string)(props)

const intent = (writer: string, passage = false) => ({
  intent: {
    kind: 'tip',
    writer,
    amount: { cents: 100, display: '$1.00', short: '$1' },
    ...(passage ? { passage: { text: 'A line.' } } : {}),
  },
})

describe('the first tip sheet title, drawn before its code loads', () => {
  it('names the line when a line is chosen', () => {
    expect(title(intent('Tomás Reyes', true))).toBe('Tip this line $1')
  })

  it('names the writer by the first word that has a letter', () => {
    for (const [writer, said] of [
      ['Tomás Reyes', 'Tomás'],
      ['  Jo  ', 'Jo'],
      ['Aleksandra Wiśniewska-Kowalczyk, for the reading circle', 'Aleksandra'],
      ['محمد بن عبد الرحمن الحسيني', 'محمد'],
      ['🌿 Mara Ito', 'Mara'],
      ['— 2 Mara', 'Mara'],
    ] as [string, string][])
      expect(title(intent(writer))).toBe(`Tip ${said} $1`)
  })

  it('says "the writer" for an address or a word over 20 characters', () => {
    for (const writer of [
      'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
      'mara＠example.com',
      'Wolfeschlegelsteinhausen Smith',
      '🌿 ✨',
    ])
      expect(title(intent(writer))).toBe('Tip the writer $1')
    // Twenty characters is still a name.
    expect(title(intent('Abcdefghijklmnopqrst X'))).toBe(
      'Tip Abcdefghijklmnopqrst $1'
    )
    // Characters as a reader sees them: e plus a combining accent is one,
    // and so is a family emoji.
    const accented = 'Rene\u0301e'.repeat(4) // 20 graphemes, 24 code points
    expect(title(intent(accented))).toBe(`Tip ${accented} $1`)
    const family = 'Ana👨‍👩‍👧' + 'b'.repeat(16) // 20 graphemes
    expect(title(intent(family))).toBe(`Tip ${family} $1`)
  })

  it('falls back when the intent cannot be read', () => {
    expect(title(null)).toBe('Tip on Quilltip')
    expect(title(intent(''))).toBe('Tip on Quilltip')
    expect(title(intent('x'.repeat(121)))).toBe('Tip on Quilltip')
  })
})
