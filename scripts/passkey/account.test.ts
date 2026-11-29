/**
 * The passkey account's address and deploy payload (convex/lib/passkey/account.ts):
 * the sponsor is the deployer, the constructor is the one the account kit
 * builds (checked against a payload made by smart-account-kit 0.10.0), and
 * the sponsor's own policy accepts the payload.
 */
import { describe, expect, it } from 'vitest'
import { Buffer } from 'buffer'
import { Address, Keypair, hash, xdr } from '@stellar/stellar-sdk'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import fixture from '../chain/fixtures/sponsor-deploy.json'
import {
  accountAddress,
  checkBirth,
  constructorArgs,
  constructorArgsHash,
  deployPayload,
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
const SPONSOR = Keypair.random().publicKey()
const code: AccountCode = {
  wasmHash,
  verifier,
  passphrase: PASSPHRASE,
  deployer: SPONSOR,
}
// The kit's salt (sha256 of the credential id) with the kit's deployer gives
// the fixture's address; ours uses a random salt and the sponsor.
const kitSalt = Buffer.from(hash(keyData.subarray(65))).toString('hex')
const salt = newAccountSalt()
const seed = { credentialId, publicKeyRaw, salt, deployer: SPONSOR }

describe('passkey account', () => {
  it('derives an address from the salt and the deployer, as the network does', () => {
    expect(accountAddress(kitSalt, PASSPHRASE, fixture.deployer)).toBe(
      fixture.contractId
    )
    const ours = accountAddress(salt, PASSPHRASE, SPONSOR)
    expect(ours).not.toBe(accountAddress(salt, PASSPHRASE, fixture.deployer))
    expect(() => accountAddress(salt, PASSPHRASE, 'not-a-key')).toThrow()
  })

  it('gives each new account a random 32-byte salt', () => {
    const salts = new Set(Array.from({ length: 50 }, () => newAccountSalt()))
    expect(salts.size).toBe(50)
    for (const s of salts) expect(s).toMatch(/^[0-9a-f]{64}$/)
    expect(salts.has(kitSalt)).toBe(false)
    expect(() => accountAddress('ab', PASSPHRASE, SPONSOR)).toThrow()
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

  it("builds the sponsor's own creation, which the sponsor's policy accepts", () => {
    const p = deployPayload(seed, code)
    expect(p.contractId).toBe(accountAddress(salt, PASSPHRASE, SPONSOR))
    expect(p.signerKey).toBe(fixture.signerKey)
    const entry = xdr.SorobanAuthorizationEntry.fromXDR(p.auth[0]!, 'base64')
    expect((entry.credentials as unknown as { type: string }).type).toBe(
      'sorobanCredentialsSourceAccount'
    )
    expect(() =>
      checkDeployPayload({
        func: p.func,
        auth: p.auth,
        wasmHash,
        deployer: SPONSOR,
        verifier,
        signerKey: p.signerKey,
        expectedContractId: p.contractId,
        passphrase: PASSPHRASE,
      })
    ).not.toThrow()
    // Another sponsor refuses it: only its own key may create.
    expect(() =>
      checkDeployPayload({
        func: p.func,
        auth: p.auth,
        wasmHash,
        deployer: Keypair.random().publicKey(),
        verifier,
        signerKey: p.signerKey,
        expectedContractId: p.contractId,
        passphrase: PASSPHRASE,
      })
    ).toThrow()
  })

  it('accepts its own creation as the birth of this passkey, and nothing else', () => {
    const ours = xdr.HostFunction.fromXDR(
      deployPayload(seed, code).func,
      'base64'
    )
    expect(checkBirth(ours, seed, code)).toBeNull()
    const otherKey = '04' + 'ab'.repeat(64)
    expect(checkBirth(ours, { ...seed, publicKeyRaw: otherKey }, code)).toBe(
      'other_signer'
    )
    expect(checkBirth(ours, seed, { ...code, wasmHash: 'cd'.repeat(32) })).toBe(
      'other_code'
    )
    expect(checkBirth(ours, { ...seed, salt: 'ab'.repeat(32) }, code)).toBe(
      'other_address'
    )
    expect(
      checkBirth(
        ours,
        { ...seed, deployer: Keypair.random().publicKey() },
        code
      )
    ).toBe('other_address')
    // The kit's own creation, from its public deployer, is not ours.
    expect(checkBirth(func, seed, code)).toBe('other_address')
  })
})
