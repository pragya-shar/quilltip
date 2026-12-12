import { useSyncExternalStore } from 'react'
import type { PocketSource } from '../../../lib/pocket/source'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../../lib/pocket/withdrawal'

const address = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const passkeyAddress = 'CABC' + 'X'.repeat(48) + 'WXYZ'
const jobId = 'fixture-withdrawal' as WithdrawalJob

export function withdrawalFixture(
  params: URLSearchParams,
  amountBaseUnits: string
): PocketSource['useWithdraw'] {
  const passkey = params.has('passkey') && params.get('passkey') !== 'loading'
  const mode = params.get('withdraw') ?? (passkey ? 'passkey' : 'off')
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const state = (
    name: WithdrawalStatus['state'],
    extra: Partial<WithdrawalStatus> = {}
  ): WithdrawalStatus => ({
    state: name,
    address,
    amountBaseUnits,
    jobId: null,
    reason: null,
    canRequest: false,
    ...extra,
  })
  const off = state('off', { address: null, amountBaseUnits: null })
  const ready = state('ready', { canRequest: true })
  const failed = state('failed', {
    jobId,
    canRequest: true,
    reason: 'transfer_failed',
  })
  const initial: Record<string, WithdrawalStatus> = {
    off,
    'off-no-wallet': off,
    allowance: state('not_eligible', { reason: 'allowance_unavailable' }),
    passkey: state('not_eligible', {
      address: passkeyAddress,
      reason: 'classic_wallet_required',
    }),
    'nothing-ready': state('nothing_ready', { amountBaseUnits: '0' }),
    ready,
    refill: ready,
    'request-fails': ready,
    sending: state('sending', { jobId }),
    checking: state('checking', { jobId }),
    received: state('received', { jobId }),
    'claimed-elsewhere': state('claimed_elsewhere', { jobId }),
    held: state('held', { jobId, reason: 'wallet_changed' }),
    failed,
    'failed-no-retry': { ...failed, canRequest: false },
  }
  let latest = initial[mode] ?? off
  const jobs = new Map<WithdrawalJob, WithdrawalStatus>()
  if (latest.jobId) jobs.set(latest.jobId, latest)
  let requests = 0

  function publish(next: WithdrawalStatus) {
    if (next.jobId) jobs.set(next.jobId, next)
    latest =
      mode === 'refill' && next.state === 'received'
        ? { ...ready, amountBaseUnits: '10000000' }
        : next
    listeners.forEach((listener) => listener())
  }

  return function useFixtureWithdrawal({ enabled = true, jobId: selected }) {
    const snapshot = () => (selected ? jobs.get(selected) : latest)
    const status = useSyncExternalStore(subscribe, snapshot, snapshot)
    if (!enabled) return null
    return {
      status,
      classicWallet:
        status?.state === 'off' && !passkey && mode !== 'off-no-wallet',
      async request(expectedAddress) {
        requests += 1
        document.documentElement.dataset.withdrawRequests = String(requests)
        if (expectedAddress !== address) throw new Error('Wallet changed')
        const id = `fixture-withdrawal-${requests}` as WithdrawalJob
        const sending = state('sending', { jobId: id })
        publish(sending)
        window.setTimeout(() => publish(state('checking', { jobId: id })), 650)
        window.setTimeout(
          () =>
            publish(
              mode === 'request-fails'
                ? { ...failed, jobId: id }
                : state('received', { jobId: id })
            ),
          1500
        )
        return sending
      },
    }
  }
}
