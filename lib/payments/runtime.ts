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
import { VisiblePair, PrivateView } from '@/lib/auth/privateView'
import { tipAmount } from './money'
import { targetKey } from './target'
import {
  CLEARED,
  figuresOf,
  figuresShown,
  paymentsStore,
  readerIn,
  type PaymentsState,
} from './store'
import { paymentsActions } from './storeActions'
import type {
  ActivityView,
  BalanceView,
  EarningsView,
  PressFacts,
  Money,
  PaymentsRuntime,
  TipController,
  TipMeta,
  TipPhase,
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
 * A press the engine sends once, when it is ready: for what was pressed (the
 * control's target now, and `cents`), under this request id, and only in the
 * session the token names now. No session, and it is refused. When the press
 * began goes with it, on both clocks (`PressFacts`).
 */
function pressEarly(
  id: string,
  cents: number,
  { at, steady }: Pick<PressFacts, 'at' | 'steady'> = {
    at: Date.now(),
    steady: performance.now(),
  }
) {
  const reg = paymentsStore.get().registrations[id]
  if (!reg) return
  paymentsStore.readSession()
  const pair = paymentsStore.get().session
  if (pair === null) return
  paymentsActions.queueTap(id, {
    ...reg,
    cents,
    requestId: crypto.randomUUID(),
    at,
    steady,
    pair,
  })
}

/**
 * The controller a control shows before the engine computed one. With no
 * shell on the page nothing will answer, so the control says so at once
 * (`absent`) and a host keeps its other tip path instead of waiting.
 */
export function shellController(
  id: string,
  state = paymentsStore.get()
): TipController {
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
    tip: async (options) => {
      if (!absent && !signedOut && !failed) pressEarly(id, ONE.cents, options)
    },
    reset: () => {},
    // Signed out, the engine has said nothing of the price yet, or cannot:
    // a host keeps the price it has.
    ready: absent || (failed && !signedOut),
    warming: !absent && state.auth === 'signed-in' && !failed,
    queued: id in state.queuedTaps,
    missed: state.missedTaps[id] ?? false,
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

const IDLE: TipPhase = { phase: 'idle' }
/** The phases in which a press sends nothing (`onTap`, tip-machine.ts). */
const TAKES_NO_PRESS: ReadonlySet<TipPhase['phase']> = new Set([
  'sending',
  'sent',
  'checking',
  'unconfirmed',
] as const)

/**
 * A control held through a new session of its reader (`figuresOf`). It looks
 * as it did, `seen`, but the session it sends in is over. So a press waits
 * for the new session's engine, with the amount on the button, as any press
 * made before the engine is ready does: it is sent once, or the control says
 * that nothing was sent. Only that reader's press: when the token names
 * another one by now, as after a sign-in in another tab that this page has
 * not heard of yet, the button was never theirs and takes nothing.
 */
function heldController(id: string, seen: TipController): TipController {
  const state = paymentsStore.get()
  const reader = readerIn(state)
  const queued = id in state.queuedTaps
  const missed = state.missedTaps[id] ?? false
  const { ready, unavailable, amount } = seen
  const takes =
    ready && !unavailable && !TAKES_NO_PRESS.has(seen.state.phase) && amount
  return {
    ...seen,
    held: true,
    // What this press came to is said, not how the one before it ended.
    state: queued || missed ? IDLE : seen.state,
    tip: async (options) => {
      paymentsStore.readSession()
      // No first tip comes this way: this queue drops a press older than 3
      // seconds, and the shell would go on saying that it is on its way. The
      // hand-over waits while `held` is set (FirstTipHandoff.tsx).
      if (takes && readerIn(paymentsStore.get()) === reader)
        pressEarly(id, takes.cents, options)
    },
    queued,
    missed,
  }
}

function useStore<T>(select: (s: PaymentsState) => T): T {
  const visibility = useContext(PrivateView)
  const pair = useContext(VisiblePair)
  const snapshot = () => {
    const s = paymentsStore.get()
    if (
      visibility === 'signed-out' &&
      s.auth === 'signed-out' &&
      s.owner === null &&
      s.session === null
    )
      return select(s)
    if (
      visibility === 'current' &&
      (pair === undefined || (pair !== null && pair === s.session))
    )
      return select(s)
    return select({
      ...s,
      auth: visibility === 'signed-out' ? 'signed-out' : 'loading',
      ...CLEARED,
      held: null,
    })
  }
  return useSyncExternalStore(paymentsStore.subscribe, snapshot, snapshot)
}

/** Visible payments owner for the active session, or null while hidden. */
export const useVisibleOwner = () => useStore((s) => s.owner)

/** Visible payments reader (surviving a same-reader session transition), or null while hidden. */
export const useVisibleReader = () => useStore((s) => readerIn(s))

/** Controllers made here, not by the engine: one per id, stable between
 * reads. `seen`: the held one it was made from. */
const shellControllers = new Map<
  string,
  { key: string; seen: TipController | undefined; value: TipController }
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
    const seen = figuresOf(s).tips[id]
    // The engine's own, for this session.
    if (seen && figuresShown(s) && s.tips[id] === seen) return seen
    const reg = s.registrations[id]
    const key = `${s.shells > 0}:${s.auth}:${s.engine}:${id in s.queuedTaps}:${s.missedTaps[id]}:${reg ? targetKey(reg.target) : ''}`
    const cached = shellControllers.get(id)
    if (cached && cached.key === key && cached.seen === seen)
      return cached.value
    const value = seen ? heldController(id, seen) : shellController(id, s)
    shellControllers.set(id, { key, seen, value })
    return value
  })
}

export const shellRuntime: PaymentsRuntime = {
  useBalance: () => useStore((s) => viewsOf(s).balance),
  useTip: useShellTip,
  useActivity: (role) => {
    useEffect(() => paymentsActions.watch(role), [role])
    return useStore((s) => {
      const { readerActivity, writerActivity } = viewsOf(s)
      return role === 'reader'
        ? (readerActivity.withNotSent ?? readerActivity)
        : writerActivity
    })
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
