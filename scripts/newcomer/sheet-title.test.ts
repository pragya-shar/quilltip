import { describe, expect, it } from 'vitest'
import { sheets } from '@/shell/sheets/newcomer'
import { firstName } from '@/system/money/tip'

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

  it('names the writer the way the tip bar does', () => {
    for (const writer of [
      'Tomás Reyes',
      'Tomás, the ledger',
      'Aleksandra Wiśniewska-Kowalczyk, for the reading circle',
      '  Jo  ',
      'محمد بن عبد الرحمن الحسيني',
      '🌿 Mara Ito',
      'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
    ])
      expect(title(intent(writer))).toBe(`Tip ${firstName(writer)} $1`)
  })

  it('falls back when the intent cannot be read', () => {
    expect(title(null)).toBe('Tip on Quilltip')
    expect(title(intent(''))).toBe('Tip on Quilltip')
    expect(title(intent('x'.repeat(121)))).toBe('Tip on Quilltip')
  })
})
