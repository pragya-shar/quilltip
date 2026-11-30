// The /signin page's server read of the passkey switch
// (lib/auth/passkeyRegistrationRead.ts): only a `true` answer in time
// counts as open; a timeout, a failure or any other answer counts as closed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getFunctionName } from 'convex/server'

const read = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('@/lib/seo/publicQuery', async (original) => ({
  ...(await original<typeof import('@/lib/seo/publicQuery')>()),
  publicQuery: read.query,
}))

import {
  REGISTRATION_READ_MS,
  readPasskeyRegistration,
} from '@/lib/auth/passkeyRegistrationRead'
import { ReadTimeout } from '@/lib/seo/publicQuery'

beforeEach(() => {
  read.query.mockReset()
})

describe('readPasskeyRegistration', () => {
  it('asks passkeys.registrationIsOpen within its limit, and true is open', async () => {
    read.query.mockResolvedValue(true)
    expect(await readPasskeyRegistration()).toBe(true)
    const [limit, query, args] = read.query.mock.calls[0]!
    expect(limit).toBe(REGISTRATION_READ_MS)
    expect(getFunctionName(query)).toBe('passkeys:registrationIsOpen')
    expect(args).toEqual({})
  })
  it('false, or any other answer, is closed', async () => {
    for (const value of [false, 'true', 1, null, undefined, {}]) {
      read.query.mockResolvedValue(value)
      expect(await readPasskeyRegistration()).toBe(false)
    }
  })
  it('a timeout is closed', async () => {
    read.query.mockImplementation(async () => {
      throw new ReadTimeout(REGISTRATION_READ_MS)
    })
    expect(await readPasskeyRegistration()).toBe(false)
  })
  it('a failure (no function, unreachable, no URL) is closed', async () => {
    for (const error of [
      new Error('Could not find public function'),
      new TypeError('fetch failed'),
      new Error('NEXT_PUBLIC_CONVEX_URL is not set'),
    ]) {
      read.query.mockImplementation(async () => {
        throw error
      })
      expect(await readPasskeyRegistration()).toBe(false)
    }
  })
})
