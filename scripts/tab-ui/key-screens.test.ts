// @vitest-environment happy-dom
/**
 * The older tab screens' key states, rendered: a key a request was sent
 * for offers nothing to finish, and a refusal that cannot be tried again
 * offers no Try again.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { TabDeviceKeys } from '../../components/tab/TabDeviceKeys'
import { TabOperationProgress } from '../../components/tab/TabOperationProgress'
import { TabTipOutcomeNotice } from '../../components/tab/TabTipOutcomeNotice'
import { FAILURE_COPY } from '../../lib/copy/payment-states'
import { TAB_KEYS, TAB_KEY_PROTECTION } from '../../lib/copy/tab'
import { refusalFromTabError } from '../../lib/payments/failures'
import type { MyTab } from '../../lib/tab-ui/types'
import type { OperationView } from '../../hooks/tab/useTabOperation'
import { READER, TAB } from '../tab/helpers'

vi.mock('@/components/payments/payments.css', () => ({}))
vi.mock('@/components/tab/tab.css', () => ({}))
vi.mock('@/components/payments/testnet-label.css', () => ({}))

const tab: MyTab = {
  tabContractId: TAB,
  readerAddress: READER,
  status: 'OPEN',
  confirmedBalance: '200000000',
  gift: '0',
  outstanding: '0',
  available: '200000000',
  acceptedToday: '0',
  acceptedDay: '2026-11-29',
  withdrawUnlockLedger: null,
  onChain: true,
  tipLimits: null,
  keys: [],
  pairs: [],
}

const keys = (sent: boolean) =>
  renderToStaticMarkup(
    createElement(TabDeviceKeys, {
      tab,
      device: { kind: 'pending', sent },
      localKeyIds: [],
      inPageKeyIds: [],
      protection: 'supported',
      clock: null,
      paused: false,
      quickTipsOff: false,
      busy: false,
      onNewKey: () => {},
      onRevoke: () => {},
    })
  )

describe('a key this browser made', () => {
  it('offers to finish it when no request was sent for it', () => {
    const html = keys(false)
    expect(html).toContain(TAB_KEYS.pendingAction)
    expect(html).toContain(TAB_KEYS.pendingDetail)
  })

  it('reads as confirming, with nothing to finish, once a request was sent', () => {
    const html = keys(true)
    expect(html).not.toContain(TAB_KEYS.pendingAction)
    expect(html).toContain(TAB_KEYS.sentDetail)
  })
})

describe('a refusal on the older screens', () => {
  it('explains the refused key and offers a wallet tip when available', () => {
    const html = renderToStaticMarkup(
      createElement(TabTipOutcomeNotice, {
        refusal: refusalFromTabError('TAB_KEY_UNPROTECTED'),
        outcome: null,
        manageHref: '/dashboard',
        walletAction: { onClick: () => {}, label: 'Tip with wallet' },
      })
    )
    expect(html).toContain(TAB_KEY_PROTECTION.refusedDetail)
    expect(html).toContain('Tip with wallet')
    expect(html).not.toContain(TAB_KEY_PROTECTION.offDetail)
  })

  const progress = (retryAllowed: boolean): OperationView => ({
    kind: 'progress',
    flow: 'tab-new-key',
    source: {
      tabOperation: null,
      tab: null,
      step: null,
      sent: false,
      poll: 'FAILED',
      declined: false,
    } as never,
    failure: FAILURE_COPY.quickTipsInProgress,
    retryAllowed,
    txHash: null,
    amount: null,
    cancelledWithdrawal: false,
    startedByUser: true,
  })
  const html = (retryAllowed: boolean) =>
    renderToStaticMarkup(
      createElement(TabOperationProgress, {
        view: progress(retryAllowed),
        onRetry: () => {},
        onDone: () => {},
      } as never)
    )

  it('offers Try again only when trying again can help', () => {
    expect(html(true)).toContain('Try again')
    expect(html(false)).not.toContain('Try again')
    expect(html(false)).toContain(FAILURE_COPY.quickTipsInProgress.detail)
  })
})

describe('a key on the tab while this browser’s keys are read', () => {
  const withKey = (localKeyIds: number[] | undefined) =>
    renderToStaticMarkup(
      createElement(TabDeviceKeys, {
        tab: {
          ...tab,
          keys: [
            {
              keyId: 4,
              publicKey: 'aa'.repeat(32),
              validUntilLedger: 2_000_000,
              spendLimit: '500000000',
              acceptedTotal: '0',
              revoked: false,
            },
          ] as MyTab['keys'],
        },
        device: { kind: 'ready', keyId: 4, renewSoon: false },
        localKeyIds,
        inPageKeyIds: localKeyIds,
        protection: 'supported',
        clock: null,
        paused: false,
        quickTipsOff: false,
        busy: false,
        onNewKey: () => {},
        onRevoke: () => {},
      })
    )

  it('names no device until they are known', () => {
    const html = withKey(undefined)
    expect(html).not.toContain(TAB_KEYS.otherDevice)
    expect(html).not.toContain(TAB_KEYS.thisDevice)
  })

  it('names this device once they are', () => {
    const html = withKey([4])
    expect(html).toContain(TAB_KEYS.thisDevice)
    expect(html).not.toContain(TAB_KEYS.otherDevice)
  })
})
