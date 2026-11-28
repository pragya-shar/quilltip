import { useSyncExternalStore } from 'react'

// The fixture's server, in memory: who is signed in, what they can tip,
// and the tips this reader sent. Enough for the tip bar's stand-in.
type Session = {
  auth: 'signed-out' | 'signed-in'
  balanceCents: number
  tips: number
  /** This phone can tip from the practice money: 'none' on a new phone,
   * 'expired' after its approval ended. */
  phone: 'ready' | 'none' | 'expired'
}

const scenario = new URLSearchParams(location.search).get('scenario')
let state: Session =
  scenario === 'new-phone'
    ? { auth: 'signed-in', balanceCents: 300, tips: 0, phone: 'none' }
    : scenario === 'renew'
      ? { auth: 'signed-in', balanceCents: 400, tips: 0, phone: 'expired' }
      : { auth: 'signed-out', balanceCents: 0, tips: 0, phone: 'ready' }
const listeners = new Set<() => void>()
const set = (next: Partial<Session>) => {
  state = { ...state, ...next }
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
  fund: (cents: number) => set({ balanceCents: state.balanceCents + cents }),
  approvePhone: () => set({ phone: 'ready' }),
  /** A tip accepted by the fixture's server. */
  spend: (cents: number) =>
    set({ balanceCents: state.balanceCents - cents, tips: state.tips + 1 }),
}

export const useSession = () =>
  useSyncExternalStore(session.subscribe, session.get, session.get)
