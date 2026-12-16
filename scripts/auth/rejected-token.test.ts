/**
 * A session token stored with no refresh token, on a page that reads
 * signed out, is one the server rejected (lib/auth/rejectedToken.ts): it
 * goes. A session with its refresh token stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dropRejectedToken,
  refreshKey,
  refreshStored,
} from '../../lib/auth/rejectedToken'
import { tokenKey } from '../../lib/payments/store'

const URL = 'https://backend.example.test'
const memory = () => {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  } as unknown as Storage & { map: Map<string, string> }
}

beforeEach(() => vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', URL))
afterEach(() => vi.unstubAllEnvs())

describe('the refresh token key', () => {
  it('is the auth library key for this deployment', () => {
    expect(refreshKey()).toBe(
      '__convexAuthRefreshToken_httpsbackendexampletest'
    )
    expect(refreshKey('')).toBeNull()
  })
})

describe('dropRejectedToken', () => {
  it('removes a session token stored alone', () => {
    const s = memory()
    s.setItem(tokenKey()!, 'rejected')
    expect(refreshStored(s)).toBe(false)
    expect(dropRejectedToken(s)).toBe(true)
    expect(s.map.size).toBe(0)
  })

  it('keeps a session with its refresh token, and every other key', () => {
    const s = memory()
    s.setItem(tokenKey()!, 'live')
    s.setItem(refreshKey()!, 'refresh|session')
    s.setItem('__convexAuthJWT_another', 'other deployment')
    expect(dropRejectedToken(s)).toBe(false)
    expect(s.map.size).toBe(3)
  })

  it('does nothing with no token, no deployment, or no storage', () => {
    expect(dropRejectedToken(memory())).toBe(false)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', '')
    const s = memory()
    s.setItem('__convexAuthJWT_', 'x')
    expect(dropRejectedToken(s)).toBe(false)
    expect(s.map.size).toBe(1)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', URL)
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
    } as unknown as Storage
    expect(dropRejectedToken(broken)).toBe(false)
  })
})
