import { describe, expect, it } from 'vitest'
import { worthLine } from '../../lib/drafts/deskWords'
import { defaultChoice, publicChoices } from '../../lib/payments/views'

describe('the empty desk names the amount a tip opens at', () => {
  it('in words a writer reads', () => {
    expect(worthLine(100)).toBe('Write something worth a dollar.')
    expect(worthLine(10)).toBe('Write something worth 10 cents.')
    expect(worthLine(500)).toBe('Write something worth $5.')
    expect(worthLine(null)).toBe('Write something worth reading.')
  })

  it('from the tip button’s own rule: today’s public terms open at a dollar', () => {
    const terms = {
      perTipCents: 500,
      minTipCents: 10,
      quickTipMaxCents: 500,
      defaultTipCents: 100,
      priceUsd: 0.1,
    }
    expect(worthLine(defaultChoice(publicChoices(terms)))).toBe(
      'Write something worth a dollar.'
    )
    // A cap under a dollar: the line follows the button.
    expect(
      worthLine(
        defaultChoice(
          publicChoices({ ...terms, perTipCents: 50, quickTipMaxCents: 50 })
        )
      )
    ).toBe('Write something worth 10 cents.')
  })
})
