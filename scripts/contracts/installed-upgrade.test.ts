/** All RPC calls, including sends, terminate in FakeLedger. */
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { xdr } from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

import { LOCAL_PASSPHRASE } from './deploy-v2/network'
import {
  args,
  codeKey,
  digest,
  roleKeys,
  sha256,
  storedKey,
  Chain,
} from './upgrade-v2/chain'
import {
  INSTALLED_ROLES,
  INSTALLED_STEPS,
  parseExpectation,
  type InstalledExpectation,
  type InstalledStep,
  type ResumeReview,
} from './upgrade-v2/expect'
import {
  EXPECT,
  FakeLedger,
  KEYS,
  NFT,
  NEW_WASM,
  signerFor,
  quietAt,
} from './upgrade-v2/fake-ledger'
import { storageDigest } from './upgrade-v2/installed'
import { INSTALLED_NFT } from './upgrade-v2/installed-id'
import { StepLog } from './upgrade-v2/log'
import { report } from './upgrade-v2/report'
import { open, runStep, type RunOptions } from './upgrade-v2/run'

const env = {
  QUILLTIP_NETWORK_GUARD_OPT_IN: 'local',
  NEXT_PUBLIC_STELLAR_NETWORK: 'LOCAL',
  NEXT_PUBLIC_SOROBAN_RPC_URL: 'http://localhost:8000/rpc',
  NEXT_PUBLIC_HORIZON_URL: 'http://localhost:8000',
  NEXT_PUBLIC_NETWORK_PASSPHRASE: LOCAL_PASSPHRASE,
}
const pauser = KEYS.pauser.publicKey()
const author = KEYS.minter.publicKey()
const owner = KEYS.other.publicKey()
const policy = {
  masterWeight: 1,
  low: 0,
  medium: 0,
  high: 0,
  otherSigners: 0,
} as const
const setRoyalty = (bps: number) =>
  ledger.set(
    storedKey(NFT, 'TokenRoyalty', args.u32(0)),
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: args.symbol('basis_points'),
        val: args.u32(bps),
      }),
      new xdr.ScMapEntry({
        key: args.symbol('receiver'),
        val: args.address(author),
      }),
    ]),
    100_000
  )
let dir: string, ledger: FakeLedger, e: InstalledExpectation
const journal = () => readFileSync(e.stepLog)
const common = () => ({ env, expect: e, deps: ledger.deps })
function review(): ResumeReview {
  return {
    version: 1,
    runId: e.runId,
    expectation: digest(e),
    journalSha256: sha256(journal()),
    ledger: ledger.sequence,
    runningHash: ledger.wasmHash,
    readAt: new Date(ledger.now).toISOString(),
    accountsReconciled: true,
    rolesClean: true,
    approvalsClear: true,
  }
}
const options = (
  step: InstalledStep,
  extra: Partial<RunOptions> = {}
): RunOptions => ({
  ...common(),
  step,
  quiet: () => quietAt(ledger.now),
  review,
  ...extra,
})
const dry = (step: InstalledStep, extra?: Partial<RunOptions>) =>
  runStep(options(step, extra))
