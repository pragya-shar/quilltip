// @vitest-environment happy-dom
/**
 * The review's buttons say what the reader agrees to, and each press
 * carries what its button said: only "… and cancel the withdrawal" agrees
 * to cancel one. "Keep the withdrawal" asks no wallet.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AddMoneyServices } from '@/lib/addMoney/services'
import {
  ReviewStep,
  type ReviewPress,
} from '@/components/pocket/money/ReviewStep'
import { openSheet, type OpenSheet } from './sheet'

// The fixture's wallet and network take up to 0.5 s a step.
vi.setConfig({ testTimeout: 20_000 })

declare const window: Window & {
  __wallet: { next: string; log: { signed: string[]; sent: string[] } }
  __chain: { startedUnseen: boolean }
}

let root: Root | null = null
let host: HTMLDivElement | null = null
let sheet: OpenSheet | null = null

afterEach(() => {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = null
  host = null
  sheet?.leave()
  sheet = null
  sessionStorage.clear()
})

/** The review alone, with every press noted. */
function review(cancelsWithdrawal: boolean) {
  const presses: ReviewPress[] = []
  const notNow = vi.fn()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root!.render(
      createElement(ReviewStep, {
        title: 'Add $10.00 to your balance.',
        stepLabel: null,
        rows: [],
        choice: 'none',
        withQuickTips: false,
        consent: null,
        cancelsWithdrawal,
        primary: 'Add $10',
        againLabel: 'Also set up quick tips',
        busy: false,
        onPrimary: (press) => presses.push(press),
        onChoice: () => {},
        onNotNow: notNow,
      })
    )
  )
  const names = () =>
    [...host!.querySelectorAll('button')].map((b) =>
      (b.textContent ?? '').trim()
    )
  const press = (name: string) =>
    act(() =>
      [...host!.querySelectorAll('button')]
        .find((b) => (b.textContent ?? '').trim() === name)!
        .click()
    )
  return { presses, notNow, names, press }
}

describe('the review’s buttons', () => {
  it('with no withdrawal under way, the one button that adds money agrees to cancel nothing', () => {
    const r = review(false)
    expect(r.names()).toEqual(['Add $10', 'Not now'])
    r.press('Add $10')
    expect(r.presses).toEqual([{ cancelsWithdrawal: false }])
  })

  it('with a withdrawal under way, the only button that adds money says it cancels the withdrawal, and its press agrees to that', () => {
    const r = review(true)
    expect(r.names()).toEqual([
      'Keep the withdrawal',
      'Add $10 and cancel the withdrawal',
    ])
    r.press('Add $10 and cancel the withdrawal')
    expect(r.presses).toEqual([{ cancelsWithdrawal: true }])
    expect(r.notNow).not.toHaveBeenCalled()
  })

  it('with a withdrawal under way, “Keep the withdrawal” agrees to nothing', () => {
    const r = review(true)
    r.press('Keep the withdrawal')
    expect(r.presses).toEqual([])
    expect(r.notNow).toHaveBeenCalledTimes(1)
  })
})

describe('the sheet with its own review, while a withdrawal is under way', () => {
  type Consent = Parameters<AddMoneyServices['approve']>[2]
  let consents: Consent[] = []
  const noted = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
    approve: (prepared, address, consent) => {
      consents.push(consent)
      return emulated.approve(prepared, address, consent)
    },
  })
  afterEach(() => {
    consents = []
  })

  it('sends the deposit with the reader’s consent when “… and cancel the withdrawal” is pressed', async () => {
    sheet = await openSheet('closing&connected', noted)
    await sheet.press('Review $10')
    await sheet.press('Add $10 and cancel the withdrawal')
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
  })

  it('asks no wallet and sends nothing when “Keep the withdrawal” is pressed', async () => {
    sheet = await openSheet('closing&connected', noted)
    await sheet.press('Review $10')
    await sheet.press('Keep the withdrawal')
    await sheet.until(() => sheet!.closed(), 'closed')
    await sheet.run(700)
    expect(consents).toEqual([])
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  it('names the withdrawal on a review whose request the network showed a wait for, though the balance read shows none', async () => {
    sheet = await openSheet('connected', noted)
    window.__chain.startedUnseen = true
    await sheet.press('Review $10')
    await sheet.until(
      () => sheet!.button('Add $10 and cancel the withdrawal') !== null,
      'offered the button that cancels the withdrawal'
    )
    expect(sheet.button('Add $10')).toBeNull()
    expect(sheet.button('Keep the withdrawal')).not.toBeNull()
  })
})
