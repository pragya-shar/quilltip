import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { EarningsSection } from '../../components/pocket/EarningsSection'
import Withdraw from '../../components/pocket/sheets/Withdraw'
import { PocketSourceContext, unwiredSource } from '../../lib/pocket/source'
import { fakePayments } from '../../lib/payments/fake'
import { formatMoney, formatTokenAmount } from '../../lib/payments/money'
import { EARNINGS_WITHDRAW_LABEL } from '../../components/pocket/copy'
import {
  passkeyWithdrawalLater,
  walletCollectLine,
  type WithdrawalJob,
  type WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

vi.mock('../../components/pocket/pocket.css', () => ({}))
vi.mock('../../components/pocket/money/addMoney.css', () => ({}))
vi.mock('../../components/pocket/money/claim.css', () => ({}))

const { earnings, writerActivity: received } = fakePayments('ready')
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
  latest = current,
  passkey = false,
  read = earnings
) {
  return renderToStaticMarkup(
    createElement(
      PocketSourceContext.Provider,
      {
        value: {
          ...unwiredSource,
          format: { money: formatMoney, token: formatTokenAmount },
          usePasskeyAccount: () => passkey,
          useEarnings: () => read,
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
      received,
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
    expect(closed.includes(EARNINGS_WITHDRAW_LABEL)).toBe(state === 'off')
    expect(closed).not.toContain('View withdrawal')
    const open = renderWithdrawal(balance, status('checking'), unavailable)
    expect(open).toContain('View withdrawal')
    expect(open).not.toContain(EARNINGS_WITHDRAW_LABEL)
  }
)

it('offers a passkey account no wallet withdrawal, even with a classic wallet linked', () => {
  // The account kind decides, not the address: a passkey profile with a
  // G address is still a passkey account.
  const off = { ...status('off'), jobId: null }
  const section = renderWithdrawal(
    createElement(EarningsSection, { earnings, received, headingLevel: 2 }),
    off,
    off,
    true
  )
  expect(section).toContain(passkeyWithdrawalLater)
  expect(section).not.toContain(EARNINGS_WITHDRAW_LABEL)
  expect(section).not.toContain(walletCollectLine)
  const opened = renderWithdrawal(
    createElement(Withdraw, { close: vi.fn(), props: {} }),
    off,
    off,
    true
  )
  expect(opened).not.toContain('data-sheet="earnings-withdraw"')
  expect(opened).not.toContain('Checking your earnings')
})

it('shows the withdrawal in its own token alone while the dollars also count another asset', () => {
  // A figure is drawn in parts: read it without the spaces between them.
  const drawn = (text: string) => text.replace(/\s+/g, '')
  const token = drawn(formatTokenAmount(earnings.exact!.available))
  const dollars = earnings.available!.display
  const texts = (read: typeof earnings) => {
    const text = (child: ReactElement) =>
      drawn(
        renderWithdrawal(
          child,
          status('ready'),
          status('ready'),
          false,
          read
        ).replace(/<[^>]+>/g, ' ')
      )
    return {
      sheet: text(createElement(Withdraw, { close: vi.fn(), props: {} })),
      section: text(
        createElement(EarningsSection, {
          earnings: read,
          received,
          headingLevel: 2,
        })
      ),
    }
  }
  const one = texts(earnings)
  expect(one.sheet).toContain(dollars)
  expect(one.sheet).not.toContain(token)
  expect(one.section).not.toContain(token)
  const mixed = texts({ ...earnings, availableMixed: true })
  expect(mixed.sheet).toContain(token)
  expect(mixed.sheet).not.toContain('$')
  expect(mixed.section).toContain(token)
})
