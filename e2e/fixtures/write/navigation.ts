import { useEffect, useState, useSyncExternalStore } from 'react'
import { useRouter as useFixtureRouter } from '../system/navigation'

export { useSearchParams } from '../system/navigation'

// next/navigation for the Write fixture, as the App Router (Next 16)
// behaves:
// - the router navigates in the page (no new document), so the shell sees
//   the path change and closes its sheets, and the page shown changes;
// - a script's history.pushState or history.replaceState moves the
//   pathname but not the page shown (the editor rewrites its own address
//   once the account holds the draft);
// - but, as Next's patched history does (client/components/app-router.js),
//   a call whose state carries the router's own mark (`__NA` or `_N`) is
//   taken as the router's: usePathname does not follow it. The router
//   writes that mark into every entry, and a call that keeps the entry's
//   state (shell/address.ts replaceAddressInView) keeps it, so after such a
//   rename usePathname still says the old path, as in the app. A page must
//   read window.location for the address the person is on;
// - Back and Forward (popstate) move both. A test moves them with
//   history.pushState and a popstate event, as a client navigation would.
const MOVED = 'qt-fixture:moved'
const ARRIVED = 'qt-fixture:arrived'

type Mark = { __NA?: unknown; _N?: unknown } | null | undefined
const routers = (data: unknown) =>
  Boolean((data as Mark)?.__NA || (data as Mark)?._N)

/** What usePathname says: the router's own idea of the path. */
let routerPath = typeof window === 'undefined' ? '/' : location.pathname

if (typeof window !== 'undefined') {
  const originalReplace = window.history.replaceState.bind(window.history)
  // The entry the router hydrated on carries its mark.
  originalReplace({ ...(window.history.state ?? {}), __NA: true }, '')
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = window.history[name].bind(window.history)
    window.history[name] = (...args: Parameters<History['pushState']>) => {
      const [data, unused, url] = args
      if (routers(data)) {
        original(data, unused, url)
      } else {
        // Someone else's call: the router follows it, and its mark is
        // copied into the new entry's state, as Next does.
        const mark = (window.history.state as Mark)?.__NA
        original(
          mark ? { ...((data as object | null) ?? {}), __NA: mark } : data,
          unused,
          url
        )
        // Next follows only a call that names an address.
        if (url != null)
          routerPath = new URL(String(url), location.href).pathname
      }
      window.dispatchEvent(new Event(MOVED))
    }
  }
  window.addEventListener('popstate', () => {
    routerPath = location.pathname
  })
}

function navigate(href: string, how: 'push' | 'replace') {
  const url = new URL(href, window.location.href)
  if (url.origin !== window.location.origin) {
    window.location.assign(url.href)
    return
  }
  const to = `${url.pathname}${url.search}${url.hash}`
  routerPath = url.pathname
  if (how === 'push') window.history.pushState({ __NA: true }, '', to)
  else window.history.replaceState({ __NA: true }, '', to)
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
    () => routerPath,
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
