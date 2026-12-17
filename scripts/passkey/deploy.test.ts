/**
 * Bringing a passkey's account into existence (convex/lib/passkey/deploy.ts):
 * the sponsor creates it, and an account counts only when the sponsor's own
 * stored creation installed exactly this passkey.
 */
import { describe, expect, it, vi } from 'vitest'
import { Buffer } from 'buffer'
import { Address, Keypair, xdr } from '@stellar/stellar-sdk'
import { isoBase64URL } from '@simplewebauthn/server/helpers'
import fixture from '../chain/fixtures/sponsor-deploy.json'
import {
  accountAddress,
  deployPayload,
  newAccountSalt,
  type AccountCode,
} from '../../convex/lib/passkey/account'
import {
  DEPLOY_TX_FAILED,
  NOT_OUR_CREATION,
  NOT_LANDED,
  OUR_CREATION_DIFFERS,
  lookAtDeploy,
  runAccountDeploy,
  type DeployChain,
} from '../../convex/lib/passkey/deploy'

const PASSPHRASE = 'Test SDF Network ; September 2015'
type U<T> = { type: string; value: T }
const kit = (
  xdr.HostFunction.fromXDR(
    fixture.func,
    'base64'
  ) as unknown as U<xdr.CreateContractArgsV2>
).value
const signer = (kit.constructorArgs[0]!.value as unknown as xdr.ScVal[])[0]!
  .value as unknown as xdr.ScVal[]
const keyData = Buffer.from(
  (signer[2]!.value as unknown as { value: Uint8Array }).value
)
const SPONSOR = Keypair.random().publicKey()
const exe = kit.executable as unknown as U<{ toXDR(): Uint8Array }>
const code: AccountCode = {
  wasmHash: Buffer.from(exe.value.toXDR()).toString('hex'),
  verifier: Address.fromScVal(signer[1]!).toString(),
  passphrase: PASSPHRASE,
  deployer: SPONSOR,
}
const salt = newAccountSalt()
const target = {
  credentialId: isoBase64URL.fromBuffer(keyData.subarray(65)),
  publicKeyRaw: keyData.subarray(0, 65).toString('hex'),
  salt,
  deployer: SPONSOR,
  contractId: accountAddress(salt, PASSPHRASE, SPONSOR),
}
const ours = xdr.HostFunction.fromXDR(
  deployPayload(target, code).func,
  'base64'
)

function chain(over: Partial<DeployChain> = {}): DeployChain {
  return {
    instanceLedger: async () => null,
    ourCreation: async () => null,
    creationsOf: async () => [],
    sponsorDeploy: vi.fn(async () => ({
      txHash: 'aa'.repeat(32),
      ledger: 1001,
    })),
    ...over,
  }
}

