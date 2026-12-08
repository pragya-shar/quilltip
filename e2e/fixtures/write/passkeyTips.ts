'use client'

/**
 * The fixture's passkey tips hooks. The writer's account stage is the real
 * hook (the fixture account answers `passkeys.myPasskey`). Availability and
 * the turning-on request are played here and driven by the tests:
 * - availability: cookie `qt_passkey_tips` = `on` | `off` (default) |
 *   `loading`;
 * - the request: `window.__turnOnTips` = { state, runs, retries, reloads };
 *   a test sets `state` with `window.__setTurnOnTips(state)`.
 */
import { useSyncExternalStore } from 'react'
import type {
  PasskeyAvailability,
  TurnOnTipsState,
} from '../../../lib/drafts/passkeyTips'
export { useMyPasskeyAccount } from '../../../hooks/write/passkeyTips'
export type { TipsArticle } from '../../../hooks/write/passkeyTips'

type Store = {
  state: TurnOnTipsState
  runs: number
  retries: number
  reloads: number
  article: unknown
}
const w = window as unknown as {
  __turnOnTips?: Store
  __setTurnOnTips?: (state: TurnOnTipsState) => void
}
const store: Store = (w.__turnOnTips ??= {
  state: 'ready',
  runs: 0,
  retries: 0,
  reloads: 0,
  article: null,
})
const listeners = new Set<() => void>()
w.__setTurnOnTips = (state) => {
  store.state = state
  for (const listener of listeners) listener()
}

export function useWriterPasskeyAvailability():
  | PasskeyAvailability
  | undefined {
  const value = document.cookie.match(/(?:^|; )qt_passkey_tips=([^;]*)/)?.[1]
  if (value === 'loading') return undefined
  return value === 'on'
    ? { registration: true, turnOnTips: true }
    : { registration: false, turnOnTips: false }
}

export function useTurnOnTips(article: unknown) {
  store.article = article
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => store.state
  )
  return {
    state,
    run: () => {
      if (store.state !== 'ready') return
      store.runs++
      w.__setTurnOnTips!('approving')
    },
    retry: () => {
      store.retries++
      w.__setTurnOnTips!('checking')
    },
    reload: () => {
      store.reloads++
    },
  }
}
