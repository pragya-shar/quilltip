import { beforeAll, expect, vi } from 'vitest'

/**
 * For a test that draws the tip bar with a chosen line: Keep and Share load
 * after the page (components/read/lineActsPart.ts), so a test that looks
 * for them loads the part first.
 *
 *   vi.mock('@/hooks/passages/usePassageActions', async () =>
 *     (await import('./lineActsFirst')).passageActionsStub()
 *   )
 *   lineActsFirst()
 */

/** Keep's mutations, for a test with no Convex client: nothing is saved. */
export const passageActionsStub = () => ({
  usePassageActions: () => ({
    keep: async () => null,
    remove: async () => false,
  }),
})

/** Loads the part once, before the file's tests draw a line. */
export function lineActsFirst() {
  beforeAll(async () => {
    const { LineActsPart } = await import('@/components/read/lineActsPart')
    LineActsPart.preload()
    await vi.waitFor(() => expect(LineActsPart.status()).toBe('ready'))
  })
}
