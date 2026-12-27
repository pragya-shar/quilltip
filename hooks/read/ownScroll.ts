/**
 * The page has put the reader in place itself, so the browser does not. As a
 * reload or Back ends, Chromium goes to the scroll of the last visit once
 * more, whatever moved the page before; the text can take other room now (the
 * reading font is there on one of two visits only), and that scroll is then
 * another line. Once the page has loaded, the entry is the browser's again,
 * and the next reload starts at the place at once.
 */
export function ownScroll() {
  if (history.scrollRestoration === 'manual') return
  history.scrollRestoration = 'manual'
  const stop = new AbortController()
  const giveBack = () => {
    stop.abort()
    history.scrollRestoration = 'auto'
  }
  // After what the browser does for the load itself.
  const loaded = () => setTimeout(giveBack)
  if (document.readyState === 'complete') loaded()
  else window.addEventListener('load', loaded, { signal: stop.signal })
  window.addEventListener('pagehide', giveBack, { signal: stop.signal })
}
