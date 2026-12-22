/**
 * `TabServices` for the fixture page: the stand-in backend over HTTP, a
 * stand-in wallet, and the real browser tab library (IndexedDB, WebCrypto).
 */
import { browserReservationDeps } from '../../../lib/addMoney/keyReservation'
import { useSyncExternalStore } from 'react'

import {
  createLocalLedger,
  createSessionKeyStore,
  type SessionKeyStore,
} from '../../../lib/stellar/v2/tab'
import type { WalletGateState } from '../../../lib/payments/ui-state'
import type {
  ChainConfigView,
  LedgerClock,
  MyTab,
  MyTabEarnings,
  MyTabTips,
  TabServices,
  TabLimits,
  TabSettlementView,
  WalletAccess,
  WalletFunds,
} from '../../../lib/tab-ui/types'
import { FIXTURE_PASSPHRASE, FIXTURE_TAB } from './constants'
import {
  countedKeyStore,
  makeReadyKeys,
  memoryKeyStore,
  newKeyStepLog,
  protectedKeySupport,
  withoutProtectedKeys,
  type KeyStepLog,
  type ReadyKey,
} from './key-store'
import type { KeyStepPlan, Scenario } from './scenarios'

type Snapshot = {
  loading?: boolean
  gate: WalletGateState['kind']
  address: string | null
  chainConfig: ChainConfigView
  tab: MyTab | null
  activity: MyTabTips | null
  settlement: TabSettlementView
  earnings: MyTabEarnings | null
  claimable: string
  clock: LedgerClock
  rpcDown: boolean
  /** `getMyTab` still loading (#643). */
  tabPending?: boolean
  funds: WalletFunds | null
  limits: TabLimits | null
  calls: string[]
}

class ConvexLikeError extends Error {
  constructor(
    readonly data: { code: string; message: string; earlierRequestId?: string }
  ) {
    super(data.message)
  }
}

