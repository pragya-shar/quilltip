// @vitest-environment happy-dom
/**
 * Quilltip is asked to read the network soon once, after Stellar testnet
 * confirmed a deposit, and for no other end of a request.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSheet, type OpenSheet } from './sheet'

// The fixture's wallet and network take up to 0.5 s a step.
vi.setConfig({ testTimeout: 20_000 })

declare const window: Window & {
  __wallet: { next: string; log: { woken: number; sent: string[] } }
}

let sheet: OpenSheet | null = null

afterEach(() => {
  sheet?.leave()
  sheet = null
  sessionStorage.clear()
})

async function addTen(s: OpenSheet) {
  await s.press('Review $10')
  await s.press('Add $10')
}

describe('asking Quilltip to read the network soon, from the sheet', () => {
  it('asks once after a confirmed deposit', async () => {
    sheet = await openSheet('connected')
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    await sheet.run(700)
    expect(window.__wallet.log.woken).toBe(1)
  })

  it('does not ask after a deposit Stellar testnet refused', async () => {
    sheet = await openSheet('connected')
    window.__wallet.next = 'poll-fail'
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('This did not go through.'),
      'said the deposit did not go through'
    )
    expect(window.__wallet.log.sent).toEqual(['deposit'])
    expect(window.__wallet.log.woken).toBe(0)
  })

  it('does not ask after a deposit Stellar testnet did not confirm in time', async () => {
    sheet = await openSheet('connected', () => ({
      poll: async () => 'TIMEOUT',
    }))
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('This timed out.'),
      'said the deposit timed out'
    )
    expect(window.__wallet.log.woken).toBe(0)
  })

  it('does not ask when the wallet declined, and nothing was sent', async () => {
    sheet = await openSheet('connected')
    window.__wallet.next = 'decline'
    await addTen(sheet)
    await sheet.until(
      () => sheet!.button('Review $10') !== null,
      'returned to the amounts'
    )
    expect(window.__wallet.log.sent).toEqual([])
    expect(window.__wallet.log.woken).toBe(0)
  })
})
