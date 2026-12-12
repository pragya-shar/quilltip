import { useSyncExternalStore } from 'react'
import type { PocketSource } from '../../../lib/pocket/source'
import { createWithdrawalStore } from '../../../lib/pocket/withdrawalStore'
import { useWithdrawal } from '../../../lib/pocket/useWithdrawal'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../../lib/pocket/withdrawal'

const address = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const passkeyAddress = 'CABC' + 'X'.repeat(48) + 'WXYZ'
const jobId = 'fixture-withdrawal' as WithdrawalJob

export function withdrawalFixture(
  params: URLSearchParams,
  amountBaseUnits: string,
  formatToken: PocketSource['format']['token']
): PocketSource['useWithdraw'] {
  const passkey = params.has('passkey') && params.get('passkey') !== 'loading'
  const mode = params.get('withdraw') ?? (passkey ? 'passkey' : 'off')
  const store = createWithdrawalStore()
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
  const failed = state('not_sent', { jobId, canRequest: true })
  const initial: Record<string, WithdrawalStatus> = {
    off,
    'off-no-wallet': off,
    allowance: state('not_eligible'),
    passkey: state('not_eligible', { address: passkeyAddress }),
    'wallet-loading': state('not_eligible', { address: null }),
    'nothing-ready': state('nothing_ready', { amountBaseUnits: '0' }),
    ready,
    refill: ready,
    lost: ready,
    reopen: ready,
    mismatch: ready,
    long: {
      ...ready,
      amountBaseUnits: '12345678901234567890123456789012345678',
    },
    'request-fails': ready,
    sending: state('sending', { jobId }),
    checking: state('checking', { jobId }),
    received: state('received', { jobId }),
    'claimed-elsewhere': state('claimed_elsewhere', { jobId }),
    unconfirmed: state('unconfirmed', { jobId }),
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

  function useStatus(selected: WithdrawalJob | null | undefined) {
    const snapshot = () =>
      selected === null ? latest : selected ? jobs.get(selected) : undefined
    return useSyncExternalStore(subscribe, snapshot, snapshot)
  }

  async function request(expectedAddress: string) {
    requests += 1
    document.documentElement.dataset.withdrawRequests = String(requests)
    if (expectedAddress !== address) throw new Error('Wallet changed')
    const id = `fixture-withdrawal-${requests}` as WithdrawalJob
    const sending = state('sending', { jobId: id })
    const delay = mode === 'reopen' ? 10_000 : mode === 'lost' ? 2500 : 0
    window.setTimeout(
      () => publish(state('checking', { jobId: id })),
      delay + 650
    )
    window.setTimeout(
      () =>
        publish(
          mode === 'request-fails'
            ? { ...failed, jobId: id }
            : state('received', {
                jobId: id,
                ...(mode === 'mismatch' ? { amountBaseUnits: '10000000' } : {}),
              })
        ),
      delay + 1500
    )
    if (mode === 'lost') throw new Error('No reply')
    publish(sending)
    return sending
  }

  return function useFixtureWithdrawal(earnings) {
    return useWithdrawal(store, {
      useStatus,
      request,
      refresh: async () => (mode === 'lost' ? undefined : latest),
      walletAddress:
        mode === 'wallet-loading'
          ? undefined
          : mode === 'off-no-wallet' || passkey
            ? null
            : mode === 'passkey'
              ? passkeyAddress
              : address,
      earnings,
      formatToken,
    })
  }
}
