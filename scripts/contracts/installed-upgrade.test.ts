/** All RPC calls, including sends, terminate in FakeLedger. */
import {
  existsSync,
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
  isResume,
  parseExpectation,
  type InstalledExpectation,
  type InstalledStep,
  type ResumeReview,
  type ResumeStep,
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
import { main } from './upgrade-v2-testnet'
import { STEP } from './upgrade-v2/steps'
import {
  installedStage,
  installedWindow,
  resumeRoute,
  storageDigest,
  temporary,
} from './upgrade-v2/installed'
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
const context = () => ({ ...open(common()), tokensAtUpgrade: 1 })
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value))
function pinned(value: unknown) {
  const raw = bytes(value)
  return { review: () => raw, reviewSha256: sha256(raw) }
}
function review(step: ResumeStep = 'resume'): ResumeReview {
  return {
    version: 2,
    step,
    accountsSha256: digest('accounts'),
    rolesSha256: digest('roles'),
    approvalsSha256: digest('approvals'),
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
function acknowledgements(operation: InstalledStep | 'begin-recovery') {
  const before = sha256(existsSync(e.stepLog) ? journal() : Buffer.alloc(0))
  const scope = ['start', operation, e.runId, digest(e), before].join(' ')
  return { coordinator: 'coordinator ' + scope, tester: 'tester ' + scope }
}
const options = (
  step: InstalledStep,
  extra: Partial<RunOptions> = {}
): RunOptions => ({
  ...common(),
  step,
  startAcknowledgements: acknowledgements(step),
  quiet: () => quietAt(ledger.now),
  ...(isResume(step) && existsSync(e.stepLog) ? pinned(review(step)) : {}),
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
  it('requires one token on testnet and a matching inventory count on every network', () => {
    const two = {
      ...e,
      state: { ...e.state, tokenCount: 2 },
      tokens: [
        ...e.tokens,
        { ...e.tokens[0]!, article: digest('second article') },
      ],
    }
    expect(parseExpectation(two)).toEqual(two)
    expect(() =>
      parseExpectation({
        ...two,
        network: 'TESTNET',
        nftContractId: INSTALLED_NFT,
      })
    ).toThrow('exactly one token')
    expect(() => parseExpectation({ ...two, tokens: e.tokens })).toThrow(
      'expected count'
    )
  })
  it('requires the whole inventory, including a live owner and zero balance', async () => {
    ledger.setRemaining(tokenKeys.owner(NFT, 0), -1)
    await expect(
      installedWindow(context(), log(), 'restore-roles')
    ).rejects.toThrow('archive set changed at owner')
    ledger.setRemaining(tokenKeys.owner(NFT, 0), 100_000)
    ledger.entries.delete(storedKey(NFT, 'Balance', args.address(author)))
    await expect(
      installedWindow(context(), log(), 'restore-roles')
    ).rejects.toThrow('unexpected token balance')
  })
  it('the restore step itself refuses a mix of live and archived memberships', async () => {
    ledger.setRemaining(roleKeys.count(NFT, 'pauser'), 5)
    await expect(STEP['restore-roles'].state(context())).rejects.toThrow(
      'all six archived'
    )
  })
  it('independently checks the reuse lifetime and the installed signer policy', async () => {
    await beforeUpgrade()
    ledger.setRemaining(codeKey(e.newWasmSha256), 2_000_000)
    await expect(installedWindow(context(), log(), 'upgrade')).rejects.toThrow(
      'extend the target'
    )
    ledger.setRemaining(codeKey(e.newWasmSha256), 2_000_001)
    await installedWindow(context(), log(), 'upgrade')
    ledger.setAccount(e.admin, BigInt(70_000_000_000), BigInt(7), [owner])
    await expect(installedWindow(context(), log(), 'upgrade')).rejects.toThrow(
      'signer policy differs for admin'
    )
  })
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
    await expect(dry('pause')).rejects.toThrow('the run has ended')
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

describe('ending a pause without upgrading', () => {
  it('refuses a recorded abort at or before the pause and never reopens an ended exit', async () => {
    await beforeUpgrade()
    const current = log()
    const stage = installedStage(current)
    expect(resumeRoute(stage)).toBe('resume-abort')
    expect(
      resumeRoute({ ...stage, finished: stage.paused! + 1 })
    ).toBeUndefined()
    expect(resumeRoute({ ...stage, upgradeSent: true })).toBeUndefined()
    const landed = current.landed.bind(current)
    vi.spyOn(current, 'landed').mockImplementation((name) =>
      name === 'resume-abort' ? { ledger: stage.paused! } : landed(name)
    )
    expect(() => installedStage(current)).toThrow('out of order')
  })
  it('requires a proven pause and an explicit reviewed admin exit on the old code', async () => {
    await send('restore-roles')
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
    await send('pause')
    const paused = await report(common())
    expect(paused.next).toBe('upgrade')
    expect(paused.steps['resume-abort']?.state).toBe('due')
    for (const step of ['resume', 'resume-rollback', 'rollback-code'] as const)
      await expect(dry(step)).rejects.toThrow()
    await expect(
      dry('resume-abort', pinned(review('resume-rollback')))
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    await expect(dry('resume-abort', { quiet: undefined })).rejects.toEqual(
      fail('QUIET')
    )
    const fees = log().charged('forward')
    const exit = await send('resume-abort')
    expect(exit.plan?.signer).toBe(e.admin)
    expect(ledger.wasmHash).toBe(e.oldWasmSha256)
    expect(ledger.sent.map((tx) => tx.source)).toEqual([
      e.deployer,
      pauser,
      e.admin,
    ])
    expect(log().charged('forward')).toBe(fees)
    expect(log().charged('back')).toBe(BigInt(exit.feeCharged!))
    expect(log().unproven()).toEqual([])
    const ended = await report(common())
    expect(ended.paused).toBe(false)
    expect(ended.next).toBeNull()
    for (const step of ['pause', 'upgrade', 'rollback-code'] as const)
      await expect(dry(step)).rejects.toThrow('the run has ended')
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
  })
  it('recovers a landed but unproven pause even after the unused target disappears', async () => {
    await beforeUpgrade()
    const lines = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, lines.slice(0, -1).join('\n') + '\n')
    ledger.entries.delete(codeKey(e.newWasmSha256))
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
    expect((await send('pause')).status).toBe('done')
    await expect(dry('upgrade')).rejects.toEqual(fail('CODE_MISSING'))
    expect((await send('resume-abort')).status).toBe('sent')
    expect(ledger.sent).toHaveLength(3)
    expect((await report(common())).next).toBeNull()
  })
  it('requires fresh anchors and rejects a change of the running code', async () => {
    await beforeUpgrade()
    ledger.setInstance(e.newWasmSha256, { Paused: xdr.ScVal.scvBool(true) })
    await expect(
      dry(
        'resume-abort',
        pinned({ ...review('resume-abort'), runningHash: e.oldWasmSha256 })
      )
    ).rejects.toThrow('running hash differs')
    ledger.setInstance(e.oldWasmSha256, { Paused: xdr.ScVal.scvBool(true) })
    changeSequence('upgrader')
    await expect(dry('resume-abort')).rejects.toEqual(fail('UNKNOWN_SEND'))
    expect(ledger.sent).toHaveLength(2)
  })
  it('never treats an upgrade or a rollback as an abort', async () => {
    await activate()
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
    await send('rollback-code')
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
  })
  it('reserves the send margin above the rollback floor before pausing', async () => {
    await send('restore-roles')
    const old = codeKey(e.oldWasmSha256)
    ledger.setRemaining(old, 519_119)
    await expect(dry('pause')).rejects.toEqual(fail('CODE_SHORT'))
    ledger.setRemaining(old, 519_120)
    expect((await send('pause')).status).toBe('sent')
    expect(log().unproven()).toEqual([])
  })
  it('proves a landed pause below the floor without sending it again', async () => {
    await beforeUpgrade()
    const lines = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, lines.slice(0, -1).join('\n') + '\n')
    const old = codeKey(e.oldWasmSha256)
    ledger.setRemaining(old, -1)
    await expect(dry('pause')).rejects.toEqual(fail('CODE_MISSING'))
    ledger.setRemaining(old, 121)
    expect((await send('pause')).status).toBe('done')
    expect(ledger.sent).toHaveLength(2)
    await expect(dry('upgrade')).rejects.toEqual(fail('CODE_SHORT'))
    expect((await send('resume-abort')).status).toBe('sent')
    expect(ledger.sent).toHaveLength(3)
    expect(log().unproven()).toEqual([])
  })
  it('rechecks the abort margin after the prompt but can prove a landed abort down to its last ledger', async () => {
    await beforeUpgrade()
    const old = codeKey(e.oldWasmSha256)
    ledger.setRemaining(old, 121)
    await expect(
      send('resume-abort', {
        signers: async () => {
          ledger.setRemaining(old, 120)
          return signerFor(KEYS.admin)
        },
      })
    ).rejects.toEqual(fail('CODE_SHORT'))
    expect(ledger.sent).toHaveLength(2)
    await expect(dry('resume-abort')).rejects.toEqual(fail('CODE_SHORT'))
    ledger.setRemaining(old, 121)
    await send('resume-abort')
    const lines = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, lines.slice(0, -1).join('\n') + '\n')
    ledger.setRemaining(old, 0)
    expect((await send('resume-abort')).status).toBe('done')
    expect(ledger.sent).toHaveLength(3)
  })
  it('allows a reviewed abort below the rollback floor while forward steps remain closed', async () => {
    await beforeUpgrade()
    const old = codeKey(e.oldWasmSha256)
    ledger.setRemaining(old, 518_399)
    await expect(dry('upgrade')).rejects.toEqual(fail('CODE_SHORT'))
    await expect(dry('pause')).rejects.toEqual(fail('CODE_SHORT'))
    expect((await dry('resume-abort')).status).toBe('planned')
    expect((await send('resume-abort')).status).toBe('sent')
    expect(ledger.wasmHash).toBe(e.oldWasmSha256)
    expect(log().unproven()).toEqual([])
  })
  it('refuses an abort with archived or missing original code before asking the admin', async () => {
    await beforeUpgrade()
    const old = codeKey(e.oldWasmSha256)
    const confirm = (await dry('resume-abort')).plan!.confirm
    const signers = vi.fn()
    ledger.setRemaining(old, -1)
    await expect(
      dry('resume-abort', { submit: true, confirm, signers })
    ).rejects.toThrow('abort requires live original code')
    ledger.entries.delete(old)
    await expect(
      dry('resume-abort', { submit: true, confirm, signers })
    ).rejects.toThrow('abort requires live original code')
    expect(signers).not.toHaveBeenCalled()
    expect(ledger.sent).toHaveLength(2)
  })
  it('stops when failed aborts leave too little recovery budget for another bid', async () => {
    e.fees.back = '10000000'
    await beforeUpgrade()
    ledger.surcharge = 4_799_000
    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await dry('resume-abort')).plan?.bidEstimate).toBe('5000000')
      ledger.next = 'fail'
      await expect(send('resume-abort')).rejects.toEqual(fail('TX_FAILED'))
    }
    expect(log().left('back')).toBe(BigInt(200))
    await expect(dry('resume-abort')).rejects.toThrow('for the way back')
    expect(log().landed('resume-abort')).toBeUndefined()
    expect(ledger.sent).toHaveLength(4)
  })
  it('refuses an outstanding upgrade dispatch before any approval', async () => {
    await activate()
    const lines = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, lines.slice(0, -2).join('\n') + '\n')
    expect(log().open()?.step).toBe('upgrade')
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(ledger.sent).toHaveLength(3)
  })
  it('reserves the larger recovery route and refuses to pause without the admin exit fee', async () => {
    e.fees.steps['resume-abort'] = '12000000'
    e.fees.back = '11999999'
    await expect(dry('restore-roles')).rejects.toEqual(fail('CEILING'))
    e.fees.back = '12000000'
    await send('restore-roles')
    ledger.setAccount(e.admin, BigInt(1))
    await expect(dry('pause')).rejects.toThrow('admin exit fee')
  })
})

