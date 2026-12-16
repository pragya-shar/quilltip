import { describe, expect, it, vi } from 'vitest'

const { fetchQuery } = vi.hoisted(() => ({ fetchQuery: vi.fn() }))
vi.mock('convex/nextjs', () => ({ fetchQuery }))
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
      priceAt: 0,
      priceMaxAgeMs: 60_000,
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

describe('the line read on the server, within its time limit', () => {
  const terms = {
    perTipCents: 500,
    minTipCents: 10,
    quickTipMaxCents: 500,
    defaultTipCents: 100,
    priceUsd: 0.1,
  }
  it('in time: the amount; late or failed: no amount, never a wait', async () => {
    const { deskWorthLine } = await import('../../lib/drafts/deskWorth')
    fetchQuery.mockResolvedValueOnce(terms)
    expect(await deskWorthLine(200)).toBe('Write something worth a dollar.')
    fetchQuery.mockReturnValueOnce(new Promise(() => {}))
    vi.useFakeTimers()
    try {
      const line = vi.fn()
      void deskWorthLine(50).then(line)
      await vi.advanceTimersByTimeAsync(49)
      expect(line).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(line).toHaveBeenCalledWith('Write something worth reading.')
    } finally {
      vi.useRealTimers()
    }
    fetchQuery.mockRejectedValueOnce(new Error('down'))
    expect(await deskWorthLine(200)).toBe('Write something worth reading.')
    // No tips offered here: no amount.
    fetchQuery.mockResolvedValueOnce(null)
    expect(await deskWorthLine(200)).toBe('Write something worth reading.')
  })
})
