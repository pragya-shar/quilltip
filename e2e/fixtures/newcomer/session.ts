import { useSyncExternalStore } from 'react'
import { refreshKey } from '../../../lib/auth/rejectedToken'
import { tokenKey } from '../../../lib/payments/store'

// The fixture's server, in memory: who is signed in, what they can tip,
// and the tips this reader sent. Enough for the tip bar's stand-in. A
// passkey reader holds no money but practice money, spent by this phone's key.
type Session = {
  auth: 'signed-out' | 'signed-in'
  /** Practice money, in cents. */
  balanceCents: number
  tips: number
  /** This phone's key for the practice money: 'none' on a new phone,
   * 'ended' once it ended (still held here). */
  giftKey: 'ready' | 'ended' | 'none'
  /** How long a live key has left. */
  keyLeftMs: number
  /** Whether this account's practice money ever started (its first grant). */
  giftStarted: boolean
}

const scenario = new URLSearchParams(location.search).get('scenario')
const DAY = 24 * 60 * 60_000
/** A key the grantor registers lasts seven days. */
const KEY_MS = 7 * DAY
/** The mark that this browser held the key (components/newcomer/giftMark). */
const MARK = 'qt:practice-key-here'
/** The signed-in account, as the services name it. */
export const ACCOUNT = 'fixture-account'

const SCENARIOS: Record<string, Session> = {
  // Signed in on a new phone, with practice money from another phone.
  'new-phone': {
    auth: 'signed-in',
    balanceCents: 300,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    giftStarted: true,
  },
  // Signed out on a new phone; the account has practice money elsewhere.
  'other-phone': {
    auth: 'signed-out',
    balanceCents: 300,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    giftStarted: true,
  },
  // This phone held the practice money's key, and it ended.
  renew: {
    auth: 'signed-in',
    balanceCents: 400,
    tips: 0,
    giftKey: 'ended',
    keyLeftMs: 0,
    giftStarted: true,
  },
  // This phone's key ends in two hours.
  'renew-soon': {
    auth: 'signed-in',
    balanceCents: 400,
    tips: 0,
    giftKey: 'ready',
    keyLeftMs: 2 * 60 * 60_000,
    giftStarted: true,
  },
  // Signed in with a passkey account whose practice money never started
  // (the account opened, the first grant did not).
  'gift-not-started': {
    auth: 'signed-in',
    balanceCents: 0,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    giftStarted: false,
  },
}
// The phones that held the key before this page.
if (scenario === 'renew' || scenario === 'renew-soon')
  window.localStorage.setItem(MARK, ACCOUNT)

let state: Session = SCENARIOS[scenario ?? ''] ?? {
  auth: 'signed-out',
  balanceCents: 0,
  tips: 0,
  giftKey: 'ready',
  keyLeftMs: KEY_MS,
  giftStarted: false,
}
const listeners = new Set<() => void>()

/** The session token Convex Auth keeps for the signed-in reader (`sub` is
 * "user|session"), which the payments store reads, with its refresh token
 * ("token|session"): written while signed in, gone when signed out.
 * 'rejected' stores the session token alone, as the auth library keeps a
 * token the server rejected when it holds no refresh token. */
function writeToken(auth: Session['auth'] | 'rejected' = state.auth) {
  const key = tokenKey()
  const refresh = refreshKey()
  if (!key || !refresh) return
  try {
    if (auth === 'signed-out') {
      window.localStorage.removeItem(key)
      window.localStorage.removeItem(refresh)
      return
    }
    const sub = `${ACCOUNT}|fixture-session`
    const payload = btoa(JSON.stringify({ sub }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')
    window.localStorage.setItem(key, `fixture.${payload}.token`)
    if (auth === 'signed-in')
      window.localStorage.setItem(refresh, 'fixture-refresh|fixture-session')
    else window.localStorage.removeItem(refresh)
  } catch {
    // Memory only.
  }
}
writeToken()

const set = (next: Partial<Session>) => {
  state = { ...state, ...next }
  writeToken()
  listeners.forEach((l) => l())
}

export const session = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  signIn: () => set({ auth: 'signed-in' }),
  /** The gift: practice money, with this phone's key for it. */
  fund: (cents: number) =>
    set({
      balanceCents: state.balanceCents + cents,
      giftKey: 'ready',
      keyLeftMs: KEY_MS,
      giftStarted: true,
    }),
  /** The grantor registered this phone's key for the practice money. */
  keyGift: () => set({ giftKey: 'ready', keyLeftMs: KEY_MS }),
  /** Sign-out: this browser forgets its practice key. */
  forgetKey: () => set({ giftKey: 'none', keyLeftMs: 0 }),
  /** A tip accepted by the fixture's server. */
  spend: (cents: number) =>
    set({ balanceCents: state.balanceCents - cents, tips: state.tips + 1 }),
}

// A sign-in from another tab, read by this page (`__signInElsewhere`), or
// only stored in this browser so far, as while Convex Auth loads it
// (`__sessionStored`), and gone again (`__sessionGone`, a sign-out in
// another tab); or a token the server rejected, stored alone
// (`__rejectedTokenStored`).
Object.assign(window, {
  __signInElsewhere: () => session.signIn(),
  __sessionStored: () => writeToken('signed-in'),
  __sessionGone: () => writeToken('signed-out'),
  __rejectedTokenStored: () => writeToken('rejected'),
})

export const useSession = () =>
  useSyncExternalStore(session.subscribe, session.get, session.get)
