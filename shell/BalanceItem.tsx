'use client'

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from 'react'
import { canTakeFocus } from '@/system/focusRescue'
import { Icon } from '@/system/components/Icon'
import { BalanceIcon } from '@/system/icons'
import { useBalanceReading } from './balance'
import type { News } from './BalanceNews'
import { POCKET } from './navigation'
import { warmPocket } from './pocket/loadPocket'
import { warmPocketFrame } from './pocket/pocketFrame'
import { hasAuthToken } from './prePaint'
import { applySessionMarker, createMarkerSync } from './sessionMarker'
import { openSignIn } from './openSignIn'
import { sheetStack } from './sheetStack'
import { useSheets } from './useSheets'

/**
 * The fourth item: the balance. It is not a place: a press opens it over
 * the current page (a sheet on a phone, a panel on a desktop).
 *
 * It is the same two links in every state, and the session marker on
 * <html> shows one. Its label sits in a fixed slot (86 px), the same width
 * in every state:
 * - before auth is known, as the server sends it and with no script: the
 *   pre-paint marker chooses. "Sign in", a real link to
 *   sign in (with no script nobody can be signed in); when the pre-paint
 *   script found a session token (`data-session` on <html>), "Balance", a
 *   link to /pocket, so a signed-in person never sees "Sign in" flash, and a
 *   press before the scripts run opens their balance, not the sign-in page;
 * - signed out: "Sign in", a dark pill with no icon;
 * - signed in: the amount ("≈ $18.40" when it is a conversion), or
 *   "Balance" while it loads or when payments cannot answer.
 * A screen reader hears "Balance, about 18 dollars 40. Open balance". A dot
 * on the icon says that something new waits in it (./BalanceNews.tsx).
 */
const noSubscribe = () => () => {}

/**
 * The amount's code (the figure and its spoken words): loaded once the
 * person is signed in, never for a visitor, who sees "Sign in". A signed-in
 * item says "Balance" until the payments engine has an amount, which comes
 * later than this.
 */
type Money = typeof import('./balanceFigure')
/** Where the amount's code comes from; a test can make it fail. */
export const balanceFigureCode = {
  load: (): Promise<Money> => import('./balanceFigure'),
}
let money: Money | null = null
let loadingMoney: Promise<Money> | null = null
const loadMoney = () =>
  (loadingMoney ??= balanceFigureCode.load().then(
    (module) => (money = module),
    (error: unknown) => {
      loadingMoney = null
      throw error
    }
  ))
const tokenHeld = () => {
  try {
    return hasAuthToken(window.localStorage)
  } catch {
    return false
  }
}

