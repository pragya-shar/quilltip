// The sign-in plan checks its target again after resolving it: even if
// resolving gave a path that names another host, the plan goes home.
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/routing/legacyRoutes', () => ({
  resolvedPath: () => '//evil.example/x',
  servedByShellHere: () => false,
}))

const { goBackPlan } = await import('@/components/signin/goBack')

describe('the sign-in plan rechecks what resolving gives', () => {
  it('sends a resolved "//evil.example" home, in-app or not', () => {
    expect(goBackPlan('/pocket', () => false).target).toBe('/')
    expect(goBackPlan('/pocket', () => true)).toEqual({
      kind: 'in-app',
      target: '/',
    })
  })
})
