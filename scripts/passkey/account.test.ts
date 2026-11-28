/**
 * The passkey account's address and deploy payload (convex/lib/passkey/account.ts)
 * against a payload made by smart-account-kit 0.10.0 (the sponsor's fixture).
 */
import { describe, expect, it } from 'vitest'
import { Buffer } from 'buffer'
import { Address, hash, xdr } from '@stellar/stellar-sdk'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import fixture from '../chain/fixtures/sponsor-deploy.json'
import {
  accountAddress,
  checkBirth,
  constructorArgs,
  constructorArgsHash,
  deployPayload,
  kitDeployer,
  newAccountSalt,
  type AccountCode,
} from '../../convex/lib/passkey/account'
import { checkDeployPayload } from '../../convex/lib/sponsor/policy'

const PASSPHRASE = 'Test SDF Network ; September 2015'

type U<T> = { type: string; value: T }

// The kit's payload, taken apart: the signer's key data is key ‖ credential id.
const func = xdr.HostFunction.fromXDR(fixture.func, 'base64')
const create = (func as unknown as U<xdr.CreateContractArgsV2>).value
const signerVec = create.constructorArgs[0]!.value as unknown as xdr.ScVal[]
const signer = signerVec[0]!.value as unknown as xdr.ScVal[]
const verifier = Address.fromScVal(signer[1]!).toString()
const keyData = Buffer.from(
  (signer[2]!.value as unknown as { value: Uint8Array }).value
)
const publicKeyRaw = keyData.subarray(0, 65).toString('hex')
const credentialId = isoBase64URL.fromBuffer(keyData.subarray(65))
const exe = create.executable as unknown as U<{ toXDR(): Uint8Array }>
const wasmHash = Buffer.from(exe.value.toXDR()).toString('hex')
const code: AccountCode = { wasmHash, verifier, passphrase: PASSPHRASE }
// The kit's default salt (sha256 of the credential id) is the fixture's; a
// new account gets a random one.
const kitSalt = Buffer.from(hash(keyData.subarray(65))).toString('hex')
const seed = { credentialId, publicKeyRaw, salt: kitSalt }

describe('passkey account', () => {
  it('uses the kit deployer', () => {
    expect(kitDeployer().publicKey()).toBe(fixture.deployer)
  })

  it('derives the address from the salt as the kit does', () => {
    expect(accountAddress(kitSalt, PASSPHRASE)).toBe(fixture.contractId)
  })

  it('gives each new account a random 32-byte salt', () => {
    const salts = new Set(Array.from({ length: 50 }, () => newAccountSalt()))
    expect(salts.size).toBe(50)
    for (const s of salts) expect(s).toMatch(/^[0-9a-f]{64}$/)
    expect(salts.has(kitSalt)).toBe(false)
    expect(() => accountAddress('ab', PASSPHRASE)).toThrow()
  })

  it('builds the same constructor arguments as the kit', () => {
    const mine = xdr.ScVal.scvVec(
      constructorArgs(credentialId, publicKeyRaw, verifier)
    ).toXDR('base64')
    const kit = xdr.ScVal.scvVec([...create.constructorArgs]).toXDR('base64')
    expect(mine).toBe(kit)
  })

  it('hashes the constructor as the kit does when it records a birth', () => {
    const kit = Buffer.from(
      hash(Buffer.from(xdr.ScVal.scvVec([...create.constructorArgs]).toXDR()))
    ).toString('hex')
    expect(constructorArgsHash(credentialId, publicKeyRaw, verifier)).toBe(kit)
  })

  it('accepts the kit creation as the birth of this passkey', () => {
    expect(checkBirth(func, seed, code)).toBeNull()
  })

  it('refuses a birth with another signer, code or salt', () => {
    const otherKey = '04' + 'ab'.repeat(64)
    expect(checkBirth(func, { ...seed, publicKeyRaw: otherKey }, code)).toBe(
      'other_signer'
    )
    expect(
      checkBirth(func, seed, {
        ...code,
        wasmHash: 'cd'.repeat(32),
      })
    ).toBe('other_code')
    expect(checkBirth(func, { ...seed, salt: 'ab'.repeat(32) }, code)).toBe(
      'other_address'
    )
    const otherId = isoBase64URL.fromBuffer(Buffer.alloc(16, 9))
    expect(checkBirth(func, { ...seed, credentialId: otherId }, code)).toBe(
      'other_signer'
    )
  })

  it('builds a payload the sponsor accepts for that address', async () => {
    const p = await deployPayload(seed, code, 1_000_000)
    expect(p.func).toBe(fixture.func)
    expect(p.contractId).toBe(fixture.contractId)
    expect(p.signerKey).toBe(fixture.signerKey)
    expect(() =>
      checkDeployPayload({
        func: p.func,
        auth: p.auth,
        wasmHash,
        deployer: fixture.deployer,
        verifier,
        signerKey: p.signerKey,
        expectedContractId: p.contractId,
        passphrase: PASSPHRASE,
      })
    ).not.toThrow()
  })
})
