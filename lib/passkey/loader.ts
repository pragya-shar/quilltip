/**
 * Loads the passkey flow's code after the page, and says where it stands,
 * so a button can show it:
 * - `idle`: not asked yet;
 * - `loading`: the code or a challenge is on its way;
 * - `ready`: the code is here and a fresh challenge is held;
 * - `failed`: the code or the challenge did not come (or did not answer in
 *   time); a tap tries again;
 * - `unavailable`: the server refuses passkeys on this page for good
 *   (`PASSKEY_UNAVAILABLE`, `ORIGIN_NOT_ALLOWED`); no tap can change that.
 *
 * `run` is called from the tap. When the flow is ready with a fresh
 * challenge it calls the flow's own `run` at once, with nothing awaited
 * first, so the system sheet opens inside that tap. Otherwise it returns
 * null: while loading the button is busy; with no fresh challenge (it ended,
 * its renewal failed, or timers were held back in a hidden tab) or after a
 * failure, the tap fetches again. The person then taps once more, since a
 * sheet opened after an await could be refused.
 */
import type { PasskeyResult } from './ceremony'

export type LoaderState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'failed'
  | 'unavailable'

export type LoadedFlow = {
  prepare(): Promise<unknown>
  /** Whether a fresh challenge is held. */
  hasFresh(): boolean
  run(): Promise<PasskeyResult> | null
  dispose(): void
}

/** Refusals no retry can change: the button says passkeys are not here. */
const PERMANENT = new Set(['PASSKEY_UNAVAILABLE', 'ORIGIN_NOT_ALLOWED'])

function serverCode(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  if (data && typeof data === 'object' && 'code' in data) {
    return String((data as { code: unknown }).code)
  }
  return null
}

export function createFlowLoader(load: () => Promise<LoadedFlow>) {
  let state: LoaderState = 'idle'
  let flow: LoadedFlow | null = null
  let gone = false
  const listeners = new Set<() => void>()

  function set(next: LoaderState) {
    state = next
    for (const listener of listeners) listener()
  }

  /**
   * Loads the flow (once) and fetches its challenge. Ready only when both
   * are held: a tap without a held challenge would wait for the network
   * before WebAuthn, which a strict browser refuses. Safe to call again.
   */
  function start() {
    if (gone || state === 'loading' || state === 'ready') return
    if (state === 'unavailable') return
    set('loading')
    const loading = flow ? Promise.resolve(flow) : load()
    loading
      .then((loaded) => {
        if (gone) {
          loaded.dispose()
          return false
        }
        flow = loaded
        return loaded.prepare().then(() => true)
      })
      .then(
        (held) => {
          if (held && !gone) set('ready')
        },
        (error: unknown) => {
          if (gone) return
          const code = serverCode(error)
          set(code && PERMANENT.has(code) ? 'unavailable' : 'failed')
        }
      )
  }

  /**
   * Shown as ready with no fresh challenge (it ended, its renewal failed,
   * or timers were held back): back to loading, and fetch one.
   */
  function refresh() {
    if (gone || state !== 'ready' || !flow || flow.hasFresh()) return
    state = 'idle'
    start()
  }

  function run(): Promise<PasskeyResult> | null {
    if (state === 'ready' && flow) {
      if (!flow.hasFresh()) {
        refresh()
        return null
      }
      const started = flow.run()
      // The challenge is used once; the button waits for the next one.
      if (started) {
        set('loading')
        void started.finally(() => {
          if (gone || state !== 'loading') return
          state = 'idle'
          start()
        })
      }
      return started
    }
    if (state === 'failed' || state === 'idle') start()
    return null
  }

  return {
    start,
    run,
    refresh,
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      gone = true
      flow?.dispose()
      flow = null
      listeners.clear()
    },
  }
}

export type FlowLoader = ReturnType<typeof createFlowLoader>
