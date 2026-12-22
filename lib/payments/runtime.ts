'use client'

/**
 * The one React context the payments hooks read (`hooks/payments/*`). Its
 * default is the shell runtime: hooks that read `paymentsStore`, which the
 * engine fills once it has loaded. A fixture can provide its own runtime.
 * The shell's hooks call the same React hooks before and after the engine
 * arrives, so nothing remounts or resets when it does.
 *
 * This file loads with the screens that use the hooks, not in a first load:
 * the blank views (before the engine has written a view) and the controller
 * a tip control shows before the engine computed one are here, not in the
 * store.
 */
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useSyncExternalStore,
} from 'react'
import { tipAmount } from './money'
import { targetKey } from './target'
import { figuresOf } from './sameReader'
import { paymentsStore, type PaymentsState } from './store'
import { paymentsActions } from './storeActions'
import type {
  ActivityView,
  BalanceView,
  EarningsView,
  Money,
  PaymentsRuntime,
  TipController,
  TipMeta,
  TipTarget,
} from './types'

const ONE: Money = tipAmount(100)

type Blank = 'loading' | 'signed-out' | 'unavailable'

/** Which blank view shows: signed out first, then a failed engine. */
function blankOf(s: PaymentsState): Blank {
  return s.auth === 'signed-out'
    ? 'signed-out'
    : s.engine === 'failed'
      ? 'unavailable'
      : 'loading'
}

const LOADING_BALANCE: BalanceView = {
  status: 'loading',
  available: null,
  pending: null,
  deviceReady: false,
  device: 'loading',
  limits: null,
  amounts: [],
  noAmountReason: null,
  settlement: { enabled: false, expectedWithinMs: 0 },
  online: true,
  network: 'testnet',
}
const BALANCE: Record<Blank, BalanceView> = {
  loading: LOADING_BALANCE,
  'signed-out': {
    ...LOADING_BALANCE,
    status: 'signed-out',
    device: 'unavailable',
  },
  unavailable: {
    ...LOADING_BALANCE,
    status: 'unavailable',
    device: 'unavailable',
  },
}

const LOADING_ACTIVITY: ActivityView = {
  status: 'loading',
  items: [],
  canLoadMore: false,
  loadMore: () => {},
}
const ACTIVITY: Record<Blank, ActivityView> = {
  loading: LOADING_ACTIVITY,
  'signed-out': LOADING_ACTIVITY,
  unavailable: { ...LOADING_ACTIVITY, status: 'unavailable' },
}

const LOADING_EARNINGS: EarningsView = {
  status: 'loading',
  isWriter: null,
  pending: null,
  available: null,
  collected: null,
  total: null,
  onHold: null,
  notPaid: null,
  counts: null,
  lagging: false,
  exact: null,
}
const EARNINGS: Record<Blank, EarningsView> = {
  loading: LOADING_EARNINGS,
  'signed-out': { ...LOADING_EARNINGS, status: 'signed-out' },
  unavailable: { ...LOADING_EARNINGS, status: 'unavailable' },
}

/**
 * The views the hooks read: the engine's, else the blank one (stable). The
 * engine's views show only while they are held for the user in this
 * session, or through a new session of the same user (`figuresOf`).
 */
export const viewsOf = (s: PaymentsState) => {
  const shown = figuresOf(s)
  return {
    balance: shown.balance ?? BALANCE[blankOf(s)],
    readerActivity: shown.readerActivity ?? ACTIVITY[blankOf(s)],
    writerActivity: shown.writerActivity ?? ACTIVITY[blankOf(s)],
    earnings: shown.earnings ?? EARNINGS[blankOf(s)],
  }
}

/**
 * The controller a control shows before the engine computed one. With no
 * shell on the page nothing will answer, so the control says so at once
 * (`absent`) and a host keeps its other tip path instead of waiting.
 */
export function shellController(id: string): TipController {
  const state = paymentsStore.get()
  const absent = state.shells === 0
  const signedOut = !absent && state.auth === 'signed-out'
  const failed = !absent && state.engine === 'failed'
  return {
    // A press sends for the registration at that moment (below).
    target: state.registrations[id]?.target,
    state: { phase: 'idle' },
    amount: ONE,
    blocked: null,
    amounts: [],
    setAmount: () => {},
    // Nothing to tip again before the engine runs.
    tipAgain: async () => {},
    tip: async () => {
      const reg = paymentsStore.get().registrations[id]
      if (absent || signedOut || failed || !reg) return
      // Made in the session the token names now; none, and it is refused.
      paymentsStore.readSession()
      const pair = paymentsStore.get().session
      if (pair === null) return
      // The engine sends it once, when ready, for what was pressed: this
      // target and amount, under this request id, and only for this pair.
      paymentsActions.queueTap(id, {
        ...reg,
        cents: ONE.cents,
        requestId: crypto.randomUUID(),
        at: Date.now(),
        pair,
      })
    },
    reset: () => {},
    ready: absent || signedOut || failed,
    warming: !absent && state.auth === 'signed-in' && !failed,
    queued: id in state.queuedTaps,
    missed: id in state.missedTaps,
    signedOut: null,
    unavailable: absent
      ? 'absent'
      : signedOut
        ? 'signed-out'
        : failed
          ? 'not-loaded'
          : null,
  }
}

function useStore<T>(select: (s: PaymentsState) => T): T {
  return useSyncExternalStore(
    paymentsStore.subscribe,
    () => select(paymentsStore.get()),
    () => select(paymentsStore.get())
  )
}

/** Controllers made before the engine: one per id, stable between reads. */
const shellControllers = new Map<
  string,
  { key: string; value: TipController }
>()

function useShellTip(target: TipTarget, meta: TipMeta, controlId?: string) {
  // A caller's id survives a remount, so the engine's phase for it does too.
  const own = useId()
  const id = controlId ?? own
  useEffect(() => {
    paymentsActions.register(id, { target, meta })
  }, [id, target, meta])
  // Only when the control goes, or takes another id: a new target or meta
  // updates the registration and keeps a press queued under this id.
  useEffect(() => () => paymentsActions.unregister(id), [id])
  return useStore((s) => {
    const computed = figuresOf(s).tips[id]
    if (computed) return computed
    const reg = s.registrations[id]
    const key = `${s.shells > 0}:${s.auth}:${s.engine}:${id in s.queuedTaps}:${id in s.missedTaps}:${reg ? targetKey(reg.target) : ''}`
    const cached = shellControllers.get(id)
    if (cached && cached.key === key) return cached.value
    const value = shellController(id)
    shellControllers.set(id, { key, value })
    return value
  })
}

export const shellRuntime: PaymentsRuntime = {
  useBalance: () => useStore((s) => viewsOf(s).balance),
  useTip: useShellTip,
  useActivity: (role) => {
    useEffect(
      () => (role === 'writer' ? paymentsActions.watch('writer') : undefined),
      [role]
    )
    return useStore((s) =>
      role === 'reader' ? viewsOf(s).readerActivity : viewsOf(s).writerActivity
    )
  },
  useEarnings: () => {
    useEffect(() => paymentsActions.watch('earnings'), [])
    return useStore((s) => viewsOf(s).earnings)
  },
}

export const PaymentsRuntimeContext =
  createContext<PaymentsRuntime>(shellRuntime)

export function usePaymentsRuntime(): PaymentsRuntime {
  return useContext(PaymentsRuntimeContext)
}
