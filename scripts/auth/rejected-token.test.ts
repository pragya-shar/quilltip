/**
 * A session token stored with no refresh token, on a page that reads
 * signed out, is one the server rejected (lib/auth/rejectedToken.ts): it
 * goes, if it is still the same token, alone. A session with its refresh
 * token stays, and so does one another tab is storing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dropRejectedToken,
  refreshKey,
  refreshStored,
  tokenAlone,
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

describe('tokenAlone, then dropRejectedToken', () => {
  it('removes a session token stored alone, the same one read before', () => {
    const s = memory()
    s.setItem(tokenKey()!, 'rejected')
    expect(refreshStored(s)).toBe(false)
    const seen = tokenAlone(s)
    expect(seen).toBe('rejected')
    expect(dropRejectedToken(seen!, s)).toBe(true)
    expect(s.map.size).toBe(0)
  })

  it('keeps a session with its refresh token, and every other key', () => {
    const s = memory()
    s.setItem(tokenKey()!, 'live')
    s.setItem(refreshKey()!, 'refresh|session')
    s.setItem('__convexAuthJWT_another', 'other deployment')
    expect(tokenAlone(s)).toBeNull()
    expect(dropRejectedToken('live', s)).toBe(false)
    expect(s.map.size).toBe(3)
  })

  it('keeps a session another tab is storing, between its two writes', () => {
    const s = memory()
    // The page reads signed out with nothing stored: nothing to remove.
    expect(tokenAlone(s)).toBeNull()
    // The page reads signed out with a rejected token; another tab then
    // stores its session token, and the removal comes before its refresh
    // token.
    s.setItem(tokenKey()!, 'rejected')
    const seen = tokenAlone(s)!
    s.setItem(tokenKey()!, 'live')
    expect(dropRejectedToken(seen, s)).toBe(false)
    s.setItem(refreshKey()!, 'refresh|session')
    expect(s.getItem(tokenKey()!)).toBe('live')
    expect(s.getItem(refreshKey()!)).toBe('refresh|session')
  })

  it('does nothing with no token, no deployment, or no storage', () => {
    expect(tokenAlone(memory())).toBeNull()
    expect(dropRejectedToken('x', memory())).toBe(false)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', '')
    const s = memory()
    s.setItem('__convexAuthJWT_', 'x')
    expect(tokenAlone(s)).toBeNull()
    expect(dropRejectedToken('x', s)).toBe(false)
    expect(s.map.size).toBe(1)
    vi.stubEnv('NEXT_PUBLIC_CONVEX_URL', URL)
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
    } as unknown as Storage
    expect(tokenAlone(broken)).toBeNull()
    expect(dropRejectedToken('x', broken)).toBe(false)
  })
})
