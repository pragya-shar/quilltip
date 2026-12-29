import { describe, expect, it } from 'vitest'
import { ConvexError } from 'convex/values'
import type { Id } from '@/convex/_generated/dataModel'
import {
  WRONG_ACCOUNT_CODE,
  assertForAccount,
  forAccountArg,
} from '@/convex/lib/forAccount'

const USER_A = 'users_a' as Id<'users'>
const USER_B = 'users_b' as Id<'users'>

describe('assertForAccount', () => {
  it('allows omitted forAccount (deliberate press or older client)', () => {
    expect(() => assertForAccount(USER_A, undefined)).not.toThrow()
  })

  it('allows matching forAccount', () => {
    expect(() => assertForAccount(USER_A, USER_A)).not.toThrow()
  })

  it('refuses mismatched, empty, or malformed forAccount with WRONG_ACCOUNT', () => {
    for (const candidate of [USER_B, '', 'user-a|session-1', 'other']) {
      let caught: unknown
      try {
        assertForAccount(USER_A, candidate)
      } catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(ConvexError)
      expect((caught as ConvexError<{ code: string }>).data).toEqual({
        code: WRONG_ACCOUNT_CODE,
      })
    }
  })

  it('exports an optional string validator for backend rollout compatibility', () => {
    expect(forAccountArg.isOptional).toBe('optional')
    expect(forAccountArg.kind).toBe('string')
  })
})