async function send(step: InstalledStep, extra: Partial<RunOptions> = {}) {
  const confirm = (await dry(step)).plan?.confirm
  return runStep(
    options(step, {
      submit: true,
      confirm,
      signers: async (role) => signerFor(KEYS[role]),
      ...extra,
    })
  )
}
const log = () => new StepLog(e, ledger.deps.now)
const fail = (code: string) => expect.objectContaining({ code })
const beforeUpgrade = async () => {
  await send('restore-roles')
  await send('pause')
}
const activate = async () => {
  await beforeUpgrade()
  await send('upgrade')
}
beforeEach(async () => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), 'installed-'))
  ledger = new FakeLedger()
  ledger.passphrase = LOCAL_PASSPHRASE
  ledger.setAccount(pauser, BigInt(70_000_000_000))
  ledger.entries.delete(roleKeys.has(NFT, owner, 'pauser'))
  ledger.setRole('pauser', pauser, -1)
  ledger.set(
    roleKeys.existing(NFT),
    xdr.ScVal.scvVec([args.symbol('pauser'), args.symbol('upgrader')]),
    100_000
  )
  ledger.setCode(NEW_WASM, 2_050_000)
  ledger.set(
    storedKey(NFT, 'Balance', args.address(author)),
    args.u32(0),
    100_000
  )
  ledger.set(
    storedKey(NFT, 'Balance', args.address(owner)),
    args.u32(1),
    100_000
  )
  setRoyalty(1000)
  const { net } = open({
    env,
    expect: { ...EXPECT, network: 'LOCAL' },
    deps: ledger.deps,
  })
  const chain = new Chain(net, ledger.deps.fetcher, ledger.deps.sleep)
  const { minter: _m, minterFunding: _f, otherKeys: _k, ...base } = EXPECT
  e = {
    ...base,
    network: 'LOCAL',
    version: 3,
    mode: 'installed',
    runId: 'a'.repeat(64),
    previous: null,
    pauser,
    signerPolicy: policy,
    startSequences: { ...EXPECT.startSequences, pauser: '7' },
    state: { ...EXPECT.state, paused: true },
    tokens: [{ author, owner, article: ledger.token.article }],
    storageSha256: storageDigest((await chain.instance(NFT))!),
    stepLog: join(dir, 'window.jsonl'),
    fees: {
      ...EXPECT.fees,
      steps: Object.fromEntries(
        INSTALLED_STEPS.map((step) => [step, '5000000'])
      ) as Record<InstalledStep, string>,
    },
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('installed window', () => {
  it('admits only a complete four-account file and the installed address on testnet', () => {
    expect(parseExpectation(e)).toEqual(e)
    for (const change of [
      { network: 'TESTNET' },
      { pauser: e.admin },
      { startSequences: EXPECT.startSequences },
      { runId: 'x' },
      { minter: author },
      { tokens: [] },
      { signerPolicy: { ...policy, high: 1 } },
    ])
      expect(() => parseExpectation({ ...e, ...change })).toThrow('BAD_FILE')
    expect(
      parseExpectation({
        ...e,
        network: 'TESTNET',
        nftContractId: INSTALLED_NFT,
      })
    ).toHaveProperty('version', 3)
  })
  it('restores exactly six, pauses by the pauser, reuses the target and resumes by the admin', async () => {
    const first = await report(common())
    expect(first.blockers).toEqual([])
    expect(first.next).toBe('restore-roles')
    expect(first.sequences.map((row) => row.role)).toEqual(INSTALLED_ROLES)
    expect((await send('restore-roles')).plan?.restores).toHaveLength(6)
    expect((await send('pause')).plan?.signer).toBe(pauser)
    expect((await dry('upload')).status).toBe('done')
    expect((await dry('extend')).status).toBe('done')
    await send('upgrade')
    expect((await report(common())).next).toBe('resume')
    expect((await send('resume')).plan?.signer).toBe(e.admin)
    expect(ledger.sent.map((tx) => tx.source)).toEqual([
      e.deployer,
      pauser,
      e.upgrader,
      e.admin,
    ])
    expect((await dry('resume')).status).toBe('done')
    expect(log().charged('back')).toBe(BigInt(0))
    expect(log().unproven()).toEqual([])
  })
  it('records a separate extension only when due and budgets recovery separately', async () => {
    await beforeUpgrade()
    ledger.setRemaining(codeKey(e.newWasmSha256), 2_000_000)
    await expect(dry('upgrade')).rejects.toEqual(fail('CODE_SHORT'))
    expect((await send('extend')).plan?.signer).toBe(e.deployer)
    await send('upgrade')
    await send('rollback-code')
    await expect(dry('resume')).rejects.toEqual(fail('LOG_ANCHOR'))
    const fees = log().charged('forward')
    const resumed = await send('resume-rollback')
    expect(ledger.wasmHash).toBe(e.oldWasmSha256)
    expect(log().charged('forward')).toBe(fees)
    expect(log().charged('back')).toBe(BigInt(resumed.feeCharged!) * BigInt(2))
    expect((await report(common())).next).toBeNull()
  })
})

describe('resume clearance', () => {
  it('refuses absent, header-only, foreign and replaced journals, even with the same path and live code', async () => {
    await activate()
    const reviewed = review()
    const raw = journal()
    rmSync(e.stepLog)
    await expect(dry('resume', { review: () => reviewed })).rejects.toEqual(
      fail('LOG_ANCHOR')
    )
    expect(() => journal()).toThrow()
    for (const value of [
      '',
      raw.toString().split('\n')[0] + '\n',
      raw.toString().replace(e.runId, 'b'.repeat(64)),
    ]) {
      writeFileSync(e.stepLog, value)
      await expect(dry('resume', { review: () => reviewed })).rejects.toThrow(
        /LOG/
      )
    }
    writeFileSync(e.stepLog, raw)
    await expect(
      dry('resume', { expect: { ...e, runId: 'f'.repeat(64) } })
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    await expect(
      send('resume', {
        signers: async () => {
          rmSync(e.stepLog)
          return signerFor(KEYS.admin)
        },
      })
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(() => journal()).toThrow()
    expect(ledger.sent).toHaveLength(3)
  })
  it('requires independent current evidence and a quiet worker before asking and after approval', async () => {
    await activate()
    const good = review()
    const wrong = '0'.repeat(64)
    for (const change of [
      { ledger: good.ledger - 1 },
      { runId: wrong },
      { runningHash: wrong },
      { journalSha256: wrong },
      { expectation: wrong },
      { approvalsClear: false },
      { rolesClean: false },
      { accountsReconciled: false },
      { readAt: new Date(ledger.now - 601000).toISOString() },
    ]) {
      await expect(
        dry('resume', { review: () => ({ ...good, ...change }) })
      ).rejects.toThrow()
    }
    await expect(dry('resume', { review: undefined })).rejects.toEqual(
      fail('LOG_ANCHOR')
    )
    await expect(dry('resume', { quiet: undefined })).rejects.toEqual(
      fail('QUIET')
    )
    const denied = vi.fn()
    await expect(
      send('resume', {
        signers: denied,
        review: () => ({ ...good, runId: wrong }),
      })
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(denied).not.toHaveBeenCalled()
    let approved = false
    await expect(
      send('resume', {
        review: () => ({ ...good, rolesClean: !approved }),
        signers: async () => ({
          address: e.admin,
          sign: async (hash) => {
            approved = true
            return KEYS.admin.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(fail('BAD_FILE'))
    expect(log().lines.at(-1)?.event).toBe('unsent')
    await expect(dry('resume', { review: () => good })).rejects.toEqual(
      fail('LOG_ANCHOR')
    )
    expect(ledger.sent).toHaveLength(3)
  })
  it('refuses unproven landings even if a direct unpause simulation would pass', async () => {
    await activate()
    const records = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, records.slice(0, -1).join('\n') + '\n')
    await expect(dry('resume')).rejects.toEqual(fail('LOG_ANCHOR'))
    const confirmed = await send('upgrade')
    expect(confirmed.status).toBe('done')
    expect(ledger.sent).toHaveLength(3)
    expect((await dry('resume')).status).toBe('planned')
  })
  it('will not resume with an unresolved send, even on another process', async () => {
    await activate()
    const records = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, records.slice(0, -2).join('\n') + '\n')
    await expect(dry('resume')).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(log().open()?.step).toBe('upgrade')
    expect(ledger.sent).toHaveLength(3)
  })
})
