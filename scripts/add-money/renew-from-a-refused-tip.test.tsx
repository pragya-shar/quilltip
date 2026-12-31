// @vitest-environment happy-dom
/**
 * The quick tips sheet as the bar opens it after a tip was refused for being
 * more than this device's approval has left: why it opened, one wallet
 * request, and the sheet closes over the line. It sends no tip.
 */
import { describe, expect, it, vi } from 'vitest'
import type { DeviceKey } from '@/lib/addMoney/services'
import {
  button,
  log,
  open,
  press,
  until,
  words,
  type Sheet,
} from './one-reader'

vi.mock('@/components/pocket/money/addMoney.css', () => ({}))

const sheet = (used: number): Sheet => ({
  name: `renewed with ${used} of 5 used`,
  search: `balance=20&device=ready&connected&price=1&limit=5&used=${used}`,
  confirm: 'Renew quick tips',
  async element(services, close) {
    const { createElement } = await import('react')
    const { QuickTipsFlow } =
      await import('@/components/pocket/money/QuickTipsFlow')
    return createElement(QuickTipsFlow, {
      services,
      heading: 'Renew quick tips on this device',
      tip: { cents: 300 } as never,
      limitReached: true,
      close,
    })
  },
})
const MOST = 'the most its approval allows'

describe('quick tips renewed from a refused tip', () => {
  it.each([
    [5, `This device has tipped ≈ $5.00, ${MOST}.`],
    [3, 'Used 3 of 5 XLM (≈ $3.00 of $5.00).'],
    [0, 'Used 0 of 5 XLM (≈ $0.00 of $5.00).'],
  ])('%s of 5 used: "%s"', async (used, why) => {
    const renew = sheet(used)
    await open(renew)
    await until(() => expect(button(renew.confirm)).toBeTruthy())
    expect(words()).toContain(why)
    expect(words().includes(MOST)).toBe(used === 5)
    await press(renew.confirm)
    await until(() => expect(log.closed).toBe(1))
    expect(log.asked).toHaveLength(1)
    expect(log.sent).toHaveLength(1)
    // It held presses for a second as it closed: not in the next case.
    const { pressesHeld, resetPresses } = await import('@/system/pressGuard')
    expect(pressesHeld()).toBe(true)
    resetPresses()
  })

  const without =
    (field: 'acceptedTotal' | 'spendLimit') => (key: DeviceKey) => [
      { ...key, [field]: null },
    ]
  it.each([
    ['its key is not in the list yet', () => []],
    ['the list does not say what is used', without('acceptedTotal')],
    ['the list does not say the limit', without('spendLimit')],
  ])('%s: the sheet names no figure', async (_, as) => {
    const renew = sheet(3)
    const seen = new WeakMap()
    await open(renew, (emulated) => ({
      useReading() {
        const reading = emulated.useReading()
        if (!reading) return reading
        if (!seen.has(reading))
          seen.set(reading, { ...reading, keys: reading.keys.flatMap(as) })
        return seen.get(reading)
      },
    }))
    await until(() => expect(button(renew.confirm)).toBeTruthy())
    expect(words()).toContain('Renew quick tips on this deviceQuick tips: tip')
    expect(words()).not.toMatch(/Used \d|has tipped/)
  })
})
