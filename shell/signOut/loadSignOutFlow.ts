/**
 * The sign-out flow's chunk (signOutFlow.tsx), loaded when the control is
 * pressed and warmed once the page is idle, so a press normally finds it
 * here. A failed load is forgotten, so Try again loads afresh.
 */
type Flow = typeof import('./signOutFlow')

let loader: () => Promise<Flow> = () => import('./signOutFlow')
let started: Promise<Flow> | null = null

/** Starts loading the flow; safe to call many times. */
export function loadSignOutFlow(): Promise<Flow> {
  if (!started) {
    const attempt = loader()
    started = attempt
    attempt.catch(() => {
      if (started === attempt) started = null
    })
  }
  return started
}

/** Warms the flow when the browser is idle; a failure here stays quiet. */
export function warmSignOutFlowWhenIdle(): () => void {
  if (typeof window === 'undefined') return () => {}
  const warm = () => void loadSignOutFlow().catch(() => {})
  const idle = window as {
    requestIdleCallback?: (run: () => void, o?: { timeout: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (idle.requestIdleCallback) {
    const id = idle.requestIdleCallback(warm, { timeout: 3_000 })
    return () => idle.cancelIdleCallback?.(id)
  }
  const id = window.setTimeout(warm, 1_500)
  return () => window.clearTimeout(id)
}

/** For tests: replace how the flow loads. */
export function setSignOutFlowLoader(next: () => Promise<Flow>) {
  loader = next
  started = null
}
