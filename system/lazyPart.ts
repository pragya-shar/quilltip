import {
  createElement,
  useEffect,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import { afterLoadWhenIdle } from '@/lib/scheduling/afterLoadWhenIdle'

/** Where a part's code is: not asked for, on its way, here, or not loaded
 * after every retry. */
export type PartStatus = 'idle' | 'loading' | 'ready' | 'failed'

/** The waits before a failed load is tried again while a part is drawn,
 * in ms. After the last, the part is `failed` until the next intent or
 * mount asks again. */
export const PART_RETRY_MS: readonly number[] = [500, 2000, 5000]

export type LazyPart<P> = {
  /** Draws the component once its code is here; nothing until then. */
  Part: ComponentType<P>
  /** Starts the load; safe to call any number of times. */
  preload: () => void
  /** The load's status, for a caller that shows a wait or a failure. */
  useStatus: () => PartStatus
  /** The same, outside React. */
  status: () => PartStatus
}

/**
 * A part of a component that no reader needs before a press (the amount
 * tray, a hold's projection, a toast, the sheet layer), kept out of the
 * page's first load. Its code loads when the page is idle after load
 * (`preloadWhenIdle`), on intent (`preload` from a hover, touch or focus),
 * or when it is first drawn, whichever comes first.
 *
 * Unlike `React.lazy`, nothing suspends: until the code is here the part
 * draws nothing, and the component around it keeps its place, focus and
 * state. A failed load is tried again after `PART_RETRY_MS` while a part is
 * drawn, then waits for the next intent or mount; a caller reads
 * `useStatus` to show the wait or the failure instead of a blank.
 */
export function lazyPart<P extends object>(
  load: () => Promise<ComponentType<P>>,
  retryMs: readonly number[] = PART_RETRY_MS
): LazyPart<P> {
  let loaded: ComponentType<P> | null = null
  let state: PartStatus = 'idle'
  let failures = 0
  let retry: ReturnType<typeof setTimeout> | null = null
  let drawn = 0
  const listeners = new Set<() => void>()
  const emit = () => {
    for (const listener of listeners) listener()
  }

  const preload = () => {
    if (state === 'ready' || state === 'loading') return
    if (retry !== null) {
      clearTimeout(retry)
      retry = null
    }
    state = 'loading'
    emit()
    load().then(
      (component) => {
        loaded = component
        state = 'ready'
        failures = 0
        emit()
      },
      () => {
        const wait = retryMs[failures]
        failures++
        // Tried again on its own only while a part is drawn; else the next
        // intent or mount asks.
        if (wait !== undefined && drawn > 0) {
          state = 'loading'
          retry = setTimeout(() => {
            retry = null
            state = 'idle'
            preload()
          }, wait)
        } else {
          state = 'failed'
          if (wait === undefined) failures = 0
        }
        emit()
      }
    )
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
  const current = () => loaded
  const status = () => state

  function Part(props: P) {
    const Loaded = useSyncExternalStore(subscribe, current, current)
    useEffect(() => {
      drawn++
      return () => {
        drawn--
      }
    }, [])
    useEffect(() => {
      if (!Loaded) preload()
    }, [Loaded])
    return Loaded ? createElement(Loaded, props) : null
  }
  const useStatus = () => useSyncExternalStore(subscribe, status, status)
  return { Part, preload, useStatus, status }
}

/** Starts loading `part` once the page is idle after load; returns the
 * cancel. For a part that is not drawn yet but will be needed soon after a
 * press. */
export function preloadWhenIdle(part: { preload: () => void }): () => void {
  return afterLoadWhenIdle(part.preload)
}
