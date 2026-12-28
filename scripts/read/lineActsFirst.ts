import { beforeAll, expect, vi } from 'vitest'
import type { LineKeep } from '@/components/read/LineActs'

/**
 * For a test that draws the tip bar alone with a chosen line. Keep and
 * Share load after the page (components/read/lineActsPart.ts), and their
 * Keep sets up its mutations on the Convex client the reader's island runs
 * under, so a bar drawn alone in a test stubs them, and gives the bar the
 * island's Keep state as `noKeep`:
 *
 *   import { lineActsFirst, noKeep } from './lineActsFirst'
 *   lineActsFirst()
 *   // and `keep: noKeep` in the bar's props
 */

/** The island's Keep state for a bar drawn alone: nothing kept, nothing
 * under way, and what Keep reports goes nowhere. */
export const noKeep: LineKeep = {
  kept: [],
  setKept: () => {},
  pending: false,
  setPending: () => {},
  resumed: null,
  setResumed: () => {},
}

/** Keep's mutations, for a test with no Convex client: nothing is saved. */
export const passageActionsStub = () => ({
  usePassageActions: () => ({
    keep: async () => null,
    remove: async () => false,
  }),
})

/** Loads the part and waits for it: a line is then drawn with Keep and
 * Share here, on a fast machine and on a slow one. */
export async function lineActsLoaded() {
  const { LineActsPart } = await import('@/components/read/lineActsPart')
  LineActsPart.preload()
  // A busy machine takes more than waitFor's own second for the first load.
  await vi.waitFor(() => expect(LineActsPart.status()).toBe('ready'), {
    timeout: 8_000,
  })
}

/** Stubs Keep's mutations and loads the part once, before the file's tests
 * draw a line. The part's file is imported only by the load, so the stub
 * is in place before anything reads it. A file that reads its modules anew
 * for a case (`vi.resetModules`) has a new part each time, and waits for
 * that one with `lineActsLoaded`. */
export function lineActsFirst() {
  vi.doMock('@/hooks/passages/usePassageActions', passageActionsStub)
  beforeAll(lineActsLoaded)
}
