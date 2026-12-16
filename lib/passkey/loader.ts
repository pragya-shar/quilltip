/**
 * Loads the passkey flow's code after the page, and says where it stands,
 * so a button can show it:
 * - `idle`: not asked yet;
 * - `loading`: the code or a challenge is on its way;
 * - `ready`: the code is here and a fresh challenge is held;
 * - `failed`: the code or the challenge did not come, or did not come in
 *   time (`LOAD_TIMEOUT_MS`, `BEGIN_TIMEOUT_MS`); a tap tries again;
 * - `busy`: the server said this network has made enough accounts or
 *   requests for now, or passkeys are busy for everyone
 *   (`PASSKEY_BUSY_NETWORK`, `PASSKEY_BUSY_REQUESTS`, `PASSKEY_BUSY`); it
 *   is asked again by itself after
 *   `BUSY_RETRY_MS`, and a tap asks again at once;
 * - `unavailable`: the server refuses passkeys on this page for good
 *   (`PASSKEY_UNAVAILABLE`, `ORIGIN_NOT_ALLOWED`); no tap can change that;
 * - `retired`: creating on a page another account's session retired
 *   (`PAGE_RETIRED`); no challenge is asked for and no tap can change that,
 *   only a full load.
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
import { PAGE_RETIRED } from './pageRetired'

export type LoaderState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'failed'
  | 'busy'
  | 'unavailable'
  | 'retired'

export type LoadedFlow = {
  prepare(): Promise<unknown>
  /** Whether a fresh challenge is held. */
  hasFresh(): boolean
  run(): Promise<PasskeyResult> | null
  /** Closes the system sheet; false once the device has answered. */
  cancel?(): boolean
  dispose(): void
}

/** Code that has not loaded by then is a failure, not a wait. */
export const LOAD_TIMEOUT_MS = 20_000

/**
 * The load with a time limit. A load that arrives after the limit is
 * disposed: the next tap loads again.
 */
function loadWithin(load: () => Promise<LoadedFlow>): Promise<LoadedFlow> {
  return new Promise((resolve, reject) => {
    let late = false
    const timer = setTimeout(() => {
      late = true
      reject(
        Object.assign(new Error('The passkey code did not load in time.'), {
          name: 'TimeoutError',
        })
      )
    }, LOAD_TIMEOUT_MS)
    load().then(
      (flow) => {
        clearTimeout(timer)
        if (late) flow.dispose()
        else resolve(flow)
      },
      (error: unknown) => {
        clearTimeout(timer)
        if (!late) reject(error)
      }
    )
  })
}

/** Refusals no retry can change: the button says passkeys are not here. */
const PERMANENT = new Set(['PASSKEY_UNAVAILABLE', 'ORIGIN_NOT_ALLOWED'])

/** Answers that pass with time: the caller's network, or everyone's. */
const BUSY = new Set([
  'PASSKEY_BUSY_NETWORK',
  'PASSKEY_BUSY_REQUESTS',
  'PASSKEY_BUSY',
])

/** After a busy network answer, the challenge is asked for again this late. */
export const BUSY_RETRY_MS = 5 * 60_000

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
  let retry: ReturnType<typeof setTimeout> | null = null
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
    if (state === 'unavailable' || state === 'retired') return
    set('loading')
    const loading = flow ? Promise.resolve(flow) : loadWithin(load)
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
          if (code && BUSY.has(code)) {
            set('busy')
            if (retry) clearTimeout(retry)
            retry = setTimeout(() => {
              retry = null
              if (gone || state !== 'busy') return
              state = 'idle'
              start()
            }, BUSY_RETRY_MS)
            return
          }
          set(
            code === PAGE_RETIRED
              ? 'retired'
              : code && PERMANENT.has(code)
                ? 'unavailable'
                : 'failed'
          )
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
        const next = () => {
          if (gone || state !== 'loading') return
          state = 'idle'
          start()
        }
        // A registration answered on a page that loads afresh rejects
        // (lib/passkey/ceremony.ts); its caller hears it.
        void started.then(next, next)
      }
      return started
    }
    if (state === 'failed' || state === 'idle' || state === 'busy') start()
    return null
  }

  return {
    start,
    run,
    refresh,
    cancel: () => flow?.cancel?.() ?? false,
    state: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      gone = true
      if (retry) clearTimeout(retry)
      retry = null
      flow?.dispose()
      flow = null
      listeners.clear()
    },
  }
}

export type FlowLoader = ReturnType<typeof createFlowLoader>

/** The parts of `document` the wiring needs. */
export type VisibilityTarget = {
  readonly visibilityState: string
  addEventListener(type: 'visibilitychange', listener: () => void): void
  removeEventListener(type: 'visibilitychange', listener: () => void): void
}

/**
 * The screen's wiring of a loader (`usePasskeyAuth`), without React:
 * - a browser without WebAuthn loads nothing and asks for no challenge
 *   (returns null);
 * - a renewal that failed (`onStale`, handed to the flow) makes the button
 *   stop reading ready;
 * - back from a hidden tab or a sleeping phone, a challenge that ended is
 *   fetched again before the next tap.
 * `stop` undoes all of it.
 */
export function startPasskeyLoader(deps: {
  supported: () => boolean
  doc: VisibilityTarget
  loadFlow: (onStale: () => void) => Promise<LoadedFlow>
}): { loader: FlowLoader; stop(): void } | null {
  if (!deps.supported()) return null
  const loader = createFlowLoader(() => deps.loadFlow(() => loader.refresh()))
  loader.start()
  const onVisible = () => {
    if (deps.doc.visibilityState === 'visible') loader.refresh()
  }
  deps.doc.addEventListener('visibilitychange', onVisible)
  return {
    loader,
    stop() {
      deps.doc.removeEventListener('visibilitychange', onVisible)
      loader.dispose()
    },
  }
}
