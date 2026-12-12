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
  const allowanceOff = { ...off, address, reason: 'allowance_unavailable' }
  const ready = state('ready', { canRequest: true })
  const initial: Record<string, WithdrawalStatus> = {
    off,
    'off-no-wallet': off,
    allowance: allowanceOff,
    'allowance-closes': ready,
    ineligible: state('not_eligible'),
    passkey: state('not_eligible', { address: passkeyAddress }),
    'wallet-loading': state('not_eligible', { address: null }),
    'nothing-ready': state('nothing_ready', { amountBaseUnits: '0' }),
    ready,
    refill: ready,
    'slow-reply': ready,
    reopen: ready,
    'released-checking': ready,
    mismatch: ready,
    long: {
      ...ready,
      amountBaseUnits: '12345678901234567890123456789012345678',
    },
    'request-fails': ready,
    sending: state('sending', { jobId }),
    checking: state('checking', { jobId }),
    received: ready,
    'claimed-elsewhere': ready,
    unconfirmed: ready,
    'failed-no-retry': ready,
  }
  let latest = initial[mode] ?? off
  const jobs = new Map<WithdrawalJob, WithdrawalStatus>()
  if (latest.jobId) jobs.set(latest.jobId, latest)
  let requests = 0

  function publish(next: WithdrawalStatus, released = false) {
    if (next.jobId) jobs.set(next.jobId, next)
    if (next.state === 'sending' || (next.state === 'checking' && !released))
      latest = next
    else if (next.state === 'received' || next.state === 'claimed_elsewhere') {
      latest =
        mode === 'refill'
          ? { ...ready, amountBaseUnits: '10000000' }
          : state('nothing_ready', { amountBaseUnits: '0' })
    } else latest = next.jobId ? ready : next
    listeners.forEach((listener) => listener())
  }

  function readStatus(selected: WithdrawalJob | null | undefined) {
    return selected === null
      ? latest
      : selected
        ? jobs.get(selected)
        : undefined
  }

  function useStatus(selected: WithdrawalJob | null | undefined) {
    const snapshot = () => readStatus(selected)
    return useSyncExternalStore(subscribe, snapshot, snapshot)
  }

  async function request(expectedAddress: string) {
    requests += 1
    document.documentElement.dataset.withdrawRequests = String(requests)
    if (expectedAddress !== address) throw new Error('Wallet changed')
    if (mode === 'allowance-closes') {
      publish(allowanceOff)
      return allowanceOff
    }
    const id = `fixture-withdrawal-${requests}` as WithdrawalJob
    const sending = state('sending', { jobId: id })
    const delay =
      mode === 'slow-reply' ? 30_000 : mode === 'reopen' ? 11_000 : 0
    const terminal =
      mode === 'request-fails' || mode === 'failed-no-retry'
        ? state('not_sent', { jobId: id, canRequest: mode === 'request-fails' })
        : mode === 'released-checking'
          ? state('checking', { jobId: id })
          : mode === 'claimed-elsewhere'
            ? state('claimed_elsewhere', { jobId: id })
            : mode === 'unconfirmed'
              ? state('unconfirmed', { jobId: id })
              : state('received', {
                  jobId: id,
                  ...(mode === 'mismatch'
                    ? { amountBaseUnits: '10000000' }
                    : {}),
                })
    publish(sending)
    window.setTimeout(
      () => publish(state('checking', { jobId: id })),
      delay + 650
    )
    window.setTimeout(
      () => publish(terminal, mode === 'released-checking'),
      delay + 1500
    )
    if (mode === 'received' && params.has('read-gap')) {
      window.setTimeout(() => {
        jobs.delete(id)
        listeners.forEach((listener) => listener())
      }, delay + 4000)
    }
    if (mode === 'slow-reply')
      await new Promise((resolve) => window.setTimeout(resolve, delay))
    return sending
  }

  return function useFixtureWithdrawal(earnings) {
    return useWithdrawal(store, {
      useStatus,
      readStatus,
      request,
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
