import { ConvexError } from 'convex/values'
import { describe, expect, it } from 'vitest'

import { parseRegisterSignInError } from '../../lib/auth/map-register-error'

describe('sign-up error copy', () => {
  it('sends an existing email to log in or reset, on the email field', () => {
    const result = parseRegisterSignInError(new ConvexError('EMAIL_IN_USE'))
    expect(result.field).toBe('email')
    expect(result.message).toContain('log in or reset your password')
    // It never states that the account exists.
    expect(result.message).not.toMatch(/already exists|has an account/i)
  })

  it('after too many tries, still sends the person to log in or reset', () => {
    const result = parseRegisterSignInError(
      new ConvexError('SIGN_UP_RATE_LIMITED')
    )
    expect(result.field).toBe('email')
    expect(result.message).toBe(
      'Too many tries with this email. If it’s yours, log in or reset your password.'
    )
    expect(result.message).not.toMatch(/already exists|has an account/i)
  })

  it('asks to try again when the address cannot be checked, and names nothing', () => {
    const result = parseRegisterSignInError(
      new ConvexError('ACCOUNT_LOOKUP_UNAVAILABLE')
    )
    expect(result.field).toBeUndefined()
    expect(result.message).toBe(
      'We couldn’t check this email right now. Try again in a few minutes.'
    )
  })

  it('keeps the generic copy for a redacted server error', () => {
    const result = parseRegisterSignInError(
      new Error('[Request ID: 1234] Server Error')
    )
    expect(result).toEqual({
      message: 'Registration failed. Please try again.',
    })
  })
})
