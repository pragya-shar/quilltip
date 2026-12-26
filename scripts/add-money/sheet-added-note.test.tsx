// @vitest-environment happy-dom
/**
 * The note the Add money sheet leaves for the balance page, "$10.00 added
 * on Stellar testnet": written when Stellar testnet confirmed the deposit,
 * and for no other end of a request. A deposit the network refused, or
 * one it did not confirm in time, is never said to be added, in the sheet
 * or under the balance.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openSheet, type OpenSheet } from './sheet'

// The fixture's wallet and network take up to 0.5 s a step.
vi.setConfig({ testTimeout: 20_000 })

let sheet: OpenSheet | null = null

afterEach(() => {
  sheet?.leave()
  sheet = null
  sessionStorage.clear()
})

/** From the amounts to the wallet's approval of $10, money only (from
 * the balance, quick tips are off until the reader turns them on). */
async function addTen(s: OpenSheet) {
  await s.press('Review $10')
  await s.press('Add $10')
}

declare const window: Window & { __wallet: { next: string; log: unknown } }

describe('the note of a deposit, for the balance page', () => {
  it('is written when Stellar testnet confirmed the deposit', async () => {
    sheet = await openSheet('connected')
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(sheet.addedNote()).toMatchObject({
      hash: 'tx-deposit',
      cents: 1000,
    })
  })

  it('is not written for a deposit Stellar testnet refused, and the sheet does not say added', async () => {
    sheet = await openSheet('connected')
    window.__wallet.next = 'poll-fail'
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('This did not go through,'),
      'said the deposit did not go through'
    )
    expect(sheet.text()).not.toContain('Added')
    expect(sheet.addedNote()).toBeNull()
    // Nor later: nothing follows the failure.
    await sheet.run(700)
    expect(sheet.text()).not.toContain('Added')
    expect(sheet.addedNote()).toBeNull()
  })

  it('is not written for a deposit Stellar testnet did not confirm in time', async () => {
    sheet = await openSheet('connected', () => ({
      poll: async () => 'TIMEOUT',
    }))
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('This timed out.'),
      'said the deposit timed out'
    )
    expect(sheet.text()).not.toContain('Added')
    expect(sheet.addedNote()).toBeNull()
  })

  it('is written for a confirmed deposit when the reader closed the sheet first', async () => {
    sheet = await openSheet('connected')
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('Waiting for Stellar testnet to confirm.'),
      'showed the deposit as waiting for its confirmation'
    )
    sheet.leave()
    await sheet.run(1_200)
    expect(sheet.addedNote()).toMatchObject({ hash: 'tx-deposit' })
  })

  it('is not written for a refused deposit when the reader closed the sheet first', async () => {
    sheet = await openSheet('connected')
    window.__wallet.next = 'poll-fail'
    await addTen(sheet)
    await sheet.until(
      () => sheet!.text().includes('Waiting for Stellar testnet to confirm.'),
      'showed the deposit as waiting for its confirmation'
    )
    sheet.leave()
    // The poll runs on with the sheet closed, and finds the failure.
    await sheet.run(1_200)
    expect(sheet.addedNote()).toBeNull()
  })
})