describe('installed start records', () => {
  it('refuses a signer request without its own start even with a complete checksum chain', async () => {
    await beforeUpgrade()
    const lines = log().lines.filter(
      (line) => line.event !== 'start' || line.operation !== 'pause'
    )
    let previous = 'Quilltip installed journal v3'
    const records = lines.map((line) => {
      previous = digest([previous, line])
      return JSON.stringify({ ...line, recordSha256: previous }) + '\n'
    })
    writeFileSync(e.stepLog, records.join(''))
    expect(log).toThrow('missing start before a signer request')
  })
  it('requires a fresh review when a failed attempt is resolved after the start', async () => {
    await beforeUpgrade()
    ledger.next = 'fail'
    await expect(send('resume-abort')).rejects.toEqual(fail('TX_FAILED'))
    const records = journal().toString().trimEnd().split('\n')
    expect(log().lines.at(-1)?.event).toBe('outcome')
    writeFileSync(e.stepLog, records.slice(0, -1).join('\n') + '\n')
    expect(log().open()?.step).toBe('resume-abort')
    const signers = vi.fn()
    await expect(
      runStep(options('resume-abort', { submit: true, signers }))
    ).rejects.toThrow('review the updated journal before resuming')
    expect(signers).not.toHaveBeenCalled()
    expect(log().open()).toBeUndefined()
    expect(ledger.sent).toHaveLength(3)
    expect((await dry('resume-abort')).status).toBe('planned')
  })
  it('refuses a start without the journal lock even with both replies', () => {
    const current = log()
    const step = 'restore-roles'
    expect(() => current.recordStart(step, acknowledgements(step))).toThrow(
      'need both start acknowledgements'
    )
    expect(current.lines).toEqual([])
    expect(existsSync(e.stepLog)).toBe(false)
  })
  it('requires two matching start acknowledgements before any prompt or journal write', async () => {
    const signers = vi.fn()
    const pair = acknowledgements('restore-roles')
    for (const startAcknowledgements of [
      undefined,
      { ...pair, coordinator: '' },
      { ...pair, coordinator: pair.coordinator.replace('coordinator ', '') },
      { ...pair, tester: pair.tester.replace('tester ', '') },
      { ...pair, tester: '' },
      { ...pair, tester: pair.coordinator },
      acknowledgements('pause'),
      {
        ...pair,
        coordinator: pair.coordinator.replace(e.runId, digest('other run')),
      },
      {
        ...pair,
        tester: pair.tester.replace(digest(e), digest('other segment')),
      },
    ]) {
      await expect(
        send('restore-roles', { startAcknowledgements, signers })
      ).rejects.toEqual(fail('LOG_ANCHOR'))
      expect(existsSync(e.stepLog)).toBe(false)
    }
    expect(signers).not.toHaveBeenCalled()
    expect(ledger.sent).toHaveLength(0)
  })
  it('rechecks the initial start after an interruption, including its scope', async () => {
    await send('restore-roles')
    const [first, second] = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, first + '\n')
    expect(log).toThrow('missing initial start')
    const { recordSha256: previous } = JSON.parse(first!)
    const line = JSON.parse(second!)
    delete line.recordSha256
    line.tester = line.coordinator
    const changed = JSON.stringify({
      ...line,
      recordSha256: digest([previous, line]),
    })
    writeFileSync(e.stepLog, first + '\n' + changed + '\n')
    expect(log).toThrow('start acknowledgements differ')
  })
  it('persists both acknowledgements before a prompt and binds retries to the last end digest', async () => {
    await beforeUpgrade()
    const operation = 'resume-abort'
    const prior = journal()
    const pair = acknowledgements(operation)
    const signers = vi.fn(async () => {
      expect(log().lines.at(-1)).toMatchObject({
        event: 'start',
        operation,
        ...pair,
      })
      throw new Error('declined at prompt')
    })
    await expect(send(operation, { signers })).rejects.toThrow(
      'declined at prompt'
    )
    expect(journal().subarray(0, prior.length)).toEqual(prior)
    const next = journal()
    await expect(
      send(operation, { startAcknowledgements: pair, signers })
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(journal()).toEqual(next)
    expect(signers).toHaveBeenCalledTimes(1)
    expect(ledger.sent).toHaveLength(2)
    expect((await send(operation)).status).toBe('sent')
  })
})

