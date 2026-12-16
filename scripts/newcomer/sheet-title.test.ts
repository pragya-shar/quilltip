import { describe, expect, it } from 'vitest'
import { FALLBACK_TITLE, firstTipTitle } from '@/components/newcomer/title'
import { sheets } from '@/shell/sheets/newcomer'
import { firstName } from '@/system/money/firstName'

const declared = (props: unknown) =>
  (sheets['first-tip']!.title as (p: unknown) => string)(props)

const intent = (writer: string, passage = false) => ({
  kind: 'tip',
  writer,
  amount: { cents: 100, display: '$1.00', short: '$1' },
  ...(passage ? { passage: { text: 'A line.' } } : {}),
})

describe('the first tip sheet title', () => {
  it('names the line when a line is chosen, without the amount', () => {
    expect(firstTipTitle(intent('Tomás Reyes', true))).toBe('Tip this line')
  })

  it('names the writer as the tip bar does (system/money/firstName)', () => {
    for (const writer of [
      'Tomás Reyes',
      '🌿 Mara Ito',
      'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
      'Wolfeschlegelsteinhausen Smith',
    ])
      expect(firstTipTitle(intent(writer))).toBe(`Tip ${firstName(writer)}`)
    expect(firstTipTitle(intent('🌿 Mara Ito'))).toBe('Tip Mara')
    expect(firstTipTitle(intent('mara@example.com'))).toBe('Tip the writer')
  })

  it('falls back when the intent cannot be read', () => {
    expect(firstTipTitle(null)).toBe(FALLBACK_TITLE)
    expect(firstTipTitle(intent(''))).toBe(FALLBACK_TITLE)
    expect(firstTipTitle(intent('x'.repeat(121)))).toBe(FALLBACK_TITLE)
  })

  it('is drawn before the sheet loads from the title its opener passed', () => {
    expect(
      declared({ intent: intent('Tomás Reyes'), title: 'Tip Tomás' })
    ).toBe('Tip Tomás')
    expect(declared({ intent: intent('Tomás Reyes') })).toBe(FALLBACK_TITLE)
    expect(declared(null)).toBe(FALLBACK_TITLE)
  })
})
