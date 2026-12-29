'use client'

/**
 * The payments shell, the only payments code in the root layout. It keeps
 * `paymentsStore` in step with the auth state and loads the engine with
 * `import()` after first paint, only when the visitor is signed in (or a
 * tip control was pressed before sign-in was known). A signed-out visitor
 * never downloads it. The engine renders beside the page, never around it,
 * inside its own boundary, so pages never remount when it arrives and never
 * fall with it; it stays mounted across client navigation.
 *
 * When the engine fails (it could not load, or a payments query threw), the
 * views read "unavailable" and the shell tries again after a delay that
 * doubles up to five minutes, at once on the next navigation, and at once
 * on "Try again" (`paymentsStore.retry`). No reload is needed when the
 * backend catches up.
 *
 * It tells the store which user and session this deployment's session
 * token names (`readSession`): on mount, on each auth change, when another
 * tab changes the token, on focus, when the page becomes visible or is shown
 * again from the back-forward cache, and when the engine claims the store
 * for a pair the token did not name. The store and the engine read it again
 * before every send. Figures held for another pair go at once, and none
 * show until the engine claims the store for the pair in the token
 * (`figuresShown`).
 *
 * A page that reads signed out, with a session token stored and no refresh
 * token beside it, removes that token (lib/auth/rejectedToken.ts).
 *
 * Once it knows who is here, or that nobody is, no words of anybody else's
 * tips stay in this browser (lib/payments/outbox.ts, `clearOthers`;
 * lib/payments/leftTips.ts, `keepOnly`): a session can end with no sign-out,
 * and another reader can come in its place.
 */
import { useVisibleAuth } from '@/lib/auth/privateView'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import { usePathname } from 'next/navigation'
import {
  dropRejectedToken,
  REJECTED_TOKEN_WAIT_MS,
  tokenAlone,
} from '@/lib/auth/rejectedToken'
import { tipsStored } from '@/lib/payments/storedTips'
import { isTokenKey, paymentsStore, readerOf } from '@/lib/payments/store'
import { PaymentsBoundary } from './PaymentsBoundary'

export const FIRST_RETRY_MS = 5_000
export const MAX_RETRY_MS = 5 * 60 * 1000

/** How the shell loads the engine's code: one call per attempt (a test can
 * answer each attempt itself). */
export const engineCode = {
  load: () => import('./PaymentsEngine'),
}

/** Who is here: a reader's id, or null for nobody. Undefined while the page
 * does not know: the server's word and the stored token have to agree. */
function readerHere(): string | null | undefined {
  const { auth, session } = paymentsStore.get()
  if (auth === 'signed-in') return readerOf(session) ?? undefined
  return auth === 'signed-out' && session === null ? null : undefined
}

