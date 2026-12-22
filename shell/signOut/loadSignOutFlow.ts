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

// Count from the press, even when idle warming started the import.
// A late import can only resolve its abandoned promise, never start sign-out.
export const SIGN_OUT_LOAD_MS = 4_000

export async function loadForSignOut(): Promise<Flow> {
  const attempt = loadSignOutFlow()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      attempt,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (started === attempt) started = null
          reject(new Error('Sign-out did not load in time'))
        }, SIGN_OUT_LOAD_MS)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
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
