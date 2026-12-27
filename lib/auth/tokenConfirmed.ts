'use client'

import type { sessionEnds } from './sessionEnd'
import { createContext, useContext } from 'react'

/**
 * Whether the page's Convex client is signed in as its session token says:
 * no token, or one the backend confirmed on this client. False from a
 * sign-in on the page until the backend confirms it, and while a page
 * load's stored token waits for its first answer: meanwhile the client's
 * answers are the signed-out ones. Given by AuthSessionProvider
 * (components/providers/AuthSessionProvider.tsx); true outside it.
 */
export const TokenConfirmed = createContext(true)

export const useTokenConfirmed = () => useContext(TokenConfirmed)

// The first token fetch loads the session handlers before the connection
// receives a token. A guest only needs to subscribe for that future session.

export let sessions: typeof sessionEnds | undefined
export function connectSessions(value: typeof sessionEnds) {
  sessions = value
}
const listeners = new Set<() => void>()
export function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
export function notify() {
  for (const fn of listeners) fn()
}