describe('resume clearance', () => {
  it('checks the original out-of-band pin through the final ledger read', async () => {
    await beforeUpgrade()
    const original = review('resume-abort')
    const replacement = { ...original, accountsSha256: digest('other records') }
    const plan = (await dry('resume-abort')).plan!
    expect(plan.reviewSha256).toBe(pinned(original).reviewSha256)
    const revised = (await dry('resume-abort', pinned(replacement))).plan!
    expect(revised.confirm).not.toBe(plan.confirm)
    const request = options('resume-abort', {
      submit: true,
      confirm: plan.confirm,
      signers: async () => ({
        address: e.admin,
        sign: async (hash) => {
          const close = Chain.prototype.closeTime
          vi.spyOn(Chain.prototype, 'closeTime').mockImplementationOnce(
            async function (this: Chain) {
              const result = await close.call(this)
              Object.assign(request, pinned(replacement))
              return result
            }
          )
          return KEYS.admin.sign(hash)
        },
      }),
    })
    try {
      await expect(runStep(request)).rejects.toThrow('review digest differs')
    } finally {
      vi.restoreAllMocks()
    }
    expect(log().lines.at(-1)?.event).toBe('unsent')
    expect(ledger.sent).toHaveLength(2)
  })
  it('pins the exact review bytes across prompts, even if only whitespace changes', async () => {
    await beforeUpgrade()
    const raw = bytes(review('resume-abort'))
    const changed = Buffer.concat([raw, Buffer.from('\n')])
    const denied = vi.fn()
    for (const reviewSha256 of [undefined, sha256(changed)]) {
      await expect(
        send('resume-abort', { reviewSha256, signers: denied })
      ).rejects.toEqual(fail('LOG_ANCHOR'))
    }
    expect(denied).not.toHaveBeenCalled()
    // Each refused submit recorded its own start. Review the new prefix.
    let current = bytes(review('resume-abort'))
    await expect(
      send('resume-abort', {
        review: () => current,
        signers: async () => ({
          address: e.admin,
          sign: async (hash) => {
            current = Buffer.concat([current, Buffer.from('\n')])
            return KEYS.admin.sign(hash)
          },
        }),
      })
    ).rejects.toThrow('review digest differs')
    expect(log().lines.at(-1)?.event).toBe('unsent')
    expect(ledger.sent).toHaveLength(2)
  })
  it('accepts only the independently pinned file in the dry-run command and refuses duplicate fields', async () => {
    await beforeUpgrade()
    const expectation = join(dir, 'expected.json')
    const quiet = join(dir, 'quiet.json')
    const file = join(dir, 'review.json')
    writeFileSync(expectation, bytes(e))
    writeFileSync(quiet, bytes(quietAt(ledger.now)))
    const raw = JSON.stringify(review('resume-abort'), null, 2) + '\n'
    writeFileSync(file, raw)
    const output: string[] = []
    const invoke = (...rest: string[]) =>
      main(
        [
          '--expect',
          expectation,
          '--step',
          'resume-abort',
          '--quiet',
          quiet,
          '--review',
          file,
          ...rest,
        ],
        env,
        ledger.deps,
        (s) => output.push(s)
      )
    expect(await invoke()).toBe(1)
    expect(
      await invoke('--review-sha256', digest(review('resume-abort')))
    ).toBe(1)
    expect(
      await invoke('--review-sha256', sha256(Buffer.from(raw))),
      output.join('\n')
    ).toBe(0)
    const duplicate = raw.replace('{', '{"version":2,')
    writeFileSync(file, duplicate)
    expect(
      await invoke('--review-sha256', sha256(Buffer.from(duplicate)))
    ).toBe(1)
    expect(output.join('\n')).toContain('names a field twice')
    expect(ledger.sent).toHaveLength(2)
  })
  it('refuses absent, header-only, foreign and replaced journals, even with the same path and live code', async () => {
    await activate()
    const reviewed = review()
    const raw = journal()
    rmSync(e.stepLog)
    await expect(dry('resume', pinned(reviewed))).rejects.toEqual(
      fail('LOG_ANCHOR')
    )
    expect(() => journal()).toThrow()
    for (const value of [
      '',
      raw.toString().split('\n')[0] + '\n',
      raw.toString().replace(e.runId, 'b'.repeat(64)),
    ]) {
      writeFileSync(e.stepLog, value)
      await expect(dry('resume', pinned(reviewed))).rejects.toThrow(/LOG/)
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
      { version: 1 },
      { step: 'resume-abort' },
      { accountsSha256: undefined },
      { rolesSha256: 'short' },
      { approvalsSha256: undefined },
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
        dry('resume', pinned({ ...good, ...change }))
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
        ...pinned({ ...good, runId: wrong }),
      })
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(denied).not.toHaveBeenCalled()
    const refreshed = review()
    let approved = false
    await expect(
      send('resume', {
        review: () => bytes({ ...refreshed, rolesClean: !approved }),
        signers: async () => ({
          address: e.admin,
          sign: async (hash) => {
            approved = true
            return KEYS.admin.sign(hash)
          },
        }),
      })
    ).rejects.toEqual(fail('LOG_ANCHOR'))
    expect(log().lines.at(-1)?.event).toBe('unsent')
    await expect(dry('resume', pinned(good))).rejects.toEqual(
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
          ...pinned(evidence),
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
      segment.beginRecovery(acknowledgements('begin-recovery'))
    } finally {
      segment.unlock()
    }
  }
  it.each(['fail', 'drop'] as const)(
    'rules out abort after an upgrade dispatch (%s), even in a new segment',
    async (outcome) => {
      await beforeUpgrade()
      ledger.next = outcome
      await expect(send('upgrade')).rejects.toEqual(
        fail(outcome === 'fail' ? 'TX_FAILED' : 'TX_ABSENT')
      )
      expect(ledger.wasmHash).toBe(e.oldWasmSha256)
      expect(log().landed('upgrade')).toBeUndefined()
      await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
      moveAnchors()
      start()
      await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
      expect((await report(common())).steps['resume-abort']?.state).toBe(
        'waits'
      )
      expect(ledger.sent).toHaveLength(3)
    }
  )
  it('binds every record to its predecessor and detects coherent changes between runs', async () => {
    await beforeUpgrade()
    const rows = journal().toString().trimEnd().split('\n')
    let prior = 'Quilltip installed journal v3'
    for (const row of rows) {
      const { recordSha256, ...line } = JSON.parse(row)
      prior = digest([prior, line])
      expect(recordSha256).toBe(prior)
    }
    for (const index of [1, rows.length - 1]) {
      const changed = [...rows]
      const line = JSON.parse(changed[index]!)
      line.at = new Date(Date.parse(line.at) + 1).toISOString()
      changed[index] = JSON.stringify(line)
      writeFileSync(e.stepLog, changed.join('\n') + '\n')
      expect(log).toThrow('hash chain differs')
    }
  })
  it('refuses a mismatched prior digest, active prior lock or newly locked prior segment', async () => {
    await beforeUpgrade()
    const first = e
    moveAnchors()
    const previous = e.previous!
    e.previous = { ...previous, journalSha256: digest('different') }
    expect(start).toThrow('prior journal')
    e.previous = previous
    const lock = first.stepLog + '.lock'
    writeFileSync(lock, 'active')
    expect(start).toThrow('prior journal')
    rmSync(lock)
    start()
    const current = log()
    writeFileSync(lock, 'active')
    expect(() => current.assertCurrent()).toThrow('prior segment is in use')
  })
  it('refuses a prior open envelope even when its digest and charges agree', async () => {
    await beforeUpgrade()
    const lines = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, lines.slice(0, -2).join('\n') + '\n')
    expect(log().open()?.step).toBe('pause')
    moveAnchors()
    expect(start).toThrow('prior journal')
  })
  it('inherits an unproven landing and blocks the exit until the proof is recorded', async () => {
    await beforeUpgrade()
    const lines = journal().toString().trimEnd().split('\n')
    writeFileSync(e.stepLog, lines.slice(0, -1).join('\n') + '\n')
    moveAnchors()
    start()
    expect(log().unproven()).toEqual(['pause'])
    await expect(dry('resume-abort')).rejects.toEqual(fail('LOG_ANCHOR'))
    expect((await send('pause')).status).toBe('done')
    expect((await dry('resume-abort')).status).toBe('planned')
  })
  it('refuses a circular reference to an ancestor journal', async () => {
    await beforeUpgrade()
    moveAnchors()
    expect(() => new StepLog(e, ledger.deps.now, [e.stepLog])).toThrow(
      'circular'
    )
    writeFileSync(e.previous!.file, bytes({ ...e, runId: digest('different') }))
    expect(start).toThrow('circular')
  })
  it('refuses to begin recovery twice in a nonempty segment', async () => {
    await beforeUpgrade()
    moveAnchors()
    const current = log()
    current.lock()
    try {
      const operation = 'begin-recovery'
      current.beginRecovery(acknowledgements(operation))
      const saved = journal()
      expect(() =>
        current.recordStart(operation, acknowledgements(operation))
      ).toThrow('expected a new recovery segment')
      expect(journal()).toEqual(saved)
    } finally {
      current.unlock()
    }
  })
  it('binds opening a recovery segment to its own two acknowledgements', async () => {
    await beforeUpgrade()
    const prior = acknowledgements('begin-recovery')
    moveAnchors()
    const current = log()
    current.lock()
    try {
      expect(() => current.beginRecovery(prior)).toThrow(
        'both start acknowledgements'
      )
      expect(existsSync(e.stepLog)).toBe(false)
      const pair = acknowledgements('begin-recovery')
      current.beginRecovery(pair)
      expect(log().lines.at(-1)).toMatchObject({
        event: 'start',
        operation: 'begin-recovery',
        ...pair,
      })
    } finally {
      current.unlock()
    }
  })
  it('creates the segment exclusively even when a file appears after the final check', async () => {
    await beforeUpgrade()
    moveAnchors()
    const current = log()
    current.lock()
    try {
      const check = current.assertCurrent.bind(current)
      vi.spyOn(current, 'assertCurrent').mockImplementationOnce(() => {
        check()
        writeFileSync(e.stepLog, 'occupied', { flag: 'wx' })
      })
      expect(() =>
        current.beginRecovery(acknowledgements('begin-recovery'))
      ).toThrow(/EEXIST/)
      expect(journal().toString()).toBe('occupied')
    } finally {
      current.unlock()
    }
  })
  it('detects a lost lock and leaves the new owner alone', async () => {
    await beforeUpgrade()
    const current = log()
    current.lock()
    const path = e.stepLog + '.lock'
    writeFileSync(path, 'new owner')
    expect(() => current.assertCurrent()).toThrow('lost its journal lock')
    current.unlock()
    expect(readFileSync(path, 'utf8')).toBe('new owner')
  })
  it('refuses a clean in-memory history that differs from the persisted one', async () => {
    await beforeUpgrade()
    const current = log()
    current.requireReviewedHistory()
    current.append({
      event: 'unsent',
      step: 'upgrade',
      hash: digest('unused'),
      reason: 'test',
    })
    expect(() => current.requireReviewedHistory()).toThrow('persisted')
  })
  it('requires the upgrader signer policy and spendable recovery funds even on rollback', async () => {
    await activate()
    const sequence = BigInt(e.startSequences.upgrader) + BigInt(1)
    ledger.setAccount(e.upgrader, BigInt(70_000_000_000), sequence, [owner])
    await expect(dry('rollback-code')).rejects.toThrow(
      'signer policy differs for upgrader'
    )
    ledger.setAccount(e.upgrader, BigInt(1), sequence)
    await expect(dry('rollback-code')).rejects.toThrow(
      'insufficient balance for rollback-code'
    )
    ledger.setAccount(e.upgrader, BigInt(70_000_000_000), sequence)
    await send('rollback-code')
    ledger.setAccount(e.admin, BigInt(1))
    await expect(dry('resume-rollback')).rejects.toThrow(
      'insufficient balance for resume-rollback'
    )
  })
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
