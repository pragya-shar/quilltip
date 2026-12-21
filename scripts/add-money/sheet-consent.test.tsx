// @vitest-environment happy-dom
/**
 * The reader's consent to cancel a withdrawal is the press itself. The
 * sheet passes on what the pressed button said and nothing it knows of a
 * withdrawal, so a press on a button that does not say "cancel the
 * withdrawal" can never cancel one, whatever the page reads.
 *
 * The review is a stand-in here with both presses on offer in every
 * state, so the press and the page can disagree: the real review never
 * lets them (sheet-review-press.test.tsx).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AddMoneyServices, StepFailure } from '@/lib/addMoney/services'
import { WITHDRAWAL_UNDER_WAY } from '@/lib/addMoney/words'
import { openSheet, type OpenSheet } from './sheet'

// The fixture's wallet and network take up to 0.5 s a step.
vi.setConfig({ testTimeout: 20_000 })

vi.mock('@/components/pocket/money/ReviewStep', async () => {
  const { createElement: h } = await import('react')
  return {
    ReviewStep: (props: {
      cancelsWithdrawal: boolean
      onPrimary: (press: { cancelsWithdrawal: boolean }) => void
      onChoice: (withQuickTips: boolean) => void
    }) =>
      h(
        'div',
        null,
        h(
          'p',
          null,
          props.cancelsWithdrawal
            ? 'The review names a withdrawal.'
            : 'The review names no withdrawal.'
        ),
        h(
          'button',
          { onClick: () => props.onPrimary({ cancelsWithdrawal: false }) },
          'Press: add'
        ),
        h(
          'button',
          { onClick: () => props.onPrimary({ cancelsWithdrawal: true }) },
          'Press: add and cancel the withdrawal'
        ),
        h(
          'button',
          { onClick: () => props.onChoice(false) },
          'Change the choice'
        )
      ),
  }
})
declare const window: Window & {
  __wallet: { next: string; log: { signed: string[]; sent: string[] } }
}

type Consent = Parameters<AddMoneyServices['approve']>[2]

let sheet: OpenSheet | null = null
let consents: Consent[] = []
/** The next approval or preparation fails with this, once. */
let failNext: { approve?: StepFailure; prepare?: StepFailure } = {}
/** The failure as the sheet's own module makes it, set once a sheet is open. */
let stepError: (failure: StepFailure) => Error = () => new Error('no sheet')

afterEach(() => {
  sheet?.leave()
  sheet = null
  consents = []
  failNext = {}
  sessionStorage.clear()
})

/** The fixture's approval, with the consent the sheet gave noted. */
const noted = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
  approve: (prepared, address, consent) => {
    consents.push(consent)
    return emulated.approve(prepared, address, consent)
  },
})

/** An extension, which signs on the press that chose it. */
const withExtension = (
  emulated: AddMoneyServices
): Partial<AddMoneyServices> => ({
  ...noted(emulated),
  wallets: async () => [
    {
      id: 'albedo',
      name: 'Albedo',
      access: 'installed',
      howToUse: 'Browser extension',
    },
  ],
})

/** An extension, and one approval or preparation that can fail. */
const failing = (emulated: AddMoneyServices): Partial<AddMoneyServices> => ({
  ...withExtension(emulated),
  approve: (prepared, address, consent) => {
    consents.push(consent)
    const failure = failNext.approve
    if (!failure) return emulated.approve(prepared, address, consent)
    failNext.approve = undefined
    return Promise.reject(stepError(failure))
  },
  prepare: (op, address) => {
    const failure = failNext.prepare
    if (!failure) return emulated.prepare(op, address)
    failNext.prepare = undefined
    return Promise.reject(stepError(failure))
  },
})

const toReview = async (s: OpenSheet, says: 'a' | 'no') => {
  await s.press('Review $10')
  await s.until(
    () => s.text().includes(`The review names ${says} withdrawal.`),
    `showed a review that names ${says} withdrawal`
  )
}

describe('the consent to cancel a withdrawal, from the press', () => {
  it('is not given by a press that does not say so, though the page reads a withdrawal: the wallet is never asked', async () => {
    sheet = await openSheet('closing&connected', noted)
    await toReview(sheet, 'a')
    await sheet.press('Press: add')
    await sheet.until(
      () => sheet!.text().includes(WITHDRAWAL_UNDER_WAY),
      'said a withdrawal is under way'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: false }])
    expect(sheet.text()).toContain(`${WITHDRAWAL_UNDER_WAY} Nothing was sent.`)
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  it('is given by the press that says so, and the deposit is sent', async () => {
    sheet = await openSheet('closing&connected', noted)
    await toReview(sheet, 'a')
    await sheet.press('Press: add and cancel the withdrawal')
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
  })

  it('is not given by a plain press with no withdrawal anywhere, and the deposit is sent', async () => {
    sheet = await openSheet('connected', noted)
    await toReview(sheet, 'no')
    await sheet.press('Press: add')
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: false }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
  })

  it('goes with the press through the wallet choice: an extension chosen after it signs on what that press said', async () => {
    sheet = await openSheet('closing', withExtension)
    await toReview(sheet, 'a')
    await sheet.press('Press: add and cancel the withdrawal')
    await sheet.press(/^A?Albedo/)
    await sheet.until(
      () => sheet!.text().includes('Added $10.00.'),
      'said the money was added'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(window.__wallet.log.sent).toEqual(['deposit'])
  })

  it('goes with the press through the wallet choice: a plain press stays plain, and the wallet is never asked to sign', async () => {
    sheet = await openSheet('closing', withExtension)
    await toReview(sheet, 'a')
    await sheet.press('Press: add')
    await sheet.press(/^A?Albedo/)
    await sheet.until(
      () => sheet!.text().includes(WITHDRAWAL_UNDER_WAY),
      'said a withdrawal is under way'
    )
    expect(consents).toEqual([{ cancelsWithdrawal: false }])
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })

  it('stays with the request it was made on: once that request is prepared again, an extension chosen for the new one signs nothing until the reader presses again', async () => {
    sheet = await openSheet('closing&connected', failing)
    const { StepError } = await import('@/lib/addMoney/services')
    stepError = (failure) => new StepError(failure)
    await toReview(sheet, 'a')
    // The press that cancels, on the first request. It fails before the
    // wallet is asked, and the request is prepared again: a new request,
    // with no press on it.
    failNext.approve = { kind: 'offline' }
    await sheet.press('Press: add and cancel the withdrawal')
    await sheet.press('Try again')
    await sheet.until(
      () => sheet!.text().includes('The review names a withdrawal.'),
      'showed the new review'
    )
    await sheet.run(700)
    // The new request is changed with no press on it, and that fails with
    // a wallet to connect again.
    failNext.prepare = { kind: 'locked', wallet: 'Albedo' }
    await sheet.press('Change the choice')
    await sheet.press('Connect again')
    await sheet.press(/^A?Albedo/)
    await sheet.until(
      () =>
        sheet!.text().includes('The review names a withdrawal.') ||
        consents.length > 1,
      'showed the review again'
    )
    await sheet.run(700)
    // Only the first press asked for an approval. The new request waits
    // for a press of its own.
    expect(consents).toEqual([{ cancelsWithdrawal: true }])
    expect(sheet.text()).toContain('The review names a withdrawal.')
    expect(window.__wallet.log.signed).toEqual([])
    expect(window.__wallet.log.sent).toEqual([])
  })
})
