/**
 * When the page the reader is on came in front of them, and whether a press
 * came with it.
 *
 * A reader opens an article by a press: a link on another site, a card in
 * the feed, a link in a chat, Back, a shared line's address. A second press
 * of the same gesture (a double click, a tap made again because nothing
 * seemed to happen) lands on the page that comes, and the tip button is at
 * a known place in its first paint. With quick tips on, one press sends.
 * So a press on the button that would send is not a tip while the page has
 * been up for less than `WITH_PAGE_MS`: the reader has not had the button
 * in view long enough to mean it.
 *
 * The page came up at the latest of:
 * - the first paint of the document (the browser's own record), or, for a
 *   page the browser prepared before the reader asked for it, the moment
 *   it was put in front of them (`activationStart`), or, for a tab opened
 *   in the background, the first time it was in view;
 * - a return from the back-forward cache (`pageshow`, persisted);
 * - the app showing this article in place of another page (`showing`).
 * No request header, no referrer and no record of the first press is read,
 * so every way in is one case. A time that cannot be read counts as now: a
 * press is then too soon, never taken on a guess.
 *
 * What is not counted: a return to a tab or a window that was in view
 * before.
 *
 * One clock only, the page's (`performance.now()`), for the page and for
 * the press: where it stands still while the computer sleeps, or jumps by
 * the sleep, both times move together, so a sleep neither holds a reader
 * back for longer than the limit nor lets a press through.
 */

/**
 * How long a page is up before a press on its tip button can send. Where
 * the figure comes from: the two presses of a double click are at most half
 * a second apart by default (Windows' double-click time; a reader can set
 * it longer), and browsers hold their own prompts against the same fault
 * for half a second (Chromium) to one second (Firefox's dialog delay). One
 * and a half seconds is above all three, and under the time it takes to
 * find and read the button. A press that is wrongly too soon costs one more
 * press, with the bar's words; a press that is wrongly taken costs money.
 */
export const WITH_PAGE_MS = 1500

type ShownWindow = {
  addEventListener(type: 'pageshow', listener: (event: Event) => void): void
  document: {
    visibilityState: string
    addEventListener(type: 'visibilitychange', listener: () => void): void
  }
  performance: Pick<
    Performance,
    'now' | 'getEntriesByName' | 'getEntriesByType'
  >
  location: { pathname: string }
}

export type PageClock = {
  /** The bar shows an article: on its mount, and when another article
   * takes its place. The document's own first page keeps its first paint. */
  showing(): void
  /** How long the page had been up when a press was made at `madeAt` (the
   * page's clock, `performance.now()`). */
  upFor(madeAt: number): number
  /** Whether a press made at `madeAt` came with the page. */
  cameWithPage(madeAt: number): boolean
}

export function pageClock(win: ShownWindow): PageClock {
  const now = () => win.performance.now()
  // Where the first paint cannot be read: this clock's own start, which is
  // later than the paint.
  const startedAt = now()
  const painted = (): number | null => {
    try {
      const paint = win.performance.getEntriesByName(
        'first-contentful-paint'
      )[0]
      return paint ? paint.startTime : null
    } catch {
      return null
    }
  }
  const navigation = () => {
    try {
      return win.performance.getEntriesByType('navigation')[0] as
        | (PerformanceEntry & { activationStart?: number })
        | undefined
    } catch {
      return undefined
    }
  }
  // A page the browser prepared ahead (from the address bar, from a search
  // page) is painted before the reader sees it: it came up when it was
  // activated. 0 for a page that was loaded in view.
  const activated = () => navigation()?.activationStart || 0
  // The address the document was loaded for: its first page is the one the
  // browser painted, not one the app showed later.
  const documentPath = ((): string | null => {
    try {
      const entry = navigation()
      return entry ? new URL(entry.name).pathname : null
    } catch {
      return null
    }
  })()
  // A tab opened in the background can be painted before the reader looks
  // at it: it came up when it was first in view. From the browser's record
  // where there is one; else from this clock's own watch, which begins
  // only if the page is hidden when the clock starts.
  const firstInViewOnRecord = (): number | null => {
    try {
      const first = win.performance
        .getEntriesByType('visibility-state')
        .find((entry) => entry.name === 'visible')
      return first ? first.startTime : null
    } catch {
      return null
    }
  }
  let unseen = win.document.visibilityState === 'hidden'
  let seenAt = 0
  win.document.addEventListener('visibilitychange', () => {
    if (!unseen || win.document.visibilityState !== 'visible') return
    unseen = false
    seenAt = now()
  })
  /** Not in view yet: now, so that nothing is taken. */
  const firstInView = () =>
    Math.max(firstInViewOnRecord() ?? 0, unseen ? now() : seenAt)
  let firstShowing = true
  /** The latest arrival after the first paint. */
  let later = 0
  win.addEventListener('pageshow', (event) => {
    if ((event as PageTransitionEvent).persisted) later = now()
  })
  const upFor = (madeAt: number) =>
    madeAt - Math.max(painted() ?? startedAt, activated(), firstInView(), later)
  return {
    showing() {
      const own = firstShowing && win.location.pathname === documentPath
      firstShowing = false
      if (!own) later = now()
    },
    upFor,
    cameWithPage: (madeAt) => upFor(madeAt) < WITH_PAGE_MS,
  }
}

let clock: PageClock | null = null
/** This page's clock, started where it is first asked for. */
function here(): PageClock | null {
  if (typeof window === 'undefined') return null
  return (clock ??= pageClock(window))
}

/** See `PageClock.showing`. */
export function showingArticle(): void {
  here()?.showing()
}

/** See `PageClock.cameWithPage`. With no page (a server), nothing is a
 * press. */
export function cameWithPage(madeAt: number): boolean {
  return here()?.cameWithPage(madeAt) ?? true
}
