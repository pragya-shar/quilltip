import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import Withdraw from '../../components/pocket/sheets/Withdraw'
import { PocketSourceContext, unwiredSource } from '../../lib/pocket/source'
import { fakePayments } from '../../lib/payments/fake'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../lib/pocket/withdrawal'

vi.mock('../../components/pocket/pocket.css', () => ({}))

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

function sheet(state?: WithdrawalStatus['state']) {
  const current = state ? status(state) : undefined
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
            latest: current,
            walletAddress,
            receipt:
              state === 'received'
                ? { display: '$0.6825', spoken: undefined }
                : null,
            open: vi.fn(),
            start: async () => {},
          }),
        },
      },
      createElement(Withdraw, { close: vi.fn(), props: {} })
    )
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
