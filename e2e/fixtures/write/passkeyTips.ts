'use client'

/**
 * The fixture's passkey tips hooks. The writer's account stage is the real
 * hook (backend.mjs answers `passkeys.myPasskey` with null birth and
 * signer). This hook does not simulate signer selection. Availability and
 * the turning-on request are played here and driven by the tests:
 * - availability: cookie `qt_passkey_tips` = `on` | `off` (default) |
 *   `loading`;
 * - whether this page can sign for the account: cookie
 *   `qt_passkey_closed` = `1` plays a build whose verifier is absent or not
 *   the account's own (fails closed);
 * - the account's answer for the article, as checked: cookie
 *   `qt_passkey_article` = `mismatch` | `unavailable` (default `ok`);
 * - the connection: cookie `qt_passkey_offline` = `1` plays no connection;
 * - the request: `window.__turnOnTips` = { state, runs, retries }, 'idle'
 *   until a press (a mount asks for nothing); `retries` counts the presses
 *   that ask for a request. A test sets `state` with
 *   `window.__setTurnOnTips(state)`.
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
  article: unknown
}
const w = window as unknown as {
  __turnOnTips?: Store
  __setTurnOnTips?: (state: TurnOnTipsState) => void
}
const store: Store = (w.__turnOnTips ??= {
  state: 'idle',
  runs: 0,
  retries: 0,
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

export function usePasskeyTipsClosed(): boolean | undefined {
  return /(?:^|; )qt_passkey_closed=1(?:;|$)/.test(document.cookie)
}

const ARTICLE_CHECKS = ['ok', 'mismatch', 'unavailable'] as const
type ArticleCheck = (typeof ARTICLE_CHECKS)[number]

export function useTurnOnTips(input: {
  articleId: string
  title: string
  enabled: boolean
}) {
  store.article = input
  const cookie = document.cookie.match(
    /(?:^|; )qt_passkey_article=([^;]*)/
  )?.[1]
  const article: ArticleCheck = ARTICLE_CHECKS.includes(cookie as ArticleCheck)
    ? (cookie as ArticleCheck)
    : 'ok'
  const state = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => store.state
  )
  return {
    state,
    closed: usePasskeyTipsClosed(),
    article,
    connected: !/(?:^|; )qt_passkey_offline=1(?:;|$)/.test(document.cookie),
    run: () => {
      if (store.state !== 'ready') return
      store.runs++
      w.__setTurnOnTips!('approving')
    },
    cancel: () => {
      if (store.state === 'approving') w.__setTurnOnTips!('ready')
    },
    retry: () => {
      store.retries++
      w.__setTurnOnTips!('checking')
    },
  }
}
