/**
 * Loads the passkey flow's code after the page, and says where it stands,
 * so a button can show it: `idle` (not asked yet), `loading`, `ready`, or
 * `failed` (the code did not load; a tap loads it again).
 *
 * `run` is called from the tap. When the flow is ready it calls the flow's
 * own `run` at once, with nothing awaited first, so the system sheet opens
 * inside that tap. Otherwise it returns null: while loading the button is
 * busy, and after a failure the tap starts a new load. The person then taps
 * again, since a sheet opened after an await could be refused.
 */
import type { PasskeyResult } from './ceremony'

export type LoaderState = 'idle' | 'loading' | 'ready' | 'failed'

export type LoadedFlow = {
  prepare(): Promise<unknown>
  run(): Promise<PasskeyResult> | null
  dispose(): void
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

  /** Loads the flow and fetches its challenge. Safe to call again. */
  function start() {
    if (gone || state === 'loading' || state === 'ready') return
    set('loading')
    load().then(
      (loaded) => {
        if (gone) return loaded.dispose()
        flow = loaded
        set('ready')
        // A failed challenge fetch is retried by the tap itself.
        void loaded.prepare().catch(() => {})
      },
      () => {
        if (!gone) set('failed')
      }
    )
  }

  function run(): Promise<PasskeyResult> | null {
    if (state === 'ready' && flow) return flow.run()
    if (state === 'failed' || state === 'idle') start()
    return null
  }

  return {
    start,
    run,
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
