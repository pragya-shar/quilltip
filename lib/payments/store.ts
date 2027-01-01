'use client'

/**
 * The payments shell's store: the only payments code in a first load, so it
 * holds state and nothing else. The root layout mounts `PaymentsShell`, which
 * keeps this store in step with the auth state and loads the engine
 * (`components/payments/PaymentsEngine`) with `import()` once the visitor is
 * signed in, or shows tip intent. The engine writes the views here; the hooks
 * (`hooks/payments/*`, through `runtime.ts`, which loads with the screens)
 * read them, so a screen's hooks never change when the engine arrives. A view
 * the engine has not written is `null`; the runtime shows the blank view for
 * the auth and engine state in its place.
 *
 * A tap before the engine is ready is queued per control and acted on once
 * when the engine is ready (`takeTap`), so it is never sent twice. It waits
 * at most `TAP_WAIT_MS`: past that it is dropped, and the control says
 * nothing was sent until the next press (`missedTaps`), so a tip never goes
 * seconds after the reader moved on. Nothing here imports Convex, the outbox, the tip machine or the
 * signer.
 */
import { tokenSubject } from '../auth/tokenSubject'
import type {
  ActivityView,
  BalanceView,
  EarningsView,
  RequestClocks,
  TipController,
  TipMeta,
  TipTarget,
} from './types'

/**
 * Who this browser's session token names (here, beside the state, because
 * this is the one payments module a first load may hold). Convex Auth keeps the token in
 * localStorage under one key per deployment: `__convexAuthJWT_` and the
 * deployment's URL with everything but letters and digits removed (its
 * storage namespace is the client's address, `NEXT_PUBLIC_CONVEX_URL`). The
 * token's `sub` is `<userId>|<sessionId>`. A key left by another deployment
 * is never read. Read only to decide whether figures in the payments store
 * belong to the person and session here now: nothing is trusted from it
 * beyond that.
 */
const TOKEN_PREFIX = '__convexAuthJWT_'

/** The token's key for a deployment, or null with no deployment URL. */
export function tokenKey(
  url: string | undefined = process.env.NEXT_PUBLIC_CONVEX_URL
): string | null {
  return url ? `${TOKEN_PREFIX}${url.replace(/[^a-zA-Z0-9]/g, '')}` : null
}

/** Whether a `storage` event's key is this deployment's token (null: the
 * whole storage was cleared). */
export function isTokenKey(key: string | null): boolean {
  return key === null || key === tokenKey()
}

/**
 * The `<userId>|<sessionId>` pair in this deployment's session token, or
 * null when there is none, it does not parse, or its subject is not a pair.
 */
export function tokenPair(storage?: Storage): string | null {
  try {
    const key = tokenKey()
    if (!key) return null
    return tokenSubject((storage ?? window.localStorage).getItem(key))
  } catch {
    // No storage or an unreadable token: unknown.
    return null
  }
}

export type EngineState = 'idle' | 'loading' | 'ready' | 'failed'
export type AuthState = 'loading' | 'signed-out' | 'signed-in'

export type TipRegistration = { target: TipTarget; meta: TipMeta }

/** A press made before the engine was ready, as it was at press time
 * (`at`, from `Date.now()`), and the user and session it was made in
 * (`pair`, from the session token). */
export type QueuedTap = TipRegistration & {
  cents: number
  requestId: string
  at: number
  /** That moment on the page's clock, where it was noted (`PressFacts`). */
  steady: number | null
  pair: string
}

/** How long a press made before the engine was ready may wait for it. */
export const TAP_WAIT_MS = 3000

/** What is drawn of one reader. */
export type Figures = Pick<
  PaymentsState,
  'balance' | 'readerActivity' | 'writerActivity' | 'earnings' | 'tips'
>

export type PaymentsState = {
  auth: AuthState
  engine: EngineState
  /** Written by the engine; `null` until it has written them. */
  balance: BalanceView | null
  readerActivity: ActivityView | null
  writerActivity: ActivityView | null
  earnings: EarningsView | null
  /**
   * Per article id, the signed-in reader's tips with no outcome yet, one
   * entry per tip holding its request ids (first, past, current;
   * `pendingByArticle`), written by the engine from the outbox. Read-only
   * for every surface.
   */
  pending: Record<string, readonly (readonly string[])[]>
  /** Controllers the engine computed, by control id. */
  tips: Record<string, TipController>
  /** Live controls and what they tip, for the engine. */
  registrations: Record<string, TipRegistration>
  /** Taps made before the engine was ready, by control id. */
  queuedTaps: Record<string, QueuedTap>
  /** Controls whose early tap was dropped (it waited past 3 s, or its
   * amount is not offered): nothing was sent, and the control says so
   * until its next press. `'earlier'`: dropped because of an earlier tip of
   * the same reader, which may have gone through. */
  missedTaps: Record<string, Exclude<TipController['missed'], false>>
  watches: { reader: number; writer: number; earnings: number }
  /** Mounted payments shells (the root layout mounts one). */
  shells: number
  /** Waiting tips their reader pressed Send on, for the engine to send,
   * each with the pair the session token named at the press, and both clocks
   * then: sent only under that pair, and cleared with everything of a
   * reader. */
  waitingSends: {
    requestId: string
    pair: string | null
    down: RequestClocks
  }[]
  /** Waiting tips whose last press on Send sent nothing, by request id: said
   * until the next press (`sendWaiting`, storeActions.ts). It stays through a
   * new session of their reader, and is never there for anybody else. */
  missedSends: Record<string, true>
  /** The user and session the server answered for, `<userId>|<sessionId>`,
   * claimed by the engine (`claim`) before it publishes; null when none. */
  owner: string | null
  /** The pair in this deployment's session token, as last read
   * (`readSession`); null when there is none or it cannot be read. */
  session: string | null
  /** One reader's figures, kept through a new session of their own by
   * `holdFigures` (sameReader.ts), which also keeps `seen` the last ones. */
  held: { reader: string; seen: Figures } | null
}

