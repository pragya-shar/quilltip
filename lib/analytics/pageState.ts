import {
  PAGE_NOT_FOUND_TITLE,
  WRITER_NOT_FOUND_TITLE,
} from '@/lib/seo/notFoundTitles'

/**
 * True when the current document is a not-found page. Checks Next.js's own
 * `next-error` metadata marker first, then the site's two fixed not-found
 * titles, without reading or sending any page title text.
 */
export function isNotFoundDocument(): boolean {
  if (typeof document === 'undefined') return false
  if (document.querySelector('meta[name="next-error"][content="not-found"]')) {
    return true
  }
  return (
    document.title === PAGE_NOT_FOUND_TITLE ||
    document.title === WRITER_NOT_FOUND_TITLE
  )
}

/**
 * Returns the pathname of the browser's initial document navigation when
 * Navigation Timing is available, so buffered page-speed metrics from an
 * excluded first load are never attributed to a later public route.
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
