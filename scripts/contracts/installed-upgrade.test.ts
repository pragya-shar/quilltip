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
  accountKey,
  args,
  codeKey,
  digest,
  roleKeys,
  sha256,
  storedKey,
  tokenKeys,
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
import { storageDigest, temporary } from './upgrade-v2/installed'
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
function changeSequence(role: (typeof INSTALLED_ROLES)[number]) {
  const data = ledger.entries.get(accountKey(e[role]))!.data
  if (data.type !== 'account') throw new Error()
  ledger.setAccount(
    e[role],
    data.account.balance,
    BigInt(data.account.seqNum) + BigInt(1)
  )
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

describe('drift during approval', () => {
  const dirty: [string, () => void][] = [
    [
      'admin transfer',
      () => ledger.set(temporary(NFT, 'PendingAdmin'), args.address(owner), 40),
    ],
    [
      'attester count',
      () => ledger.set(roleKeys.count(NFT, 'attester'), args.u32(1), 100),
    ],
    [
      'attester index',
      () =>
        ledger.set(roleKeys.member(NFT, 'attester'), args.address(author), 100),
    ],
    [
      'attester membership',
      () => ledger.set(roleKeys.has(NFT, owner, 'attester'), args.u32(0), 20),
    ],
    [
      'unexpected role',
      () => ledger.set(roleKeys.existing(NFT), args.symbol('other'), 300),
    ],
    [
      'pauser count',
      () => ledger.set(roleKeys.count(NFT, 'pauser'), args.u32(2), 100),
    ],
    [
      'upgrader member',
      () =>
        ledger.set(roleKeys.member(NFT, 'upgrader'), args.address(owner), 100),
    ],
    [
      'code',
      () =>
        ledger.setInstance(e.oldWasmSha256, {
          Paused: xdr.ScVal.scvBool(true),
        }),
    ],
    ['pause', () => ledger.setInstance(e.newWasmSha256)],
    [
      'storage',
      () =>
        ledger.setInstance(e.newWasmSha256, {
          Paused: xdr.ScVal.scvBool(true),
          Other: args.u32(1),
        }),
    ],
    [
      'approval',
      () =>
        ledger.set(
          temporary(NFT, 'Approval', args.u32(0)),
          args.address(owner),
          40
        ),
    ],
    [
      'operator',
      () =>
        ledger.set(
          temporary(
            NFT,
            'ApprovalForAll',
            args.address(owner),
            args.address(author)
          ),
          args.u32(1),
          40
        ),
    ],
    ['royalty', () => setRoyalty(999)],
    [
      'owner',
      () => ledger.set(tokenKeys.owner(NFT, 0), args.address(author), 40),
    ],
    [
      'balance',
      () =>
        ledger.set(
          storedKey(NFT, 'Balance', args.address(author)),
          args.u32(1),
          40
        ),
    ],
    [
      'reverse mapping',
      () =>
        ledger.set(
          tokenKeys.minted(NFT, args.bytes(ledger.token.article)),
          args.u32(1),
          40
        ),
    ],
    [
      'extra signer',
      () => ledger.setAccount(e.admin, BigInt(90000000), BigInt(7), [owner]),
    ],
    [
      'thresholds',
      () =>
        ledger.setAccount(
          e.admin,
          BigInt(90000000),
          BigInt(7),
          [],
          undefined,
          [1, 0, 0, 1]
        ),
    ],
    ...['attester', 'upgrader', 'pauser'].map(
      (role) =>
        [
          role + ' admin',
          () =>
            ledger.set(roleKeys.admin(NFT, role), args.symbol('other'), 100),
        ] as [string, () => void]
    ),
  ]
  it.each(dirty)(
    'drops the signed resume on a change to %s',
    async (_label, change) => {
      await activate()
      const evidence = review()
      const sign = vi.fn(async (hash: Buffer) => {
        change()
        return KEYS.admin.sign(hash)
      })
      await expect(
        send('resume', {
          review: () => evidence,
          signers: async () => ({ address: e.admin, sign }),
        })
      ).rejects.toThrow()
      expect(sign).toHaveBeenCalledOnce()
      expect(ledger.sent).toHaveLength(3)
      expect(log().lines.at(-1)?.event).toBe('unsent')
    }
  )
  it.each(INSTALLED_ROLES)(
    'detects an outside %s send, reports it and preserves only the paused rollback exception',
    async (role) => {
      await activate()
      changeSequence(role)
      const r = await report(common())
      expect(r.ok).toBe(false)
      expect(
        r.blockers.some((s) =>
          s.includes('the ' + role + ' has the sequence number')
        )
      ).toBe(true)
      await expect(dry('resume')).rejects.toEqual(fail('UNKNOWN_SEND'))
      await expect(dry('upgrade')).rejects.toEqual(fail('UNKNOWN_SEND'))
      if (role === 'upgrader')
        await expect(dry('rollback-code')).rejects.toEqual(fail('UNKNOWN_SEND'))
      else {
        expect((await send('rollback-code')).status).toBe('sent')
        await expect(dry('resume-rollback')).rejects.toEqual(
          fail('UNKNOWN_SEND')
        )
      }
    }
  )
})

describe('reconciliation and fee limits', () => {
  function moveAnchors() {
    const previousLog = log()
    const file = join(dir, e.runId + '.json')
    writeFileSync(file, JSON.stringify(e))
    const sequence = (role: (typeof INSTALLED_ROLES)[number]) => {
      const a = ledger.entries.get(accountKey(e[role]))!.data
      if (a.type !== 'account') throw new Error()
      return String(a.account.seqNum)
    }
    e = {
      ...e,
      runId: digest(e),
      stepLog: join(dir, e.runId + '.jsonl'),
      previous: { file, journalSha256: sha256(journal()) },
      startSequences: {
        deployer: sequence('deployer'),
        admin: sequence('admin'),
        upgrader: sequence('upgrader'),
        pauser: sequence('pauser'),
      },
      chargedBefore: {
        forward: String(previousLog.charged('forward')),
        back: String(previousLog.charged('back')),
      },
    }
  }
  function start() {
    const segment = log()
    segment.lock()
    try {
      segment.beginRecovery()
    } finally {
      segment.unlock()
    }
  }
  it('requires an explicit new segment and all previous charges after outside activity', async () => {
    await activate()
    changeSequence('upgrader')
    await expect(dry('rollback-code')).rejects.toEqual(fail('UNKNOWN_SEND'))
    const first = e
    moveAnchors()
    const recovered = e
    e = { ...e, chargedBefore: { forward: '0', back: '0' } }
    expect(start).toThrow('carry over')
    e = { ...recovered, fees: { ...e.fees, back: '9999999' } }
    expect(start).toThrow('scope')
    e = recovered
    await expect(dry('rollback-code')).rejects.toEqual(fail('LOG_ANCHOR'))
    start()
    expect((await send('rollback-code')).status).toBe('sent')
    expect(String(log().charged('forward'))).toBe(e.chargedBefore.forward)
    const prior = journal()
    changeSequence('admin')
    moveAnchors()
    const last = e
    e = { ...e, chargedBefore: { ...e.chargedBefore, back: '0' } }
    expect(start).toThrow('carry over')
    e = last
    start()
    expect((await dry('resume-rollback')).status).toBe('planned')
    writeFileSync(first.stepLog, prior)
    await expect(dry('resume-rollback')).rejects.toThrow(/LOG_ANCHOR/)
    expect(ledger.sent).toHaveLength(4)
  })
  it('proves the contract would allow unpause, rolls back dirty, and requires cleanup and reconciliation', async () => {
    await activate()
    ledger.setRole('attester', author)
    changeSequence('admin')
    await send('rollback-code')
    moveAnchors()
    start()
    const opened = open(common())
    const { STEP } = await import('./upgrade-v2/steps')
    const { build } = await import('./upgrade-v2/run')
    const planned = STEP['resume-rollback'].plan({
      ...opened,
      tokensAtUpgrade: 1,
    })
    const simulated = await build(
      opened,
      planned,
      { address: e.admin, sequence: BigInt(e.startSequences.admin) },
      true
    )
    expect(simulated.tx.source).toBe(e.admin)
    expect((await report(common())).blockers).toContainEqual(
      expect.stringContaining('unexpected attester')
    )
    await expect(dry('resume-rollback')).rejects.toEqual(fail('STATE_DIFFERS'))
    expect(ledger.sent).toHaveLength(4)
    ledger.entries.delete(roleKeys.member(NFT, 'attester'))
    ledger.entries.delete(roleKeys.has(NFT, author, 'attester'))
    ledger.set(roleKeys.count(NFT, 'attester'), args.u32(0), 100_000)
    changeSequence('admin')
    await expect(dry('resume-rollback')).rejects.toEqual(fail('UNKNOWN_SEND'))
    moveAnchors()
    start()
    expect((await send('resume-rollback')).status).toBe('sent')
  })
  it('cannot restore a changed set or charge a fee beyond its field or reserve', async () => {
    const key = roleKeys.count(NFT, 'pauser')
    ledger.setRemaining(key, 5)
    await expect(dry('restore-roles')).rejects.toEqual(fail('RESTORE'))
    ledger.setRemaining(key, -1)
    ledger.footprint = (found) => ({
      ...found,
      readWrite: found.readWrite.slice(1),
    })
    await expect(dry('restore-roles')).rejects.toEqual(fail('RESTORE'))
    ledger.footprint = (found) => found
    ledger.surcharge = 4_294_967_295
    await expect(dry('restore-roles')).rejects.toEqual(fail('CEILING'))
    ledger.surcharge = 0
    e.fees.back = '9999999'
    await expect(dry('restore-roles')).rejects.toEqual(fail('CEILING'))
    expect(ledger.sent).toHaveLength(0)
  })
  it('refuses a missing or archived target and a short prior code before restoring', async () => {
    ledger.setRemaining(codeKey(e.oldWasmSha256), 518399)
    await expect(dry('restore-roles')).rejects.toEqual(fail('CODE_SHORT'))
    ledger.setRemaining(codeKey(e.oldWasmSha256), 518400)
    ledger.setRemaining(codeKey(e.newWasmSha256), -1)
    await expect(dry('restore-roles')).rejects.toEqual(fail('CODE_MISSING'))
    ledger.entries.delete(codeKey(e.newWasmSha256))
    await expect(dry('restore-roles')).rejects.toEqual(fail('CODE_MISSING'))
  })
  it('rejects signature-time pauser movement and lost worker quiet without a send', async () => {
    await activate()
    let signing = false
    await expect(
      send('resume', {
        quiet: () => quietAt(ledger.now, { openEnvelopes: signing ? 1 : 0 }),
        signers: async () => ({
          address: e.admin,
          sign: async (hash) => {
            signing = true
            return KEYS.admin.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(fail('QUIET'))
    await expect(
      send('resume', {
        signers: async () => ({
          address: e.admin,
          sign: async (hash) => {
            changeSequence('pauser')
            return KEYS.admin.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(fail('UNKNOWN_SEND'))
    expect(ledger.sent).toHaveLength(3)
  })
  it('prevents the legacy signer path on the installed address', async () => {
    await expect(
      runStep({
        ...common(),
        step: 'upload',
        expect: { ...EXPECT, network: 'LOCAL', nftContractId: INSTALLED_NFT },
        submit: true,
      })
    ).rejects.toEqual(fail('BAD_FILE'))
    expect(ledger.sent).toHaveLength(0)
  })
})
