import { useSyncExternalStore } from 'react'

// The fixture's server, in memory: who is signed in, what they can tip,
// and the tips this reader sent. Enough for the tip bar's stand-in.
// Two pots: practice money (spent only by its key) and money the reader
// added (spent only by the reader's own approval). A tip comes from one.
type Session = {
  auth: 'signed-out' | 'signed-in'
  practiceCents: number
  ownCents: number
  /** The one figure the reader sees: both pots. */
  balanceCents: number
  tips: number
  /** This phone's key for the practice money: 'none' on a new phone or
   * once it ended. */
  giftKey: 'ready' | 'none'
  /** How long a live key has left. */
  keyLeftMs: number
  /** This phone's approval for money the reader added. */
  ownKey: 'ready' | 'none'
}

type Pots = Omit<Session, 'balanceCents'>

const scenario = new URLSearchParams(location.search).get('scenario')
const DAY = 24 * 60 * 60_000
/** A key the grantor registers lasts seven days. */
const KEY_MS = 7 * DAY
/** The mark that this browser held the key (components/newcomer/giftMark). */
const MARK = 'qt:practice-key-here'
const SCENARIOS: Record<string, Pots> = {
  // Signed in on a new phone, with practice money from another phone.
  'new-phone': {
    auth: 'signed-in',
    practiceCents: 300,
    ownCents: 0,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    ownKey: 'none',
  },
  // Signed out on a new phone; the account has practice money elsewhere.
  'other-phone': {
    auth: 'signed-out',
    practiceCents: 300,
    ownCents: 0,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    ownKey: 'none',
  },
  // Signed in on a new phone, with money the reader added and no
  // practice money left.
  'new-phone-own': {
    auth: 'signed-in',
    practiceCents: 0,
    ownCents: 300,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    ownKey: 'none',
  },
  // This phone held the practice money's key, and it ended.
  renew: {
    auth: 'signed-in',
    practiceCents: 400,
    ownCents: 0,
    tips: 0,
    giftKey: 'none',
    keyLeftMs: 0,
    ownKey: 'none',
  },
  // This phone's key ends in two hours.
  'renew-soon': {
    auth: 'signed-in',
    practiceCents: 400,
    ownCents: 0,
    tips: 0,
    giftKey: 'ready',
    keyLeftMs: 2 * 60 * 60_000,
    ownKey: 'none',
  },
}
// The phones that held the key before this page.
if (scenario === 'renew' || scenario === 'renew-soon')
  window.localStorage.setItem(MARK, '1')
const withFigure = (pots: Pots): Session => ({
  ...pots,
  balanceCents: pots.practiceCents + pots.ownCents,
})
let state: Session = withFigure(
  SCENARIOS[scenario ?? ''] ?? {
    auth: 'signed-out',
    practiceCents: 0,
    ownCents: 0,
    tips: 0,
    giftKey: 'ready',
    keyLeftMs: KEY_MS,
    ownKey: 'none',
  }
)
const listeners = new Set<() => void>()
const set = (next: Partial<Pots>) => {
  const { balanceCents: _figure, ...pots } = state
  state = withFigure({ ...pots, ...next })
  listeners.forEach((l) => l())
}

/** Which pot pays a tip of `cents` on this phone, if any. */
export function payingPot(
  s: Session,
  cents: number
): 'practice' | 'own' | null {
  if (s.giftKey === 'ready' && s.practiceCents >= cents) return 'practice'
  if (s.ownKey === 'ready' && s.ownCents >= cents) return 'own'
  return null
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
      practiceCents: state.practiceCents + cents,
      giftKey: 'ready',
      keyLeftMs: KEY_MS,
    }),
  /** The grantor registered this phone's key for the practice money. */
  keyGift: () => set({ giftKey: 'ready', keyLeftMs: KEY_MS }),
  /** A tip accepted by the fixture's server, from the pot that pays it. */
  spend(cents: number) {
    const pot = payingPot(state, cents) ?? 'practice'
    set(
      pot === 'practice'
        ? { practiceCents: state.practiceCents - cents, tips: state.tips + 1 }
        : { ownCents: state.ownCents - cents, tips: state.tips + 1 }
    )
  },
}

export const useSession = () =>
  useSyncExternalStore(session.subscribe, session.get, session.get)
