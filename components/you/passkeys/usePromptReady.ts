import { useEffect, useSyncExternalStore, type Dispatch } from 'react'
import type { Flow, FlowEvent, PromptStep } from './flow'
import type { PasskeysSource } from './source'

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
export function usePromptReady({
  step,
  flow,
  source,
  dispatch,
}: {
  step: PromptStep | null
  flow: Flow
  source: PasskeysSource
  dispatch: Dispatch<FlowEvent>
}) {
  const shown = useSyncExternalStore(watchPage, isShown, () => false)
  const idle = flow.busy === null
  const until = flow.held?.step === step ? (flow.held?.until ?? null) : null
  useEffect(() => {
    if (!step || !idle || !shown) return
    let gone = false
    const ask = async () => {
      const result = await source.ready(step)
      // What is held stays good until its end, whatever is said before that.
      if (gone || (until !== null && !('until' in result))) return
      dispatch({ type: 'ready', step, result })
    }
    const left = until === null ? 0 : until - Date.now()
    const early = setTimeout(ask, Math.max(0, left - EARLY_MS))
    const end =
      until === null
        ? undefined
        : setTimeout(() => dispatch({ type: 'lapsed' }), Math.max(0, left))
    return () => {
      gone = true
      clearTimeout(early)
      clearTimeout(end)
    }
  }, [step, until, idle, shown, source, dispatch])
}