export function BalanceItem({ className }: { className: string }) {
  const reading = useBalanceReading()
  const [figure, setFigure] = useState<Money | null>(money)
  // A press-intent on the item (pointer, touch, focus) asks again for code
  // that did not load.
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (figure || reading.auth !== 'signed-in') return
    let live = true
    loadMoney().then(
      (module) => {
        if (live) setFigure(module)
      },
      // Not loaded: the item keeps saying "Balance". It asks again when
      // the reading changes (the amount arrives, auth answers again) and
      // when the reader points at or focuses the item.
      () => {}
    )
    return () => {
      live = false
    }
  }, [figure, reading.auth, reading.status, retry])
  // While auth loads: a held session token means the person is almost
  // surely signed in, so a press opens the balance (it waits there,
  // neutral) instead of following the sign-in link. False on the server and
  // with no script, where the link is right.
  const held = useSyncExternalStore(noSubscribe, tokenHeld, () => false)
  // Once auth answers, the marker the pre-paint script set from a stored
  // token follows the answer: what shows before auth (this item's word, the
  // /pocket page's prompt or balance) is right after it too.
  // Before it answers, a held token sets it as the pre-paint script does,
  // where none ran.
  // Never while a pointer is down on the item (shell/sessionMarker.ts).
  const [marker] = useState(() => createMarkerSync(applySessionMarker))
  useEffect(() => {
    if (reading.auth === 'signed-in' || (reading.auth === 'loading' && held))
      marker.set(true)
    else if (reading.auth === 'signed-out') marker.set(false)
  }, [reading.auth, held, marker])
  // The marker can hide the link that has focus (auth answered while a
  // keyboard user was on it): focus moves to the link that now shows.
  const switcher = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const node = switcher.current
    if (!node) return
    const observer = new MutationObserver(() => {
      const active = document.activeElement
      if (!active || !node.contains(active) || canTakeFocus(active)) return
      const shown = [...node.querySelectorAll('[data-balance]')].find(
        canTakeFocus
      )
      shown?.focus({ preventScroll: true })
    })
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-session'],
    })
    return () => observer.disconnect()
  }, [])
  const open = useSheets().some((entry) => entry.id === 'pocket' && entry.open)
  const unknown = reading.auth === 'loading'
  const signedOut = reading.auth === 'signed-out'
  const state =
    figure && reading.auth === 'signed-in' && reading.status === 'ready'
      ? figure.figureState(reading.available)
      : null
  const parts = state?.kind === 'value' ? state.parts : null
  const words =
    figure && parts && reading.auth === 'signed-in' && reading.available
      ? figure.spokenValue(reading.available)
      : null
  // Tips or a thanks this browser has not shown yet (./BalanceNews.tsx).
  const [news, setNews] = useState<News | null>(null)
  const label = `Balance${words ? `, ${words}` : ''}. ${
    news ? `${news.words}. ` : ''
  }Open balance`
  const warmBalance = () => {
    warmPocketFrame()
    warmPocket()
    if (!figure && reading.auth === 'signed-in') setRetry((n) => n + 1)
  }
  const modified = (event: MouseEvent<HTMLAnchorElement>) =>
    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
  // Always the same two links, in every state, and the session marker on
  // <html> shows one (shell/shell.css): the item kept no element when auth
  // answered, and a press that went down on the old link and up on the new
  // one made no click, so the first tap after a full load was lost. The
  // marker follows auth (the effect above), so the right link shows once it
  // answers; until then, the pre-paint marker chose.
  return (
    <span
      ref={switcher}
      className="qt-balance-switch"
      data-session-switch=""
      onPointerDown={marker.pointerDown}
      onPointerUp={marker.pointerEnd}
      onPointerCancel={marker.pointerEnd}
      onPointerLeave={marker.pointerEnd}
    >
      <a
        href={POCKET.signIn}
        className={className}
        data-balance=""
        data-when="signed-out"
        onClick={(event) => {
          if (modified(event)) return
          // The sign-in sheet when a surface has registered it; else the link.
          if (signedOut && openSignIn()) event.preventDefault()
        }}
      >
        <span className="qt-nav__label qt-balance-slot">Sign in</span>
      </a>
      <a
        href={POCKET.href}
        className={className}
        data-balance=""
        data-when="held"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onPointerEnter={warmBalance}
        onTouchStart={warmBalance}
        onFocus={warmBalance}
        onClick={(event) => {
          if (modified(event)) return
          // Signed in, or a session token held while auth loads (the
          // balance opens and waits there, neutral): over the page.
          if (!(reading.auth === 'signed-in' || (unknown && held))) return
          event.preventDefault()
          // With something new, at the place that shows it.
          if (news && !open)
            sheetStack.open('pocket', {
              at: news.at,
              since: Date.now(),
              tip: news.tip,
            })
          else sheetStack.toggle('pocket')
        }}
      >
        <span className="qt-balance-icon">
          <Icon icon={BalanceIcon} size={24} />
          {figure && reading.auth === 'signed-in' ? (
            <figure.BalanceNews onChange={setNews} />
          ) : null}
        </span>
        <span className="qt-nav__label qt-balance-slot">
          {figure && parts ? (
            <span aria-hidden="true">
              <figure.MoneyFigure value={reading.available} size="s" />
            </span>
          ) : (
            'Balance'
          )}
        </span>
      </a>
    </span>
  )
}
