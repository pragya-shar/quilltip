import { PROMPT_SEEN_MS } from './promptWait'

/** A refusal faster than a person can see a system prompt and dismiss it.
 * Below this (both by timer and by clock, so a tab paused while a real
 * prompt is up never counts as instant), the browser refused with no prompt. */
export const INSTANT_REFUSAL_MS = 150

/**
 * Starts the minimum pressed-state clock on the press. Kept in its own
 * lazy-only module (imported only by ceremony.ts and approve.ts) so pages
 * that read `PASSKEY_HINT_MS` or `PASSKEY_LOOK` in their first load never
 * bundle it.
 *
 * Call `wait()` before settling an instant refusal or unsupported check;
 * call `instant()` when WebAuthn rejects to tell whether it refused before a
 * person could close a prompt; call `end()` on a passkey that was made or
 * accepted, an explicit cancel, or teardown so no timer lingers.
 */
export function startPromptSeen(now: () => number = Date.now): {
  wait: () => Promise<void>
  instant: () => boolean
  end: () => void
} {
  const startedAt = now()
  let fast = true
  const fastTimer = setTimeout(() => {
    fast = false
  }, INSTANT_REFUSAL_MS)
  let done = false
  let release: (() => void) | null = null
  const timer = setTimeout(() => {
    done = true
    release?.()
    release = null
  }, PROMPT_SEEN_MS)
  return {
    instant() {
      if (!fast) return false
      const elapsed = now() - startedAt
      return elapsed >= 0 && elapsed < INSTANT_REFUSAL_MS
    },
    wait() {
      if (done) return Promise.resolve()
      return new Promise<void>((resolve) => {
        release = resolve
      })
    },
    end() {
      fast = false
      clearTimeout(fastTimer)
      if (done) return
      done = true
      clearTimeout(timer)
      release?.()
      release = null
    },
  }
}
