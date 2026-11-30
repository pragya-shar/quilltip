/**
 * The sign-up form holds the display name to the profile's limit of 50
 * characters (#946): one limit for sign-up, the profile and the server.
 */
import { describe, expect, it } from 'vitest'

import { prototypeSignupSchema } from '../../lib/auth/prototypeSignup'
import { PROFILE_NAME_MAX_LENGTH } from '../../lib/profile/profileRules'

const form = (name: string) =>
  prototypeSignupSchema.safeParse({
    name,
    email: 'reader@example.test',
    password: 'RightPassword1',
  })

describe('the sign-up form name rule', () => {
  it('is the profile limit, 50 characters', () => {
    expect(PROFILE_NAME_MAX_LENGTH).toBe(50)
  })

  it('accepts a name of 50 characters, also with spaces around it', () => {
    expect(form('n'.repeat(50)).success).toBe(true)
    expect(form(`  ${'n'.repeat(50)}  `).success).toBe(true)
  })

  it('refuses a name of 51 characters, saying the limit', () => {
    const result = form('n'.repeat(51))
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((i) => i.message)).toContain(
      'Use at most 50 characters.'
    )
  })
})