// Nothing of one reader is shown to the next, or after a failure.
export const CLEARED = {
  balance: null,
  readerActivity: null,
  writerActivity: null,
  earnings: null,
  pending: {},
  tips: {},
  queuedTaps: {},
  missedTaps: {},
  waitingSends: [],
  owner: null,
}

let state: PaymentsState = {
  auth: 'loading',
  engine: 'idle',
  ...CLEARED,
  registrations: {},
  watches: { reader: 0, writer: 0, earnings: 0 },
  shells: 0,
  missedSends: {},
  session: null,
  held: null,
}

const listeners = new Set<() => void>()
let engineWanted: (() => void) | null = null
let retryLoad: (() => void) | null = null

/** Who is here: a reader's id, or null for nobody. Undefined while the page
 * does not know: the server's word and the stored token have to agree. */
export function readerHere(): string | null | undefined {
  const { auth, session } = state
  if (auth === 'signed-in') return readerOf(session) ?? undefined
  return auth === 'signed-out' && session === null ? null : undefined
}

/** Asks the shell to load the engine (`storeActions.ts` shares the callback). */
export function requestEngine() {
  engineWanted?.()
}

/**
 * Whether the figures in `s` may be shown. Signed in, they must have been
 * claimed for the pair the server answered for (`claim`), and this
 * deployment's session token must name the same pair. No token, a token
 * that does not parse, or another pair: hidden, so after another tab signs
 * in as someone else (or signs in again), the last figures stay hidden
 * until the engine claims the store for the new pair. Signed out or
 * loading, the store holds no one's figures.
 */
export function figuresShown(s: PaymentsState): boolean {
  if (s.auth !== 'signed-in') return true
  return s.owner !== null && s.session === s.owner
}

const NONE: Figures = {
  balance: null,
  readerActivity: null,
  writerActivity: null,
  earnings: null,
  tips: {},
}

/** The user a pair names. */
export const readerOf = (pair: string | null) => pair?.split('|')[0] ?? null

/** What is held, only for its own reader: while the page is signed in and
 * this browser's session token names them. */
const heldIn = (s: PaymentsState) =>
  s.held && s.auth === 'signed-in' && readerOf(s.session) === s.held.reader
    ? s.held
    : null

/** The figures to draw: the store's, while they are this session's
 * (`figuresShown`), else the ones held for its reader, else none. */
export function figuresOf(s: PaymentsState): Figures {
  const own = figuresShown(s) ? s : NONE
  const kept = heldIn(s)?.seen
  if (!kept) return own
  return {
    balance: own.balance ?? kept.balance,
    readerActivity: own.readerActivity ?? kept.readerActivity,
    writerActivity: own.writerActivity ?? kept.writerActivity,
    earnings: own.earnings ?? kept.earnings,
    tips: { ...kept.tips, ...own.tips },
  }
}

/** The reader the store holds figures for, also between two sessions of
 * theirs while they are held. */
export const readerIn = (s: PaymentsState): string | null =>
  readerOf(s.owner) ?? heldIn(s)?.reader ?? null

/** Taps made in `pair`'s session; the others are dropped. */
export function tapsOf(pair: string | null) {
  const queuedTaps: Record<string, QueuedTap> = {}
  for (const [id, tap] of Object.entries(state.queuedTaps))
    if (tap.pair === pair) queuedTaps[id] = tap
  return queuedTaps
}

function set(patch: Partial<PaymentsState>) {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

export const paymentsStore = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  set,
  /** Called by `PaymentsShell` on mount; returns the unmount call. */
  attachShell() {
    set({ shells: state.shells + 1 })
    return () => set({ shells: state.shells - 1 })
  },
  /**
   * The pair in this deployment's session token now. Figures held for any
   * other pair go at once, before the auth library or the engine has caught
   * up, and so do taps made in another session.
   */
  setSession(session: string | null) {
    if (session === state.session) return
    const stale = state.owner !== null && state.owner !== session
    set({
      ...(stale ? CLEARED : {}),
      queuedTaps: tapsOf(session),
      session,
    })
  },
  /**
   * Reads the session token now (`setSession`). `PaymentsShell` calls it on
   * mount, on each auth change, when another tab changes the token, on focus,
   * when the page is shown again; the engine and the store call it before
   * every send and every taken tap.
   */
  readSession() {
    paymentsStore.setSession(tokenPair())
  },
  setAuth(auth: AuthState) {
    if (auth === state.auth) return
    set({ auth, ...CLEARED })
    if (auth === 'signed-out' && Object.keys(state.registrations).length)
      engineWanted?.()
  },
  /**
   * The engine failed: every view reads unavailable until it recovers. Whose
   * figures they were is kept, so the balance still knows whether this
   * person writes; a change of session clears it (`setSession`).
   */
  fail() {
    set({ engine: 'failed', ...CLEARED, owner: state.owner })
  },
  /** Whoever loads payments now registers how to load them again; returns
   * the unregister call. */
  onRetry(load: () => void) {
    retryLoad = load
    return () => {
      if (retryLoad === load) retryLoad = null
    }
  },
  /** "Try again": loads payments again now, if they failed. */
  retry() {
    retryLoad?.()
  },
  /** The shell's loader, called on tip intent before sign-in is known. */
  onEngineWanted(load: () => void) {
    engineWanted = load
  },
}