export function createFixtureServices(params: {
  session: string
  state: string
  keyStep?: KeyStepPlan
  protectedKeys?: Scenario['protectedKeys']
}): TabServices & {
  snapshot(): Snapshot | null
  keyStepLog: KeyStepLog
  /** Makes the ready keys of a #700 state, during the page's setup. */
  prepareKeyStep(): Promise<void>
  /** The key calls after setup in a #700 state (`traceKeyCalls`). */
  keyCalls: { step: string; ms: number }[]
  noteKeyCall(step: string): void
} {
  const query = `session=${encodeURIComponent(params.session)}&state=${encodeURIComponent(params.state)}`
  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(`/api/${path}?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = (await res.json()) as T & {
      code?: string
      message?: string
      earlierRequestId?: string
    }
    if (res.status === 409) {
      throw new ConvexLikeError({
        code: data.code!,
        earlierRequestId: data.earlierRequestId,
        message: data.message ?? '',
      })
    }
    if (!res.ok) throw new TypeError(`Failed to fetch (${res.status})`)
    return data
  }

  let snapshot: Snapshot | null = null
  const listeners = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | null = null
  async function refresh() {
    try {
      const res = await fetch(`/api/state?${query}`, { cache: 'no-store' })
      const next = (await res.json()) as Snapshot
      const changed = JSON.stringify(next) !== JSON.stringify(snapshot)
      snapshot = next
      if (changed) listeners.forEach((l) => l())
    } catch {
      // The next tick tries again.
    }
  }
  function subscribe(listener: () => void) {
    listeners.add(listener)
    if (!timer) {
      void refresh()
      timer = setInterval(refresh, 200)
    }
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && timer) {
        clearInterval(timer)
        timer = null
      }
    }
  }
  const useSnapshot = () =>
    useSyncExternalStore(
      subscribe,
      () => snapshot,
      () => null
    )
  const ready = (s: Snapshot | null) => (s && !s.loading ? s : undefined)

  const keyStepLog = newKeyStepLog()
  const readyKeys: ReadyKey[] = []
  const keyCalls: { step: string; ms: number }[] = []
  const plan = params.keyStep
  let store: SessionKeyStore | null = null
  const keyStore = () =>
    (store ??= withoutProtectedKeys(
      params.protectedKeys,
      !plan
        ? createSessionKeyStore()
        : plan.generate === 'real'
          ? countedKeyStore(createSessionKeyStore(), keyStepLog)
          : memoryKeyStore(plan, keyStepLog, () => readyKeys),
      keyStepLog
    ))

  const signer = { current: null as string | null }

  return {
    snapshot: () => snapshot,
    keyStepLog,
    keyCalls,
    noteKeyCall: (step) => {
      keyCalls.push({ step, ms: Math.round(performance.now()) })
    },
    prepareKeyStep: async () => {
      // Two keys: the retry's, and the late key of `late`.
      if (plan && plan.generate !== 'real')
        readyKeys.push(...(await makeReadyKeys(2)))
    },
    keyStepLimitMs: plan?.limitMs,
    // The device key hook asks whether this browser can hold a protected key
    // as the page loads (#764). A #764 state sets its answer. In `probe-hang`
    // it gets its answer here too, so the library's support check, cached
    // per page, stays for the key step to make: that is the check this plan
    // stalls.
    protectedKeySupport:
      protectedKeySupport(params.protectedKeys) ??
      (plan?.generate === 'probe-hang' ? async () => true : undefined),
    config: () => ({
      networkPassphrase: FIXTURE_PASSPHRASE,
      tabContractId: FIXTURE_TAB,
    }),
    useMyTab: () => {
      const s = ready(useSnapshot())
      if (s?.tabPending) return undefined
      return s ? (s.address ? s.tab : null) : undefined
    },
    useMyTabTips: () => {
      const s = ready(useSnapshot())
      return s ? (s.address ? s.activity : null) : undefined
    },
    useMyTabEarnings: () => {
      const s = ready(useSnapshot())
      return s ? (s.address ? s.earnings : null) : undefined
    },
    useChainConfig: () => ready(useSnapshot())?.chainConfig,
    useTabSettlement: () => ready(useSnapshot())?.settlement,
    useWalletAccess: (): WalletAccess => {
      const s = useSnapshot()
      const kind = s && !s.loading ? s.gate : 'checking'
      const gate: WalletGateState =
        kind === 'wrong-network'
          ? { kind, walletNetwork: 'Mainnet' }
          : kind === 'other-account'
            ? {
                kind,
                // The verified linked address holds the tab; the wallet is
                // on another account.
                linked: s?.address ?? '',
                address:
                  'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI',
              }
            : kind === 'unverified'
              ? {
                  kind,
                  address:
                    'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI',
                }
              : ({ kind } as WalletGateState)
      signer.current = s?.address ?? null
      const control = (patch: Record<string, unknown>) =>
        void post('control', { patch })
      return {
        gate,
        userId: s && !s.loading ? s.address : null,
        address: s && !s.loading ? s.address : null,
        onSignIn: () => control({ gate: 'unverified' }),
        onInstall: () => control({ gate: 'disconnected' }),
        onConnect: () => control({ gate: 'ready' }),
        onRecheck: () => control({ gate: 'ready' }),
        verifyHref: '#verify',
      }
    },

    prepareOpen: (args) => post('prepare', { method: 'open_session', args }),
    prepareDeposit: (args) => post('prepare', { method: 'deposit', args }),
    prepareRegisterKey: (args) =>
      post('prepare', { method: 'register_key', args }),
    prepareRevokeKey: (args) => post('prepare', { method: 'revoke_key', args }),
    prepareWithdrawStart: () => post('prepare', { method: 'withdraw_start' }),
    prepareWithdraw: () => post('prepare', { method: 'withdraw' }),
    prepareTip: (args) => post('prepareTip', args),
    checkEarlierTip: (requestId) => post('checkEarlierTip', { requestId }),
    releasePrepare: (args) => post('releasePrepare', args),
    submitTip: (args) => post('submitTip', args),

    latestLedger: async () => {
      await refresh()
      if (!snapshot || snapshot.loading) throw new Error('loading')
      if (snapshot.rpcDown) throw new TypeError('Failed to fetch')
      return snapshot.clock
    },
    walletFunds: async () => {
      await refresh()
      return snapshot?.funds ?? null
    },
    tabLimits: async () => {
      await refresh()
      return snapshot?.limits ?? null
    },
    claimable: async () => {
      await refresh()
      return snapshot?.claimable ?? '0'
    },
    send: async (request, onStep, beforeSend) => {
      onStep?.('simulating')
      await new Promise((r) => setTimeout(r, 120))
      const answer = await post<
        { hang?: 'simulating' | 'signing' | 'sending' } & Record<
          string,
          unknown
        >
      >('send', { call: request.call, signer: request.source })
      if (answer.hang) {
        if (answer.hang !== 'simulating') onStep?.('signing')
        if (answer.hang === 'sending') {
          await beforeSend?.(String(answer.hash ?? request.call.method))
          onStep?.('sending')
        }
        return new Promise(() => {})
      }
      if (answer.status === 'sent' || answer.status === 'send_error') {
        onStep?.('signing')
        // The stand-in network has answered already; the step before the
        // send still runs here, as the real client runs it.
        await beforeSend?.(String(answer.hash ?? request.call.method))
        onStep?.('sending')
      } else if (answer.status === 'wallet_failed') {
        onStep?.('signing')
      }
      return answer as never
    },
    poll: async (hash, maxTime, signal) => {
      const res = await fetch(`/api/poll?${query}`, {
        method: 'POST',
        body: JSON.stringify({ hash, maxTime }),
        signal,
      })
      return (await res.json()) as 'SUCCESS' | 'FAILED' | 'TIMEOUT'
    },

    keyStore,
    locksSupported: () => true,
    reservations: browserReservationDeps,
    signingDeps: (readerAddress) => ({
      // Count the actual voucher signing call, independent of storage,
      // browser key support checks and identical network resubmissions.
      keys: {
        ...keyStore(),
        async get(scope, id) {
          const key = await keyStore().get(scope, id)
          if (!key) return null
          return {
            ...key,
            sign(message) {
              keyCalls.push({
                step: 'sign voucher',
                ms: Math.round(performance.now()),
              })
              return key.sign(message)
            },
          }
        },
      },
      ledger: createLocalLedger(),
      networkPassphrase: FIXTURE_PASSPHRASE,
      tabContractId: FIXTURE_TAB,
      readerAddress,
    }),
    now: () => Date.now(),
    newRequestId: () => crypto.randomUUID(),
  }
}
