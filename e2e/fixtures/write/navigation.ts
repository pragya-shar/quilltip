import { useEffect, useState, useSyncExternalStore } from 'react'
import { useRouter as useFixtureRouter } from '../system/navigation'

export { useSearchParams } from '../system/navigation'

// next/navigation for the Write fixture, as the App Router behaves:
// - the router navigates in the page (no new document), so the shell sees
//   the path change and closes its sheets, and the page shown changes;
// - a script's history.pushState or history.replaceState moves the
//   pathname but not the page shown (the editor rewrites its own address
//   once the account holds the draft);
// - Back and Forward (popstate) move both. A test moves them with
//   history.pushState and a popstate event, as a client navigation would.
const MOVED = 'qt-fixture:moved'
const ARRIVED = 'qt-fixture:arrived'

if (typeof window !== 'undefined') {
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = window.history[name].bind(window.history)
    window.history[name] = (...args: Parameters<History['pushState']>) => {
      original(...args)
      window.dispatchEvent(new Event(MOVED))
    }
  }
}

function navigate(href: string, how: 'push' | 'replace') {
  const url = new URL(href, window.location.href)
  if (url.origin !== window.location.origin) {
    window.location.assign(url.href)
    return
  }
  const to = `${url.pathname}${url.search}${url.hash}`
  if (how === 'push') window.history.pushState(null, '', to)
  else window.history.replaceState(null, '', to)
  window.dispatchEvent(new Event(ARRIVED))
}

const subscribe = (listener: () => void) => {
  window.addEventListener('popstate', listener)
  window.addEventListener(MOVED, listener)
  return () => {
    window.removeEventListener('popstate', listener)
    window.removeEventListener(MOVED, listener)
  }
}

export const usePathname = () =>
  useSyncExternalStore(
    subscribe,
    () => location.pathname,
    () => '/'
  )

export const useRouter = () => {
  const fixture = useFixtureRouter()
  return {
    push: (href: string) => navigate(href, 'push'),
    replace: (href: string) => navigate(href, 'replace'),
    refresh: () => {},
    back: () => window.history.back(),
    prefetch: fixture.prefetch,
  }
}

/** The page the fixture shows: changed by the router and by Back or
 * Forward, never by a page rewriting its own address. */
export function useShownPath(): string {
  const [path, setPath] = useState(() => window.location.pathname)
  useEffect(() => {
    const arrive = () => setPath(window.location.pathname)
    window.addEventListener(ARRIVED, arrive)
    window.addEventListener('popstate', arrive)
    return () => {
      window.removeEventListener(ARRIVED, arrive)
      window.removeEventListener('popstate', arrive)
    }
  }, [])
  return path
}
