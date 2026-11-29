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
  // If a toast's own code does not load after its retries, the words still
  // show and are announced, as plain text, and leave after the usual time.
  const toastCode = Toast.useStatus()
  const plain = toastCode === 'failed'
  useEffect(() => {
    if (!plain) return
    const timers = items.map((item) =>
      setTimeout(() => dismissToast(item.id), toastDuration(item))
    )
    return () => timers.forEach(clearTimeout)
  }, [plain, items])
  const draw = (item: ToastItem) =>
    plain ? (
      <p key={item.id} className="qt-toast" data-plain="">
        {item.title}
        {item.description ? ` ${item.description}` : null}
      </p>
    ) : (
      <Toast.Part key={item.id} item={item} />
    )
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
            </>,
            region
          )
        : null}
    </>
  )
}
