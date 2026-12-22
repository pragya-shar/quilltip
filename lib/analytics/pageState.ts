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
