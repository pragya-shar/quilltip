/// <reference types="vite/client" />
// The user text counts stop when Convex did not read a page in full: the
// decision on a paginate result, and both actions with every page reported
// as split. In memory (convex-test); nothing reaches a deployment.
import { convexTest } from 'convex-test'
import { describe, expect, test, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import { INCOMPLETE_PAGE_ERROR } from '../../convex/lib/completePage'

// Every page the counts read is reported as split, as Convex would report
// a page that read too much data.
const split = vi.hoisted(() => ({
  status: null as 'SplitRequired' | 'SplitRecommended' | null,
}))
vi.mock('../../convex/lib/completePage', async (load) => {
  const real = await load<typeof import('../../convex/lib/completePage')>()
  return {
    ...real,
    requireCompletePage: <T extends object>(result: T) =>
      real.requireCompletePage({ ...result, pageStatus: split.status }),
  }
})

const modules = import.meta.glob('../../convex/**/*.ts')

const page = (pageStatus?: 'SplitRequired' | 'SplitRecommended' | null) => ({
  page: [{ name: 'qz7vxk9wj3' }],
  continueCursor: 'next',
  isDone: false,
  splitCursor: pageStatus ? 'half' : null,
  pageStatus,
})

// The real decision, not the stand-in the counts get below.
const { requireCompletePage } = await vi.importActual<
  typeof import('../../convex/lib/completePage')
>('../../convex/lib/completePage')

describe('a page Convex did not read in full', () => {
  test('a complete page passes as it is', () => {
    for (const status of [undefined, null]) {
      const result = page(status)
      expect(requireCompletePage(result)).toBe(result)
    }
  })

  test.each(['SplitRequired', 'SplitRecommended'] as const)(
    '%s stops the count, naming no row',
    (status) => {
      expect(() => requireCompletePage(page(status))).toThrow(
        INCOMPLETE_PAGE_ERROR
      )
      expect(INCOMPLETE_PAGE_ERROR).not.toContain('qz7v')
    }
  )
})

describe.each([
  ['the user row count', internal.userFieldLimits.countUserFieldsOverLimit],
  ['the copy count', internal.userFieldLimits.countUserCopiesOverLimit],
])('%s, when a page is split', (_, action) => {
  test.each(['SplitRequired', 'SplitRecommended'] as const)(
    '%s: the action rejects and returns no counts',
    async (status) => {
      const t = convexTest({ modules })
      await t.run((ctx) =>
        ctx.db.insert('users', {
          email: 'split@example.test',
          username: 'split_reader',
          createdAt: 1,
          updatedAt: 1,
        } as never)
      )
      split.status = status
      try {
        let result: unknown = null
        const outcome = await t.action(action, {}).then(
          (value) => {
            result = value
            return 'returned'
          },
          (error: unknown) => String(error)
        )
        expect(result).toBeNull()
        expect(outcome).toContain(INCOMPLETE_PAGE_ERROR)
      } finally {
        split.status = null
      }
    }
  )

  test('with no split, the same action returns its counts', async () => {
    const t = convexTest({ modules })
    const result = (await t.action(action, {})) as { limits: object }
    expect(result.limits).toBeDefined()
  })
})
