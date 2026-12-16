'use client'

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { createPortal } from 'react-dom'
import { modalStack } from '../modalStack'
import { useOnlyOne } from '../onlyOne'
import {
  dismissToast,
  toastDuration,
  toastStore,
  type ToastItem,
} from '../toast'
import { lazyPart, preloadWhenIdle } from '../lazyPart'

const none: readonly ToastItem[] = []

/** How long a toast waits for its code before its words show as plain
 * text. */
export const PLAIN_AFTER_MS = 300

// A toast's own code is not in the first load; the regions are. A toast
// raised before it loads waits in the store and shows once it is here, and
// its time starts then.
const Toast = lazyPart(() => import('./Toast').then((module) => module.Toast))

/**
 * Where toasts appear: mounted once by the shell, before any toast, so the
 * live regions exist when a toast arrives and screen readers announce it.
 * While a sheet or dialog is open, the region moves into it: a modal makes
 * the rest of the page inert and covers it in the top layer.
 *
 * The region is one element for the life of the page. Opening or closing a
 * modal moves that element in the document; React never remounts it, so a
 * toast keeps its time left and is not announced twice. A moved element
 * would start its entry animation again, so a toast drops it once it has
 * played (Toast). One region per page: a second is an error in
 * development.
 */
export function ToastRegion() {
  useOnlyOne('ToastRegion')
  useEffect(() => preloadWhenIdle(Toast), [])
  // Toasts wait for room only while an on-screen keyboard is up
  // (system/screenKeyboard.ts). A keyboard opens after a field takes focus,
  // so the watch starts at the first focus, or at once when focus is already
  // in the page, from the screen's size then; its code loads only then, not
  // with the page. A failed load tries again at the next focus. A load that
  // ends after the region left does nothing.
  useEffect(() => {
    let live = true
    const start = () => {
      const view = window.visualViewport
      if (!view) return
      window.removeEventListener('focusin', start, true)
      const seed = {
        width: view.width * view.scale,
        height: view.height * view.scale,
      }
      void import('../screenKeyboard').then(
        (module) => live && module.watchScreen(seed),
        () => live && window.addEventListener('focusin', start, true)
      )
    }
    window.addEventListener('focusin', start, true)
    if (document.activeElement !== document.body) start()
    return () => {
      live = false
      window.removeEventListener('focusin', start, true)
    }
  }, [])
  const items = useSyncExternalStore(
    toastStore.subscribe,
    toastStore.get,
    () => none
  )
  const host = useSyncExternalStore(
    modalStack.subscribe,
    modalStack.top,
    () => null
  )
  const anchor = useRef<HTMLDivElement>(null)
  // A toast's words never wait for its code. Raised before the code is
  // here, a toast shows its words as plain text in its live region once
  // PLAIN_AFTER_MS has passed (or at once when the code failed), and leaves
  // after the usual time. When the code lands, a toast already shown plain
  // is drawn in full in a list that is not live, so it is announced once,
  // with its actions; the plain words leave the live region unannounced.
  const toastCode = Toast.useStatus()
  const ready = toastCode === 'ready'
  const raisedAt = useRef(new Map<number, number>())
  const shownPlain = useRef(new Set<number>())
  // A tick only re-renders; the clock is read where it is needed.
  const [tick, setTick] = useState(0)
  const now = Date.now()
  for (const item of items)
    if (!raisedAt.current.has(item.id)) raisedAt.current.set(item.id, now)
  // Forget toasts that left.
  for (const id of raisedAt.current.keys())
    if (!items.some((item) => item.id === id)) {
      raisedAt.current.delete(id)
      shownPlain.current.delete(id)
    }
  const waiting = !ready && items.length > 0
  useEffect(() => {
    if (!waiting) return
    Toast.preload()
    const next = Math.min(
      ...items.map((item) => {
        const left =
          PLAIN_AFTER_MS - (Date.now() - (raisedAt.current.get(item.id) ?? 0))
        return left > 0 ? left : Infinity
      })
    )
    if (next === Infinity) return
    const timer = setTimeout(() => setTick((t) => t + 1), next)
    return () => clearTimeout(timer)
  }, [waiting, items, tick])
  const plainNow = (item: ToastItem) =>
    !ready &&
    (toastCode === 'failed' ||
      now - (raisedAt.current.get(item.id) ?? now) >= PLAIN_AFTER_MS)
  const plainItems = items.filter(plainNow)
  for (const item of plainItems) shownPlain.current.add(item.id)
  // A plain toast leaves after the usual time; drawn in full, its own
  // timer takes over.
  const plainKey = plainItems.map((item) => item.id).join(',')
  useEffect(() => {
    if (!plainKey) return
    const timers = plainItems.map((item) =>
      setTimeout(() => dismissToast(item.id), toastDuration(item))
    )
    return () => timers.forEach(clearTimeout)
    // The ids are the key; the items are read as they are now.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plainKey])
  const settled = ready
    ? items.filter((item) => shownPlain.current.has(item.id))
    : []
  const draw = (item: ToastItem) =>
    ready ? (
      shownPlain.current.has(item.id) ? null : (
        <Toast.Part key={item.id} item={item} />
      )
    ) : plainNow(item) ? (
      <p key={item.id} className="qt-toast" data-plain="">
        {item.title}
        {item.description ? ` ${item.description}` : null}
      </p>
    ) : null
  // Created after hydration: the server draws only the anchor.
  const [region, setRegion] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    const node = document.createElement('div')
    node.className = 'qt-toasts'
    setRegion(node)
    return () => node.remove()
  }, [])
  useLayoutEffect(() => {
    if (!region) return
    const parent = host ?? anchor.current
    if (parent && region.parentNode !== parent) parent.append(region)
  }, [host, region])

  const polite = items.filter((item) => item.tone !== 'failure')
  const urgent = items.filter((item) => item.tone === 'failure')
  return (
    <>
      <div ref={anchor} className="qt-toasts-anchor" />
      {region
        ? createPortal(
            <>
              <div
                role="alert"
                aria-live="assertive"
                className="qt-toasts__list"
              >
                {urgent.map(draw)}
              </div>
              <div role="status" aria-live="polite" className="qt-toasts__list">
                {polite.map(draw)}
              </div>
              {/* Shown plain first, then drawn in full: not announced twice. */}
              <div className="qt-toasts__list" data-settled="">
                {settled.map((item) => (
                  <Toast.Part key={item.id} item={item} />
                ))}
              </div>
            </>,
            region
          )
        : null}
    </>
  )
}
