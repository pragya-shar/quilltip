// What a retired page refuses to store (lib/auth/retiredSessionWrites.ts),
// on a stand-in for its Storage.prototype.
import { describe, expect, it } from 'vitest'
import { refuseSessionWrites } from '@/lib/auth/retiredSessionWrites'

const JWT = '__convexAuthJWT_httplocal'
const REFRESH = '__convexAuthRefreshToken_httplocal'

/** A token whose subject is `sub` (the signature is not read here). */
const token = (sub: unknown) =>
  `h.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.s`

/** A stand-in prototype; `setItem` stores on the object it is called on. */
function page() {
  const proto = {
    setItem(this: { values: Map<string, string> }, key: string, value: string) {
      this.values.set(key, value)
    },
  }
  const storage = Object.assign(Object.create(proto) as typeof proto, {
    values: new Map<string, string>(),
  })
  return { proto, storage, values: storage.values }
}

describe('a page retired from account x, its session s1', () => {
  it('stores no session token of x, and no refresh token of a session it refused', () => {
    const { proto, storage, values } = page()
    refuseSessionWrites(proto, 'x', 's1')
    // A refresh under way answers: x's rotated session, then its refresh
    // token, as the auth library stores them.
    storage.setItem(JWT, token('x|s1'))
    storage.setItem(REFRESH, 'r2|s1')
    // A new session of x: the same.
    storage.setItem(JWT, token('x|s3'))
    storage.setItem(REFRESH, 'r1|s3')
    expect([...values]).toEqual([])
  })

  it('stores no refresh token of its own session, even with no session token first', () => {
    const { proto, storage, values } = page()
    refuseSessionWrites(proto, 'x', 's1')
    storage.setItem(REFRESH, 'r2|s1')
    expect(values.has(REFRESH)).toBe(false)
  })

  it('stores a session of another account, with its refresh token', () => {
    const { proto, storage, values } = page()
    refuseSessionWrites(proto, 'x', 's1')
    storage.setItem(JWT, token('y|s9'))
    storage.setItem(REFRESH, 'r1|s9')
    expect(values.get(JWT)).toBe(token('y|s9'))
    expect(values.get(REFRESH)).toBe('r1|s9')
  })

  it('stores no session token or refresh token that does not read', () => {
    const { proto, storage, values } = page()
    refuseSessionWrites(proto, 'x', 's1')
    for (const value of ['', 'not a token', token('y'), token('y|s9|z')])
      storage.setItem(JWT, value)
    for (const value of ['', 'r1', '|s9', 'r1|', 'r1|s9|z'])
      storage.setItem(REFRESH, value)
    expect([...values]).toEqual([])
  })

  it('stores every other key as before, a session token’s look-alike included', () => {
    const { proto, storage, values } = page()
    refuseSessionWrites(proto, 'x', 's1')
    storage.setItem('quilltip-theme', 'dark')
    storage.setItem('__convexAuthJWT', token('x|s1'))
    storage.setItem('__convexAuthOAuthVerifier_httplocal', 'v')
    expect(values.get('quilltip-theme')).toBe('dark')
    expect(values.get('__convexAuthJWT')).toBe(token('x|s1'))
    expect(values.get('__convexAuthOAuthVerifier_httplocal')).toBe('v')
  })
})

describe('a page retired holding no account', () => {
  it('stores no session at all', () => {
    const { proto, storage, values } = page()
    refuseSessionWrites(proto, undefined, undefined)
    storage.setItem(JWT, token('y|s9'))
    storage.setItem(REFRESH, 'r1|s9')
    storage.setItem('quilltip-theme', 'dark')
    expect([...values]).toEqual([['quilltip-theme', 'dark']])
  })
})
