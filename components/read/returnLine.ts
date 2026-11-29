/**
 * Where the chosen line sat on the screen as the reader left the article to
 * sign in or set up, so the line comes back at the same place on return,
 * whatever the engine does with the scroll. Kept for this tab only, for one
 * page, and taken once. Nothing here names an account.
 */
const RETURN_KEY = 'quilltip:return-line'
const RETURN_LIMIT_MS = 30 * 60 * 1000

function store(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/** Records the chosen line's top on the screen for the page `path`. */
export function saveReturnTop(path: string) {
  const mark = document.querySelector('mark.qt-mark[data-state="chosen"]')
  if (!mark) return
  try {
    store()?.setItem(
      RETURN_KEY,
      JSON.stringify({
        path,
        top: Math.round(mark.getBoundingClientRect().top),
        at: Date.now(),
      })
    )
  } catch {
    // Storage blocked: the line comes back clear of the bar instead.
  }
}

/** The recorded top for the page `path`, once; null when there is none. */
export function takeReturnTop(path: string, now = Date.now()): number | null {
  try {
    const raw = store()?.getItem(RETURN_KEY) ?? null
    if (raw === null) return null
    store()?.removeItem(RETURN_KEY)
    const saved = JSON.parse(raw) as {
      path?: unknown
      top?: unknown
      at?: unknown
    }
    if (saved.path !== path || typeof saved.top !== 'number') return null
    if (typeof saved.at !== 'number' || now - saved.at > RETURN_LIMIT_MS)
      return null
    return saved.top
  } catch {
    return null
  }
}

export function clearReturnTop() {
  try {
    store()?.removeItem(RETURN_KEY)
  } catch {
    // Storage blocked: nothing was kept.
  }
}
