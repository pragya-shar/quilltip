import { safeAnalyticsPath } from './paths'

/**
 * True when the current document is a shell not-found page, using the
 * synchronous `data-not-found` attribute rendered by `app/(app)/not-found.tsx`
 * (shared by site and writer not-found pages). Does not inspect `document.title`,
 * so a stale not-found title during an in-app return to Today cannot hide the
 * next page's consent block or page view.
 */
export function isNotFoundDocument(): boolean {
  if (typeof document === 'undefined') return false
  return Boolean(document.querySelector('[data-not-found]'))
}

// Sticky page-load state: once this document load leaves the page kind of its
// initial load (including any excluded route, not-found page, or different
// public page kind), unmounts the shell consent boundary, or sees consent
// denied, every later page-speed metric is dropped until the next full load.
// INP and CLS cover the entire life of a page load rather than a single
// in-app route, so reporting them after returning to a public page could
// attribute interaction or layout shift from a private, excluded, or other
// page, or from a period when analytics was off.
let vitalsDisabledForPageLoad = false
let initialVitalsKind: string | null | undefined

export function disableVitalsForPageLoad(): void {
  vitalsDisabledForPageLoad = true
}

export function areVitalsDisabledForPageLoad(): boolean {
  return vitalsDisabledForPageLoad
}

/**
 * Records the current route against this page load's initial page kind.
 * Any excluded route, not-found page, or change to another public page kind
 * disables page-speed reporting for the rest of this page load.
 */
export function observeRouteForVitals(
  pathname: string,
  notFound: boolean
): void {
  if (vitalsDisabledForPageLoad) return
  if (notFound) {
    vitalsDisabledForPageLoad = true
    return
  }
  const currentKind = safeAnalyticsPath(pathname)
  if (!currentKind) {
    vitalsDisabledForPageLoad = true
    return
  }
  if (initialVitalsKind === undefined) {
    const initialPath = initialDocumentPathname()
    if (initialPath !== null) {
      const navKind = safeAnalyticsPath(initialPath)
      if (!navKind) {
        vitalsDisabledForPageLoad = true
        return
      }
      initialVitalsKind = navKind
    } else {
      initialVitalsKind = currentKind
    }
  }
  if (initialVitalsKind !== currentKind) {
    vitalsDisabledForPageLoad = true
  }
}

/**
 * Returns the pathname of the browser's initial document navigation when
 * Navigation Timing is available, so buffered page-speed metrics from an
 * excluded first load (or from a different page kind before SPA navigation)
 * are never attributed to a later public route.
 */
export function initialDocumentPathname(): string | null {
  if (typeof performance === 'undefined') return null
  const entry = performance.getEntriesByType?.('navigation')?.[0] as
    | { name?: string }
    | undefined
  if (!entry?.name) return null
  try {
    return new URL(entry.name).pathname
  } catch {
    return null
  }
}
