import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { EarningsSection } from '../../components/pocket/EarningsSection'
import Withdraw from '../../components/pocket/sheets/Withdraw'
import { PocketSourceContext, unwiredSource } from '../../lib/pocket/source'
import { fakePayments } from '../../lib/payments/fake'
import {
  WALLET_COLLECT_LABEL,
  walletCollectLine,
  type WithdrawalJob,
  type WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

vi.mock('../../components/pocket/pocket.css', () => ({}))
vi.mock('../../components/pocket/money/addMoney.css', () => ({}))
vi.mock('../../components/pocket/money/claim.css', () => ({}))

const { earnings } = fakePayments('ready')
const address = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const walletAddress = 'GDEF' + 'X'.repeat(48) + 'QRST'
const jobId = 'withdrawal' as WithdrawalJob
const status = (state: WithdrawalStatus['state']): WithdrawalStatus => ({
  state,
  address,
  amountBaseUnits: earnings.exact!.available,
  reason: null,
  jobId: state === 'ready' ? null : jobId,
  canRequest: state === 'ready',
})

function renderWithdrawal(
  child: ReactElement,
  current?: WithdrawalStatus,
  latest = current
) {
  return renderToStaticMarkup(
    createElement(
      PocketSourceContext.Provider,
      {
        value: {
          ...unwiredSource,
          useEarnings: () => earnings,
          useWithdraw: () => ({
            status: current,
            entry: current,
            latest,
            walletAddress,
            updating: false,
            receipt:
              current?.state === 'received'
                ? { display: '$0.6825', spoken: undefined }
                : null,
            open: vi.fn(),
            start: async () => {},
          }),
        },
      },
      child
    )
  )
}

function sheet(state?: WithdrawalStatus['state']) {
  return renderWithdrawal(
    createElement(Withdraw, { close: vi.fn(), props: {} }),
    state ? status(state) : undefined
  )
}

it('shows the confirmed backend address instead of the wallet profile address', () => {
  const html = sheet('ready')
  expect(html).toContain('GABC…WXYZ')
  expect(html).not.toContain('GDEF…QRST')
  expect(html).not.toContain(address)
})

it('states receipt only after the job is received', () => {
  const message = 'Received. $0.6825 is in your wallet.'
  expect(sheet('received')).toContain(message)
  for (const phase of [
    'ready',
    'sending',
    'checking',
    'not_sent',
    'unconfirmed',
    'claimed_elsewhere',
  ] as const) {
    expect(sheet(phase)).not.toContain('Received.')
  }
  expect(sheet()).toContain('Loading withdrawal…')
  expect(sheet('checking')).toContain('Checking…')
})

it.each(['off', 'not_eligible'] as const)(
  'keeps live %s guidance inline while allowing an in-progress withdrawal to reopen',
  (state) => {
    const balance = createElement(EarningsSection, {
      earnings,
      headingLevel: 2,
    })
    const unavailable = { ...status(state), jobId: null }
    const closed = renderWithdrawal(balance, status('received'), unavailable)
    // Off, a classic wallet with earnings: its own wallet withdraws.
    expect(closed).toContain(
      state === 'off'
        ? walletCollectLine
        : 'Withdrawing is not available right now. Your earnings stay here.'
    )
    expect(closed.includes(WALLET_COLLECT_LABEL)).toBe(state === 'off')
    expect(closed).not.toContain('View withdrawal')
    const open = renderWithdrawal(balance, status('checking'), unavailable)
    expect(open).toContain('View withdrawal')
    expect(open).not.toContain(WALLET_COLLECT_LABEL)
  }
)
