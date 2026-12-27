/** How long the system's passkey prompt may stay unanswered before the page
 * says where to look and offers a way out. Long enough for a person who saw
 * the prompt at once, and far under the prompt's own limit. */
export const PASSKEY_HINT_MS = 6_000

/** Where to look, when nothing has come of the prompt. */
export const PASSKEY_LOOK =
  'Still waiting. Look for a passkey prompt from your device or browser.'

/** A press that asks for a passkey is drawn as pressed at least this long,
 * also when the browser refuses at once and shows no prompt. The words that
 * say so may be the ones already there: the reader sees that this press was
 * heard, and that they answer it. */
export const PROMPT_SEEN_MS = 500

/**
 * Starts the minimum pressed-state clock on the press. Call `wait()` before
 * settling an instant refusal or unsupported check; call `end()` on a
 * passkey that was made or accepted, an explicit cancel, or teardown so no
 * timer lingers.
 */
export function startPromptSeen(): {
  wait: () => Promise<void>
  end: () => void
} {
  let done = false
  let release: (() => void) | null = null
  const timer = setTimeout(() => {
    done = true
    release?.()
    release = null
  }, PROMPT_SEEN_MS)
  return {
    wait() {
      if (done) return Promise.resolve()
      return new Promise<void>((resolve) => {
        release = resolve
      })
    },
    end() {
      if (done) return
      done = true
      clearTimeout(timer)
      release?.()
      release = null
    },
  }
}
