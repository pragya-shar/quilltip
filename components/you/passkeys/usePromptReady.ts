import { useEffect, useSyncExternalStore } from 'react'
import type { Flow } from './flow'
import { answers, askKey, type Ask } from './prepared'
import type { Sheet } from './sheet'

/** How long before the end the source is asked whether the same thing holds
 * longer, so its button never waits in between. */
export const EARLY_MS = 5_000

const watchPage = (tell: () => void) => {
  document.addEventListener('visibilitychange', tell)
  return () => document.removeEventListener('visibilitychange', tell)
}
const isShown = () => document.visibilityState === 'visible'

/**
 * Gets what the prompt of the next button needs, while that button stands on
 * a page someone sees, and again when it runs out. A phone opens a prompt only
 * inside the press, so nothing can be asked for then.
 */
export function usePromptReady(sheet: Sheet, ask: Ask | null, flow: Flow) {
  const shown = useSyncExternalStore(watchPage, isShown, () => false)
  const idle = flow.busy === null
  const key = ask && askKey(ask)
  /** 0: nothing is held that can be used. */
  const until = ask && answers(flow.held, ask) ? flow.held.until : 0
  useEffect(() => {
    if (!key || !idle || !shown) return
    const left = until ? Math.max(0, until - Date.now()) : 0
    const early = setTimeout(sheet.prepare, Math.max(0, left - EARLY_MS))
    const end = until ? setTimeout(sheet.lapse, left) : undefined
    return () => {
      clearTimeout(early)
      clearTimeout(end)
    }
  }, [key, until, idle, shown, sheet])
}
