// The read suite's stand-in for the page's clock
// (components/read/pageShown.ts). The suite's cases open an address and
// press at once: they stand for a reader who has been on the page a while,
// so here no press comes with the page. `?arrive=real` gives the real
// clock, for the cases of a press that does come with it (e2e/read.spec.ts).
//
// The stand-in still keeps the real time, and tells the fixture server of
// each press the real rule would have refused: one line in the server's
// output, with the run and how long the page had been up. A run of a suite
// so names its own cases that press with the page.
import * as real from '../../../components/read/pageShown'

const query = new URLSearchParams(location.search)
const realClock = query.get('arrive') === 'real'
const watch = realClock ? null : real.pageClock(window)

export const WITH_PAGE_MS = real.WITH_PAGE_MS

export function showingArticle(): void {
  if (watch) watch.showing()
  else real.showingArticle()
}

export function cameWithPage(madeAt: number): boolean {
  if (!watch) return real.cameWithPage(madeAt)
  const up = watch.upFor(madeAt)
  if (up < real.WITH_PAGE_MS)
    navigator.sendBeacon(
      `/api/with-page?run=${encodeURIComponent(query.get('run') ?? 'default')}&ms=${Math.round(up)}`
    )
  return false
}
