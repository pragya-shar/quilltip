import { describe, expect, it } from 'vitest'
import { ConvexError } from 'convex/values'
import type { Id } from '@/convex/_generated/dataModel'
import {
  WRONG_ACCOUNT_CODE,
  assertForAccount,
  forAccountArg,
  requireForAccount,
} from '@/convex/lib/forAccount'

const USER_A = 'users_a' as Id<'users'>
const USER_B = 'users_b' as Id<'users'>

function catchCode(run: () => void): string | null {
  try {
    run()
    return null
  } catch (error) {
    expect(error).toBeInstanceOf(ConvexError)
    return (error as ConvexError<{ code: string }>).data.code
  }
}

describe('assertForAccount', () => {
  it('allows omitted forAccount (updates to an owned row)', () => {
    expect(() => assertForAccount(USER_A, undefined)).not.toThrow()
  })

  it('allows matching forAccount', () => {
    expect(() => assertForAccount(USER_A, USER_A)).not.toThrow()
  })

  it('refuses mismatched, empty, or malformed forAccount with WRONG_ACCOUNT', () => {
    for (const candidate of [USER_B, '', 'user-a|session-1', 'other']) {
      expect(catchCode(() => assertForAccount(USER_A, candidate))).toBe(
        WRONG_ACCOUNT_CODE
      )
    }
  })

  it('exports an optional string validator so older pages reach the handler', () => {
    expect(forAccountArg.isOptional).toBe('optional')
    expect(forAccountArg.kind).toBe('string')
  })
})

describe('requireForAccount', () => {
  it('allows matching forAccount', () => {
    expect(() => requireForAccount(USER_A, USER_A)).not.toThrow()
  })

  it('refuses missing, empty, mismatched, or malformed forAccount with WRONG_ACCOUNT by default', () => {
    for (const candidate of [
      undefined,
      USER_B,
      '',
      'user-a|session-1',
      'other',
    ]) {
      expect(catchCode(() => requireForAccount(USER_A, candidate))).toBe(
        WRONG_ACCOUNT_CODE
      )
    }
  })

  it('uses an explicit missingCode only when forAccount is undefined, keeping WRONG_ACCOUNT for mismatches', () => {
    expect(
      catchCode(() => requireForAccount(USER_A, undefined, 'base-required'))
    ).toBe('base-required')
    expect(
      catchCode(() => requireForAccount(USER_A, USER_B, 'base-required'))
    ).toBe(WRONG_ACCOUNT_CODE)
    expect(
      catchCode(() => requireForAccount(USER_A, '', 'base-required'))
    ).toBe(WRONG_ACCOUNT_CODE)
  })
})
