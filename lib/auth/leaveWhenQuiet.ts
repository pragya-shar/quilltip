/**
 * Leaving the sign-in page after a successful sign-in, without the
 * browser's "Leave page?".
 *
 * Code on the page may warn before it unloads while something of its own
 * is on its way: the backend client while one of its requests is pending,
 * and the auth library while it refreshes the session token. On a page that
 * starts with a stored token it refreshes once, a few milliseconds after the
 * backend confirms the token the page holds. A page that starts signed out
 * keeps the token of its sign-in (components/providers/AuthSessionProvider.tsx
 * `keepsToken`) and refreshes it only shortly before it ends. The sign-in page therefore asks the page itself whether leaving
 * now would warn: it dispatches a `beforeunload` that can be cancelled and
 * looks whether any listener cancelled it. It asks again every
 * PROBE_EVERY_MS. With `awaitGuardMs`, a page that is quiet so far waits
 * that long for the refresh to begin, then for it to end; a quiet moment
 * before the refresh has begun is not enough, because the refresh can
 * start between the question and the browser's own unload. At most
 * QUIET_WAIT_MS in all, then it navigates. No warning is ever silenced;
 * past the limit the navigation goes anyway, and on a very slow
 * connection the browser may then still ask.
 *
 * An accepted limit on every page: a full load or a tab close in the first
 * moment after a page lands can meet the browser's "Leave page?" while that
 * refresh runs, because leaving mid-refresh can lose the single-use refresh
 * token and sign the reader out (in-app navigation never unloads, so it
 * never asks; a probe leaves by an in-app link or waits until
 * `wouldWarn(window)` is false).
 */
export const QUIET_WAIT_MS = 2_000
export const PROBE_EVERY_MS = 25
/** How long a quiet page waits for the auth library's refresh to begin. */
export const REFRESH_START_WAIT_MS = 600
/** How often a page asks while it waits for the refresh to begin: the
 * refresh can be over in about 10 ms, so asking every PROBE_EVERY_MS could
 * miss it and wait the whole REFRESH_START_WAIT_MS. */
export const AWAIT_PROBE_EVERY_MS = 4

/**
 * Set on every event the page dispatches to ask, so a listener can tell
 * it from a real unload. Each one is a real event to every `beforeunload`
 * listener on the page, up to about REFRESH_START_WAIT_MS /
 * AWAIT_PROBE_EVERY_MS + QUIET_WAIT_MS / PROBE_EVERY_MS times: a listener
 * with side effects (a save, a beacon) must not be on a page that uses
 * this, or must return early for an event that has this property. On /signin today the only
 * listeners are the backend client's request guard and the auth library's
 * refresh guard, which only look.
 */
export const UNLOAD_PROBE = 'quilltipUnloadProbe'

/** Whether an unload now would be warned about, by any listener. */
export function wouldWarn(target: EventTarget): boolean {
  const asked = new Event('beforeunload', { cancelable: true })
  Object.defineProperty(asked, UNLOAD_PROBE, { value: true })
  target.dispatchEvent(asked)
  return asked.defaultPrevented
}

export async function leaveWhenQuiet(
  go: () => void,
  limitMs = QUIET_WAIT_MS,
  target: EventTarget | null = typeof window === 'undefined' ? null : window,
  awaitGuardMs = 0
): Promise<void> {
  const started = Date.now()
  let warned = false
  while (target && Date.now() - started < limitMs) {
    if (wouldWarn(target)) warned = true
    else if (warned || Date.now() - started >= awaitGuardMs) break
    const every =
      warned || !awaitGuardMs ? PROBE_EVERY_MS : AWAIT_PROBE_EVERY_MS
    await new Promise((resolve) => setTimeout(resolve, every))
  }
  go()
}
