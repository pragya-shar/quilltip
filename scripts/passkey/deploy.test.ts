/**
 * Bringing a passkey's account into existence (convex/lib/passkey/deploy.ts):
 * an account counts only when its creation installed exactly this passkey.
 */
import { describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import { Address, xdr } from '@stellar/stellar-sdk'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import fixture from '../chain/fixtures/sponsor-deploy.json'
import type { AccountCode } from '../../convex/lib/passkey/account'
import {
  runAccountDeploy,
  type DeployChain,
} from '../../convex/lib/passkey/deploy'

const PASSPHRASE = 'Test SDF Network ; September 2015'
type U<T> = { type: string; value: T }
const func = xdr.HostFunction.fromXDR(fixture.func, 'base64')
const create = (func as unknown as U<xdr.CreateContractArgsV2>).value
const signer = (create.constructorArgs[0]!.value as unknown as xdr.ScVal[])[0]!
  .value as unknown as xdr.ScVal[]
const keyData = Buffer.from(
  (signer[2]!.value as unknown as { value: Uint8Array }).value
)
// The kit payload's salt is the kit default, sha256 of the credential id;
// the account code takes any stored salt, so the fixture still fits.
const kitSalt = Buffer.from(
  (
    create.contractIdPreimage as unknown as U<{
      salt: { toXDR(): Uint8Array }
    }>
  ).value.salt.toXDR()
).toString('hex')
const target = {
  credentialId: isoBase64URL.fromBuffer(keyData.subarray(65)),
  publicKeyRaw: keyData.subarray(0, 65).toString('hex'),
  salt: kitSalt,
  contractId: fixture.contractId,
}
const exe = create.executable as unknown as U<{ toXDR(): Uint8Array }>
const code: AccountCode = {
  wasmHash: Buffer.from(exe.value.toXDR()).toString('hex'),
  verifier: Address.fromScVal(signer[1]!).toString(),
  passphrase: PASSPHRASE,
}

function chain(over: Partial<DeployChain> = {}): DeployChain {
  return {
    latestLedger: async () => 1000,
    instanceLedger: async () => null,
    creationsOf: async () => [],
    sponsorDeploy: vi.fn(async () => ({
      txHash: 'aa'.repeat(32),
      ledger: 1001,
    })),
    ...over,
  }
}

describe('runAccountDeploy', () => {
  it('deploys the payload built from the verified key when nothing is there', async () => {
    const c = chain()
    const out = await runAccountDeploy(c, target, code)
    expect(out).toEqual({
      kind: 'deployed',
      txHash: 'aa'.repeat(32),
      ledger: 1001,
    })
    const sent = vi.mocked(c.sponsorDeploy).mock.calls[0]![0]
    expect(sent.func).toBe(fixture.func)
    expect(sent.contractId).toBe(fixture.contractId)
    expect(sent.signerKey).toBe(fixture.signerKey)
  })

  it('reports a conflict for an account at the address with another salt', async () => {
    const c = chain({
      instanceLedger: async () => 900,
      creationsOf: async () => [{ hash: 'ee'.repeat(32), ledger: 900, func }],
    })
    expect(
      await runAccountDeploy(c, { ...target, salt: 'ab'.repeat(32) }, code)
    ).toEqual({ kind: 'conflict', reason: 'other_address' })
  })

  it('accepts an account already created with exactly this passkey', async () => {
    const c = chain({
      instanceLedger: async () => 900,
      creationsOf: async () => [{ hash: 'bb'.repeat(32), ledger: 900, func }],
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'deployed',
      txHash: 'bb'.repeat(32),
      ledger: 900,
    })
    expect(c.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('reports a conflict for an account created with another signer', async () => {
    const c = chain({
      instanceLedger: async () => 900,
      creationsOf: async () => [{ hash: 'cc'.repeat(32), ledger: 900, func }],
    })
    const other = { ...target, publicKeyRaw: '04' + 'ab'.repeat(64) }
    expect(await runAccountDeploy(c, other, code)).toEqual({
      kind: 'conflict',
      reason: 'other_signer',
    })
  })

  it('looks again later when something is there but its creation is not found', async () => {
    const c = chain({ instanceLedger: async () => 900 })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'failed',
      error: 'BIRTH_NOT_FOUND',
      retry: true,
    })
    expect(c.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('finds its own account after a send whose answer was lost', async () => {
    let deployed = false
    const c = chain({
      instanceLedger: async () => (deployed ? 1001 : null),
      creationsOf: async () => [{ hash: 'dd'.repeat(32), ledger: 1001, func }],
      sponsorDeploy: vi.fn(async () => {
        deployed = true
        throw new Error('timeout')
      }),
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'deployed',
      txHash: 'dd'.repeat(32),
      ledger: 1001,
    })
  })

  it('looks again later when the send is pending or the sponsor not ready', async () => {
    for (const pending of ['SPONSOR_PENDING', 'SPONSOR_NOT_READY']) {
      const c = chain({
        sponsorDeploy: vi.fn(async () => {
          throw Object.assign(new Error('x'), { data: { code: pending } })
        }),
      })
      expect(await runAccountDeploy(c, target, code)).toEqual({
        kind: 'failed',
        error: pending,
        retry: true,
      })
    }
  })

  it('retries a passing failure and not a refusal', async () => {
    const transient = chain({
      sponsorDeploy: vi.fn(async () => {
        throw Object.assign(new Error('x'), {
          data: { code: 'SPONSOR_FAILED' },
        })
      }),
    })
    expect(await runAccountDeploy(transient, target, code)).toEqual({
      kind: 'failed',
      error: 'SPONSOR_FAILED',
      retry: true,
    })
    const off = chain({
      sponsorDeploy: vi.fn(async () => {
        throw Object.assign(new Error('x'), {
          data: { code: 'SPONSOR_DISABLED' },
        })
      }),
    })
    expect(await runAccountDeploy(off, target, code)).toMatchObject({
      kind: 'failed',
      retry: false,
    })
  })
})
