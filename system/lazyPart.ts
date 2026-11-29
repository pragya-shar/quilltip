import {
  createElement,
  useEffect,
  useSyncExternalStore,
  type ComponentType,
} from 'react'
import { afterLoadWhenIdle } from '@/lib/scheduling/afterLoadWhenIdle'

/**
 * A part of a component that no reader needs before a press (the amount
 * tray, a hold's projection, a toast, the balance's frame), kept out of the
 * page's first load. Its code loads when the page is idle after load, on
 * intent (`preload` from a hover, touch or focus), or when it is first
 * drawn, whichever comes first.
 *
 * Unlike `React.lazy`, nothing suspends: until the code is here the part
 * draws nothing, and the component around it keeps its place, focus and
 * state. A failed load is forgotten, so the next use loads afresh.
 */
export function lazyPart<P extends object>(
  load: () => Promise<ComponentType<P>>
): { Part: ComponentType<P>; preload: () => void } {
  let loaded: ComponentType<P> | null = null
  let pending: Promise<void> | null = null
  let idle: (() => void) | null = null
  const listeners = new Set<() => void>()

  const preload = () => {
    if (loaded || pending) return
    pending = load().then(
      (component) => {
        loaded = component
        for (const listener of listeners) listener()
      },
      () => {
        pending = null
      }
    )
  }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    // The first part on the page asks for its code once the page is idle.
    idle ??= afterLoadWhenIdle(preload)
    return () => {
      listeners.delete(listener)
    }
  }
  const current = () => loaded

  function Part(props: P) {
    const Loaded = useSyncExternalStore(subscribe, current, current)
    useEffect(() => {
      if (!Loaded) preload()
    }, [Loaded])
    return Loaded ? createElement(Loaded, props) : null
  }
  return { Part, preload }
}

/** Starts loading `part` once the page is idle after load. For a part that
 * is not drawn yet but will be needed soon after a press. */
export function preloadWhenIdle(part: { preload: () => void }): () => void {
  return afterLoadWhenIdle(part.preload)
}
