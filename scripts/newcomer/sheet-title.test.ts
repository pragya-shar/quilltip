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
  it('names the line when a line is chosen, without the amount', () => {
    expect(title(intent('Tomás Reyes', true))).toBe('Tip this line')
  })

  it('names the writer as the tip bar does (system/money/tip firstName)', () => {
    for (const writer of [
      'Tomás Reyes',
      '🌿 Mara Ito',
      'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
      'Wolfeschlegelsteinhausen Smith',
    ])
      expect(title(intent(writer))).toBe(`Tip ${firstName(writer)}`)
    expect(title(intent('🌿 Mara Ito'))).toBe('Tip Mara')
    expect(title(intent('mara@example.com'))).toBe('Tip the writer')
  })

  it('falls back when the intent cannot be read', () => {
    expect(title(null)).toBe('Tip on Quilltip')
    expect(title(intent(''))).toBe('Tip on Quilltip')
    expect(title(intent('x'.repeat(121)))).toBe('Tip on Quilltip')
  })
})
