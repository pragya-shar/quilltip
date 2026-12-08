/**
 * The page checks the build's verifier against the writer's account before
 * it signs: its own hash of the account's constructor arguments must equal
 * the deploy record's `birthConstructorArgsHash`, which the backend computes
 * with the Stellar SDK. Same inputs, same hash; another verifier, another
 * key or another passkey, another hash.
 */
import { randomBytes } from 'node:crypto'
import { StrKey } from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'
import { constructorArgsHash } from '../../convex/lib/passkey/account'
import { accountBirthHash } from '../../lib/passkey/approve'

const contract = () => StrKey.encodeContract(randomBytes(32))
const publicKey = () => `04${randomBytes(64).toString('hex')}`
const credentialId = (n = 16 + Math.floor(Math.random() * 48)) =>
  randomBytes(n).toString('base64url')

describe('accountBirthHash', () => {
  it('equals the backend hash for the same passkey and verifier', () => {
    for (let i = 0; i < 50; i++) {
      const id = credentialId()
      const key = publicKey()
      const verifier = contract()
      expect(accountBirthHash(id, key, verifier)).toBe(
        constructorArgsHash(id, key, verifier)
      )
    }
  })

  it('differs for another verifier, key or passkey', () => {
    const id = credentialId(32)
    const key = publicKey()
    const verifier = contract()
    const birth = constructorArgsHash(id, key, verifier)
    expect(accountBirthHash(id, key, contract())).not.toBe(birth)
    expect(accountBirthHash(id, publicKey(), verifier)).not.toBe(birth)
    expect(accountBirthHash(credentialId(32), key, verifier)).not.toBe(birth)
  })

  it('is null for a malformed key, id or verifier', () => {
    const id = credentialId(32)
    const key = publicKey()
    const verifier = contract()
    expect(accountBirthHash(id, `05${key.slice(2)}`, verifier)).toBeNull()
    expect(accountBirthHash(id, key.slice(0, 64), verifier)).toBeNull()
    expect(accountBirthHash('not base64url!', key, verifier)).toBeNull()
    expect(accountBirthHash(id, key, 'GABC')).toBeNull()
    expect(accountBirthHash(id, key, '')).toBeNull()
  })
})