export function PaymentsShell() {
  const { isAuthenticated, isLoading } = useVisibleAuth()
  const pathname = usePathname()
  const [Engine, setEngine] = useState<ComponentType | null>(null)
  const [wanted, setWanted] = useState(false)
  // Bumped to remount the engine after a failure.
  const [attempt, setAttempt] = useState(0)
  // The attempt a load belongs to, read when its answer arrives: a failure
  // that lands after Try again belongs to the attempt before it.
  const attemptRef = useRef(0)
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const delay = useRef(FIRST_RETRY_MS)

  useEffect(() => {
    const read = () => paymentsStore.readSession()
    read()
    const onStorage = (event: StorageEvent) => {
      if (isTokenKey(event.key)) read()
    }
    // A change no event announces (another tab whose write raced, a token
    // replaced while this page was in the background) is seen when the
    // reader comes back to it.
    const onVisible = () => {
      if (document.visibilityState === 'visible') read()
    }
    window.addEventListener('storage', onStorage)
    window.addEventListener('focus', read)
    window.addEventListener('pageshow', read)
    document.addEventListener('visibilitychange', onVisible)
    // The engine claimed the store for a user the token did not name: read
    // the token again (a sign-in in this tab writes it before auth says so),
    // once per claimed user.
    let checked: string | null = null
    const off = paymentsStore.subscribe(() => {
      const { owner, session } = paymentsStore.get()
      if (owner === null || owner === session || owner === checked) return
      checked = owner
      read()
    })
    const detach = paymentsStore.attachShell()
    return () => {
      detach()
      off()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('focus', read)
      window.removeEventListener('pageshow', read)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  useEffect(() => {
    paymentsStore.onEngineWanted(() => setWanted(true))
  }, [])

  useLayoutEffect(() => {
    paymentsStore.readSession()
    paymentsStore.setAuth(
      isLoading ? 'loading' : isAuthenticated ? 'signed-in' : 'signed-out'
    )
    if (isLoading || isAuthenticated) return
    // Signed out by the server's answer: the token stored alone now is one
    // it rejected. It goes if it is still that token, alone, a moment
    // later, so the next load starts clean.
    const seen = tokenAlone()
    if (seen === null) return
    const id = window.setTimeout(() => {
      if (dropRejectedToken(seen)) paymentsStore.readSession()
    }, REJECTED_TOKEN_WAIT_MS)
    return () => window.clearTimeout(id)
  }, [isLoading, isAuthenticated])

  const here = useSyncExternalStore(
    paymentsStore.subscribe,
    readerHere,
    () => undefined
  )
  useEffect(() => {
    if (here === undefined || !tipsStored()) return
    void Promise.all([
      import('@/lib/payments/outbox'),
      import('@/lib/payments/leftTips'),
    ])
      .then(([{ createOutbox }, { leftTips }]) => {
        // Read again: somebody may have signed in while this loaded, and
        // the words of their own tips stay.
        paymentsStore.readSession()
        const now = readerHere()
        if (now === undefined) return
        createOutbox().clearOthers(now)
        leftTips.keepOnly(paymentsStore.get().session)
      })
      // Not loaded: at the next load of a page.
      .catch(() => {})
  }, [here])

  const signedIn = isAuthenticated && !isLoading
  const load = !Engine && (signedIn || wanted)
  useEffect(() => {
    if (!load || failedAt !== null) return
    let alive = true
    const own = attemptRef.current
    paymentsStore.set({ engine: 'loading' })
    // After first paint: the page and its text come first.
    const id = window.setTimeout(() => {
      engineCode
        .load()
        .then((m) => {
          if (!alive) return
          setEngine(() => m.PaymentsEngine)
          paymentsStore.set({ engine: 'ready' })
        })
        .catch(() => {
          if (!alive || attemptRef.current !== own) return
          // The failure first, then the store: a Try again that the store's
          // listeners start at once comes after it, so it wins.
          setFailedAt(Date.now())
          paymentsStore.fail()
        })
    }, 0)
    return () => {
      alive = false
      window.clearTimeout(id)
    }
    // Each Try again is a new attempt, even when the failure it answers has
    // not been rendered yet (failedAt still null).
  }, [load, failedAt, attempt])

  const onError = useCallback(() => {
    setFailedAt(Date.now())
    paymentsStore.fail()
  }, [])

  // Try again after a delay, and at once on navigation.
  const retry = useCallback(() => {
    setFailedAt(null)
    attemptRef.current += 1
    setAttempt(attemptRef.current)
    paymentsStore.set({ engine: Engine ? 'ready' : 'idle' })
  }, [Engine])
  useEffect(() => {
    if (failedAt === null) return
    const id = window.setTimeout(() => {
      delay.current = Math.min(delay.current * 2, MAX_RETRY_MS)
      retry()
    }, delay.current)
    return () => window.clearTimeout(id)
  }, [failedAt, retry])
  useEffect(
    () =>
      paymentsStore.onRetry(() => {
        // The engine's code failed (failedAt), or the engine said payments
        // are unavailable while loaded (no session answer): both load it
        // again, which asks the server again.
        if (failedAt === null && paymentsStore.get().engine !== 'failed') return
        delay.current = FIRST_RETRY_MS
        retry()
      }),
    [failedAt, retry]
  )
  const lastPath = useRef(pathname)
  useEffect(() => {
    if (lastPath.current === pathname) return
    lastPath.current = pathname
    if (failedAt === null) return
    delay.current = FIRST_RETRY_MS
    retry()
  }, [pathname, failedAt, retry])

  if (!Engine || failedAt !== null || !(signedIn || wanted)) return null
  return (
    <PaymentsBoundary key={attempt} onError={onError}>
      <Engine />
    </PaymentsBoundary>
  )
}