describe('runAccountDeploy', () => {
  it("sends the sponsor's own creation, built from the verified key, when nothing is there", async () => {
    const c = chain()
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'deployed',
      txHash: 'aa'.repeat(32),
      ledger: 1001,
    })
    const sent = vi.mocked(c.sponsorDeploy).mock.calls[0]![0]
    expect(sent.contractId).toBe(target.contractId)
    expect(sent.signerKey).toBe(fixture.signerKey)
    expect(sent.func).toBe(deployPayload(target, code).func)
  })

  it('accepts an account the sponsor stored the creation of, with exactly this passkey', async () => {
    const c = chain({
      instanceLedger: async () => 900,
      ourCreation: async () => ({
        hash: 'bb'.repeat(32),
        ledger: 900,
        func: ours,
      }),
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'deployed',
      txHash: 'bb'.repeat(32),
      ledger: 900,
    })
    expect(c.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('never adopts a contract at our address without our stored creation: a fault that stops', async () => {
    // A creation with exactly our birth sits in the ledger, but the sponsor
    // stored none: not adopted, not replaced, no retry.
    const c = chain({
      instanceLedger: async () => 900,
      ourCreation: async () => null,
      creationsOf: async () => [
        { hash: 'cc'.repeat(32), ledger: 900, func: ours },
      ],
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'failed',
      error: NOT_OUR_CREATION,
      retry: false,
    })
    expect(c.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('stops as a fault when our own stored creation does not match: never replaced', async () => {
    const c = chain({
      instanceLedger: async () => 900,
      ourCreation: async () => ({
        hash: 'cc'.repeat(32),
        ledger: 900,
        func: ours,
      }),
    })
    const other = { ...target, publicKeyRaw: '04' + 'ab'.repeat(64) }
    expect(await runAccountDeploy(c, other, code)).toEqual({
      kind: 'failed',
      error: OUR_CREATION_DIFFERS,
      retry: false,
    })
    // The settings changed after our send (another account code): the same.
    expect(
      await runAccountDeploy(c, target, { ...code, wasmHash: 'cd'.repeat(32) })
    ).toEqual({ kind: 'failed', error: OUR_CREATION_DIFFERS, retry: false })
  })

  it('falls back to the ledger, every page, when our transaction is past the history', async () => {
    const creationsOf = vi.fn(async () => [
      { hash: 'dd'.repeat(32), ledger: 900, func: ours },
    ])
    const c = chain({
      instanceLedger: async () => 900,
      ourCreation: async () => 'unavailable',
      creationsOf,
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'deployed',
      txHash: 'dd'.repeat(32),
      ledger: 900,
    })
    expect(creationsOf).toHaveBeenCalledWith(target.contractId, 900)
    const none = chain({
      instanceLedger: async () => 900,
      ourCreation: async () => 'unavailable',
    })
    expect(await runAccountDeploy(none, target, code)).toEqual({
      kind: 'failed',
      error: NOT_OUR_CREATION,
      retry: false,
    })
  })

  it("replaces an address the sponsor's current key can no longer create", async () => {
    const c = chain()
    const rotated = { ...code, deployer: Keypair.random().publicKey() }
    expect(await runAccountDeploy(c, target, rotated)).toEqual({
      kind: 'conflict',
      reason: 'deployer_changed',
    })
    expect(c.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('finds its own account after a send whose answer was lost', async () => {
    let deployed = false
    const c = chain({
      instanceLedger: async () => (deployed ? 1001 : null),
      ourCreation: async () => ({
        hash: 'ee'.repeat(32),
        ledger: 1001,
        func: ours,
      }),
      sponsorDeploy: vi.fn(async () => {
        deployed = true
        throw new Error('timeout')
      }),
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'deployed',
      txHash: 'ee'.repeat(32),
      ledger: 1001,
    })
  })

  it('sends nothing while an earlier deploy of ours can still land, and waits for it until its bound', async () => {
    const until = Date.now() + 60_000
    const c = chain({ landingUntil: async () => until })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'waiting',
      until,
    })
    expect(c.sponsorDeploy).not.toHaveBeenCalled()
    // Landed meanwhile: found and checked, as always.
    const landed = chain({
      landingUntil: async () => until,
      instanceLedger: async () => 1001,
      ourCreation: async () => ({
        hash: 'bb'.repeat(32),
        ledger: 1001,
        func: ours,
      }),
    })
    expect(await runAccountDeploy(landed, target, code)).toMatchObject({
      kind: 'deployed',
    })
    expect(landed.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('an earlier deploy of ours that landed FAILED: no wait, this attempt sends', async () => {
    const until = Date.now() + 60_000
    const c = chain({
      landingUntil: async () => until,
      landedFailed: vi.fn(async () => true),
    })
    expect(await runAccountDeploy(c, target, code)).toMatchObject({
      kind: 'deployed',
    })
    expect(c.sponsorDeploy).toHaveBeenCalledTimes(1)
    // No result yet, or none readable: it can still land, and nothing is sent.
    const open = chain({
      landingUntil: async () => until,
      landedFailed: async () => false,
    })
    expect(await runAccountDeploy(open, target, code)).toEqual({
      kind: 'waiting',
      until,
    })
    expect(open.sponsorDeploy).not.toHaveBeenCalled()
  })

  it('a send with no answer that can still land: waits for it, not a failure, with no read of its result', async () => {
    const until = Date.now() + 60_000
    let sent = false
    const landedFailed = vi.fn(async () => false)
    const c = chain({
      landingUntil: async () => (sent ? until : null),
      landedFailed,
      sponsorDeploy: vi.fn(async () => {
        sent = true
        throw Object.assign(new Error('x'), {
          data: { code: 'SPONSOR_PENDING' },
        })
      }),
    })
    expect(await runAccountDeploy(c, target, code)).toEqual({
      kind: 'waiting',
      until,
    })
    expect(c.sponsorDeploy).toHaveBeenCalledTimes(1)
    // The sponsor has just read its result: a request that stopped adds no
    // read here.
    expect(landedFailed).not.toHaveBeenCalled()
  })

  describe('a look at a deploy an attempt waits for', () => {
    const until = Date.now() + 60_000
    it('sends nothing, and waits again while it can land', async () => {
      const c = chain({ landingUntil: async () => until })
      expect(await lookAtDeploy(c, target, code)).toEqual({
        kind: 'waiting',
        until,
      })
      expect(c.sponsorDeploy).not.toHaveBeenCalled()
    })
    it('landed: checked as any creation found at the address', async () => {
      const c = chain({
        landingUntil: async () => until,
        instanceLedger: async () => 1001,
        ourCreation: async () => ({
          hash: 'bb'.repeat(32),
          ledger: 1001,
          func: ours,
        }),
      })
      expect(await lookAtDeploy(c, target, code)).toEqual({
        kind: 'deployed',
        txHash: 'bb'.repeat(32),
        ledger: 1001,
      })
      expect(c.sponsorDeploy).not.toHaveBeenCalled()
    })
    it('landed FAILED: the attempt failed, as when the sponsor sees it, and is retried as such', async () => {
      const c = chain({
        landingUntil: async () => until,
        landedFailed: async () => true,
      })
      expect(await lookAtDeploy(c, target, code)).toEqual({
        kind: 'failed',
        error: DEPLOY_TX_FAILED,
        retry: true,
      })
      expect(DEPLOY_TX_FAILED).toBe('SPONSOR_TX_FAILED')
      expect(c.sponsorDeploy).not.toHaveBeenCalled()
    })
    it('past its bound with nothing at the address: not landed, a new attempt sends', async () => {
      const c = chain({ landingUntil: async () => null })
      expect(await lookAtDeploy(c, target, code)).toEqual({
        kind: 'failed',
        error: NOT_LANDED,
        retry: true,
      })
      expect(c.sponsorDeploy).not.toHaveBeenCalled()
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
