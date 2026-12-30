import { sheetStack } from '@/shell/sheetStack'
import { MODAL_ENTRY_EVENT } from '@/system/modalHistory'

/** Whether `href` is a place in the page that is open. */
export function onThisPage(href: string): boolean {
  const to = new URL(href, window.location.href)
  return (
    to.origin === window.location.origin &&
    to.pathname === window.location.pathname
  )
}

/**
 * Goes to a place in the page under the sheets. The router's own link would
 * scroll the page to its top, since no element has the place as its id; the
 * article's landing hears `hashchange`. It is an entry of its own, so Back
 * returns to where the writer was.
 */
export function goToWords(href: string) {
  sheetStack.closeAll()
  // After the sheets let go of the page's scroll.
  requestAnimationFrame(() => {
    window.history.pushState({}, '', new URL(href, window.location.href).hash)
    // The history grew by an entry at this same page.
    window.dispatchEvent(new Event(MODAL_ENTRY_EVENT))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
}
