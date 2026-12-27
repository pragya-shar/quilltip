import { createElement, useEffect } from 'react'
import { connectSessions, notify, subscribe } from './tokenConfirmed'
import { isSigningOut } from '@/shell/signOut/state'
import { tokenSubject } from './tokenSubject'

export function sessionEnd(error: unknown) {
  const data =
    error && typeof error === 'object' && 'data' in error ? error.data : null
  return data === 'SESSION_RETIRED' || data === 'SESSION_EXPIRED' ? data : null
}

let late: string | null = null
let awaiting: { pair: string; token: string } | null = null
const refreshing = new Set<string>()
const pendingRetry = new Set<string>()
const ended = new Set<string>()
function Retry({ pair }: { pair: string }) {
  const retry = () => sessionEnds.retry(pair)
  useEffect(() => {
    const again = () => sessionEnds.retry(pair)
    const onVisible = () => {
      if (document.visibilityState === 'visible') sessionEnds.retry(pair)
    }
    window.addEventListener('online', again)
    window.addEventListener('focus', again)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', again)
      window.removeEventListener('focus', again)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [pair])
  return createElement(
    'button',
    {
      type: 'button',
      className: 'qt-button fixed bottom-4 right-4 z-[100]',
      onClick: retry,
    },
    'Check sign-in again'
  )
}
export const sessionEnds = {
  Retry,
  subscribe,
  sessionEnd,
  has(pair: string | null) {
    return pair !== null && ended.has(pair)
  },
  overdue(token: string) {
    const changed = late !== token
    late = token
    if (changed) notify()
    // Retry even when `late === token` so returning online recovers without
    // relying on `<Retry>` remaining mounted (`refreshing` deduplicates).
    const pair = tokenSubject(token)
    if (pair) this.retry(pair)
  },
  forgetDeadline(token: string) {
    if (late !== token) return
    late = null
    notify()
  },
  awaitingServer(pair: string, token: string) {
    if (awaiting?.pair === pair && awaiting.token === token) return
    awaiting = { pair, token }
    notify()
  },
  serverAnswered(pair: string, token: string, accepted: boolean) {
    const clearedEnded = accepted && ended.delete(pair)
    const clearedLate = accepted && late === token
    if (clearedLate) late = null
    const clearedAwaiting = awaiting?.pair === pair && awaiting.token === token
    if (clearedAwaiting) awaiting = null
    if (clearedAwaiting || clearedEnded || clearedLate) notify()
  },
  clearAwaiting(pair: string | null) {
    if (!pair || awaiting?.pair !== pair) return
    awaiting = null
    notify()
  },
  isAwaiting(pair: string | null, token: string | null) {
    return (
      !!pair && !!token && awaiting?.pair === pair && awaiting.token === token
    )
  },
  checking(pair: string | null, token: string | null) {
    return (
      this.has(pair) ||
      (!!pair && awaiting?.pair === pair) ||
      (!!token && late === token)
    )
  },
  report(pair: string) {
    if (ended.has(pair)) return
    ended.add(pair)
    notify()
    this.retry(pair)
  },
  retry(pair: string) {
    if (isSigningOut()) return
    if (refreshing.has(pair)) {
      pendingRetry.add(pair)
      return
    }
    refreshing.add(pair)
    pendingRetry.delete(pair)
    // Explicit sign-out owns the cleanup already in progress.
    void import('./accountMove')
      .then((m) => m.refreshEndedSession(pair))
      .then(
        () => {
          refreshing.delete(pair)
          pendingRetry.delete(pair)
        },
        () => {
          /* Keep private views blocked while offline. */
          refreshing.delete(pair)
          if (pendingRetry.delete(pair) && !isSigningOut()) this.retry(pair)
        }
      )
  },
}

connectSessions(sessionEnds)

export async function refreshMatching(
  pair: string,
  held: () => string | null | undefined,
  stored: () => string | null | undefined,
  refresh: () => Promise<unknown>
) {
  const run = async () => {
    if (isSigningOut() || tokenSubject(held()) !== pair || stored() !== pair)
      return
    await refresh()
  }
  // The SDK takes its own refresh lock. Serialize the earlier owner check
  // too, so another tab sees the cleared session before it asks the SDK.
  if (typeof navigator !== 'undefined' && navigator.locks)
    await navigator.locks.request('quilltip-session-end', run)
  else await run()
}

// Capture the subject at dispatch. A late failure cannot end a new session.
export function observeEnd<A extends unknown[], R>(
  current: () => string | null,
  send: (...args: A) => Promise<R>
) {
  return (...args: A) => {
    const pair = current()
    return send(...args).catch((error) => {
      if (pair && pair === current() && sessionEnd(error))
        sessionEnds.report(pair)
      throw error
    })
  }
}
