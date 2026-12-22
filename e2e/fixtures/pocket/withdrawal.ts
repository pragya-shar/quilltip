import { useSyncExternalStore } from 'react'
import { money } from '../../../lib/payments/money'
import type { PocketSource } from '../../../lib/pocket/source'
import type { EarningsView } from '../../../lib/pocket/types'
import { createWithdrawalStore } from '../../../lib/pocket/withdrawalStore'
import { useWithdrawal } from '../../../lib/pocket/useWithdrawal'
import type {
  WithdrawalJob,
  WithdrawalStatus,
} from '../../../lib/pocket/withdrawal'
import { claimFixture, claimTaken, type SignIn } from './claim'

const address = 'GABC' + 'X'.repeat(48) + 'WXYZ'
const passkeyAddress = 'CABC' + 'X'.repeat(48) + 'WXYZ'
const jobId = 'fixture-withdrawal' as WithdrawalJob

export function withdrawalFixture(
  params: URLSearchParams,
  initialEarnings: EarningsView,
  formatToken: PocketSource['format']['token']
): Pick<PocketSource, 'useEarnings' | 'useWithdraw' | 'claimServices'> & {
  /** The page's own sign-in (`window.__claim.signIn`). */
  useSignIn: () => SignIn
} {
  // `?passkey=linked`: a passkey account with a classic wallet linked.
  const passkey =
    params.has('passkey') &&
    params.get('passkey') !== 'loading' &&
    params.get('passkey') !== 'linked'
  const mode = params.get('withdraw') ?? (passkey ? 'passkey' : 'off')
  const amountBaseUnits = initialEarnings.exact?.available ?? '0'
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
      amountBaseUnits:
        params.get('ready') ?? '12345678901234567890123456789012345678',
    },
    'request-fails': ready,
    sending: state('sending', { jobId }),
    checking: state('checking', { jobId }),
    received: ready,
    'claimed-elsewhere': ready,
    'claimed-earnings-stay': ready,
    'wallet-changes': ready,
    unconfirmed: ready,
    'failed-no-retry': ready,
  }
  let latest = initial[mode] ?? off
  let earnings = initialEarnings
  let auth: SignIn = 'signed-in'
  let walletUnread = false
  let statusUnread = false
  let walletAddress =
    mode === 'wallet-loading'
      ? undefined
      : mode === 'off-no-wallet' || passkey
        ? null
        : mode === 'passkey'
          ? passkeyAddress
          : address
  const jobs = new Map<WithdrawalJob, WithdrawalStatus>()
  if (latest.jobId) jobs.set(latest.jobId, latest)
  let requests = 0
  const notify = () => listeners.forEach((listener) => listener())

  function publishEarnings(available: string) {
    earnings = {
      ...initialEarnings,
      available: available === '0' ? money(0) : null,
      collected: initialEarnings.available,
      exact: { token: 'XLM', available, collected: amountBaseUnits },
    }
    notify()
  }

  function publish(next: WithdrawalStatus, released = false) {
    if (next.jobId) jobs.set(next.jobId, next)
    if (next.state === 'sending' || (next.state === 'checking' && !released))
      latest = next
    else if (next.state === 'received' || next.state === 'claimed_elsewhere') {
      if (mode === 'refill') {
        latest = { ...ready, amountBaseUnits: '10000000' }
        publishEarnings('10000000')
      } else if (next.state === 'received' || claimTaken()) {
        latest = state('nothing_ready', { amountBaseUnits: '0' })
      } else {
        latest = ready
      }
    } else latest = next.jobId ? ready : next
    notify()
  }

  function readStatus(selected: WithdrawalJob | null | undefined) {
    if (statusUnread) return undefined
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
          : mode === 'claimed-elsewhere' ||
              mode === 'claimed-earnings-stay' ||
              // The writer's own wallet collected it first: the contract
              // holds nothing more.
              claimTaken()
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
    if (mode === 'received' || mode === 'claimed-elsewhere') {
      window.setTimeout(() => {
        latest = state('nothing_ready', { amountBaseUnits: '0' })
        publishEarnings('0')
      }, delay + 5000)
    }
    if (
      (mode === 'received' && params.has('read-gap')) ||
      mode === 'wallet-changes'
    ) {
      window.setTimeout(() => {
        jobs.delete(id)
        notify()
      }, delay + 4000)
    }
    if (mode === 'wallet-changes') {
      window.setTimeout(() => {
        walletAddress = 'GDEF' + 'X'.repeat(48) + 'QRST'
        latest = state('nothing_ready', {
          address: walletAddress,
          amountBaseUnits: '0',
        })
        publishEarnings('0')
      }, delay + 6000)
    }
    if (mode === 'slow-reply')
      await new Promise((resolve) => window.setTimeout(resolve, delay))
    return sending
  }

  // The writer's own wallet withdrawal (Tab.claim): the index reads a
  // claim back as earnings collected.
  const claimServices = claimFixture({
    address,
    amount: amountBaseUnits,
    onIndexed(paid) {
      const collected = (
        BigInt(earnings.exact?.collected ?? '0') + BigInt(paid)
      ).toString()
      earnings = {
        ...earnings,
        available: money(0),
        collected: initialEarnings.available,
        exact: { token: 'XLM', available: '0', collected },
      }
      notify()
    },
    serverOn() {
      latest = ready
      notify()
    },
    linkOther() {
      walletAddress = 'GDEF' + 'X'.repeat(48) + 'QRST'
      notify()
    },
    signIn(next) {
      auth = next
      notify()
    },
    walletUnread(yes) {
      walletUnread = yes
      notify()
    },
    statusUnread(yes) {
      statusUnread = yes
      notify()
    },
  })
  const useSignIn = () => {
    const snapshot = () => auth
    return useSyncExternalStore(subscribe, snapshot, snapshot)
  }

  return {
    claimServices,
    useSignIn,
    useEarnings() {
      const snapshot = () => earnings
      return useSyncExternalStore(subscribe, snapshot, snapshot)
    },
    useWithdraw(earnings) {
      const snapshot = () => (walletUnread ? undefined : walletAddress)
      const wallet = useSyncExternalStore(subscribe, snapshot, snapshot)
      // As live: read for a signed-in writer only.
      const here = useSignIn() === 'signed-in'
      const withdrawal = useWithdrawal(store, {
        useStatus,
        readStatus,
        request,
        walletAddress: wallet,
        walletNow: () => (auth === 'signed-in' ? snapshot() : undefined),
        earnings,
        formatToken,
      })
      return here ? withdrawal : null
    },
  }
}
