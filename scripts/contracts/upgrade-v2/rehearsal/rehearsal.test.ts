/**
 * The collectible upgrade tool (scripts/contracts/upgrade-v2) on a local
 * network: from the code deployed on testnet to the built code, with the
 * minter account and its role, back, and forward again.
 *
 * Archival is real here. The network archives a new persistent entry after 120
 * ledgers, so the role entries of the deployed contract are archived and
 * evicted before the upgrade, as they are on a contract nobody has changed for
 * a week. `run.ts` starts such a network; the suite refuses any
 * other. Its `nft-upgrade.json` holds every fee and restore set.
 */
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

import {
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { Client as CoreClient } from '../../../../lib/stellar/v2/bindings/core'
import { Client as NftClient } from '../../../../lib/stellar/v2/bindings/nft'
import { resolveDeployNetwork } from '../../deploy-v2/network'
import { archivalSettings } from '../../ops-v2/ledger'
import {
  Chain,
  codeKey,
  instanceKey,
  roleKeys,
  sha256,
  storedName,
} from '../chain'
import { accessOf, footprintFaults } from '../envelope'
import {
  STEPS,
  type Expectation,
  type QuietStatement,
  type StepName,
} from '../expect'
import { StepLog } from '../log'
import { report } from '../report'
import {
  OPERATION,
  realDeps,
  runStep,
  type Deps,
  type RunOptions,
} from '../run'
import { EXTENDED } from '../steps'
import { Harness, XLM, localEnv } from '../../../integration/harness'

const wasmDir = process.env.QUILLTIP_WASM_DIR ?? ''
const out = process.env.QUILLTIP_INTEGRATION_OUT ?? ''
const THRESHOLD = BigInt(5) * XLM
const BASE_URI = 'http://localhost:3103/api/nft/'
const OLD_WASM = fileURLToPath(
  new URL(
    '../../../../contracts/article-nft/testdata/nft_v3_8dd9df14.wasm',
    import.meta.url
  )
)
const FORWARD: StepName[] = [
  'upload',
  'extend',
  'upgrade',
  'account',
  'grant',
  'extend-role',
]

const refuses = (code: string) =>
  expect.objectContaining({ name: 'Refusal', code }) as Error

const h = new Harness()
const env = localEnv()
const net = resolveDeployNetwork(env, OPERATION)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const chain = new Chain(net, realDeps.fetcher, realDeps.sleep)
const dir = mkdtempSync(join(realpathSync(tmpdir()), 'nft-upgrade-log-'))

let deployer: Keypair, admin: Keypair, upgrader: Keypair, pauser: Keypair
let author: Keypair, tipper: Keypair
let token: string, coreId: string, oldHash: string
let newWasm: Uint8Array

const rows: Record<string, unknown>[] = []
function record(row: Record<string, unknown>) {
  rows.push(row)
  console.log(JSON.stringify(row))
}

/** One collectible contract and what the tool needs to change it. */
type Target = {
  expect: Expectation
  wasm: Uint8Array
  minter: Keypair
  article: Uint8Array
}

const core = (who: Keypair) => new CoreClient(h.opts(coreId, who))
const nftAs = (id: string, who: Keypair) => new NftClient(h.opts(id, who))

async function sendOk<T>(
  call: Promise<{
    signAndSend(): Promise<{
      result: T
      getTransactionResponse?: rpc.Api.GetTransactionResponse
    }>
  }>
): Promise<T> {
  const sent = await (await call).signAndSend()
  expect(sent.getTransactionResponse?.status).toBe('SUCCESS')
  return sent.result
}

async function registerArticle(): Promise<Uint8Array> {
  const result = await sendOk(
    core(author).register_article({
      author: author.publicKey(),
      article_ref: crypto.getRandomValues(new Uint8Array(32)),
      content_hash: crypto.getRandomValues(new Uint8Array(32)),
      arweave_id: null,
      splits: [],
    })
  )
  return result as Uint8Array
}

/** The same code under another hash: a custom section is added to it. */
function relabeled(wasm: Uint8Array, label: string): Uint8Array {
  const name = Buffer.from('label')
  const body = Buffer.from(label)
  return Buffer.concat([
    wasm,
    Buffer.from([0, 1 + name.length + body.length, name.length]),
    name,
    body,
  ])
}

async function sequencesNow(): Promise<Expectation['startSequences']> {
  const of = async (who: Keypair) =>
    String((await chain.account(who.publicKey()))!.sequence)
  return {
    deployer: await of(deployer),
    admin: await of(admin),
    upgrader: await of(upgrader),
  }
}

/** A contract as it runs on testnet now: the old code and one token. */
async function deployTarget(
  name: string,
  wasm: Uint8Array,
  minter = Keypair.random()
): Promise<Target> {
  const id = h.deploy(oldHash, deployer, {
    admin: admin.publicKey(),
    pauser: pauser.publicKey(),
    upgrader: upgrader.publicKey(),
    core: coreId,
    threshold_token: token,
    threshold: THRESHOLD.toString(),
    base_uri: BASE_URI,
  })
  const article = await registerArticle()
  await sendOk(
    core(tipper).tip({
      tipper: tipper.publicKey(),
      article_id: article,
      token,
      amount: THRESHOLD,
      highlight_id: null,
      client_ref: crypto.getRandomValues(new Uint8Array(16)),
    })
  )
  await sendOk(nftAs(id, author).mint({ article_id: article }))
  const metadata = (await chain.instance(id))!.named.get('Metadata') as {
    name: string
    symbol: string
  }
  return {
    wasm,
    minter,
    article,
    expect: {
      version: 1,
      network: 'LOCAL',
      nftContractId: id,
      coreContractId: coreId,
      balanceContractId: token,
      chainEpoch: 'local',
      deployment: 'none',
      oldWasmSha256: oldHash,
      newWasmSha256: sha256(wasm),
      deployer: deployer.publicKey(),
      admin: admin.publicKey(),
      upgrader: upgrader.publicKey(),
      minter: minter.publicKey(),
      startSequences: await sequencesNow(),
      stepLog: join(dir, `${name}.jsonl`),
      chargedBefore: { forward: '0', back: '0' },
      otherKeys: [pauser.publicKey()],
      minterFunding: String(BigInt(100) * XLM),
      state: {
        thresholdToken: token,
        threshold: THRESHOLD.toString(),
        baseUri: BASE_URI,
        name: metadata.name,
        symbol: metadata.symbol,
        schemaVersion: 1,
        tokenCount: 1,
        paused: false,
      },
      fees: {
        inclusion: '1000',
        forward: String(BigInt(5_000) * XLM),
        back: String(BigInt(2_000) * XLM),
        steps: Object.fromEntries(
          STEPS.map((step) => [step, String(BigInt(1_000) * XLM)])
        ) as Record<StepName, string>,
      },
    },
  }
}

/** Counts the envelopes a run hands over, and can change what happens. */
class Wire {
  sends = 0
  constructor(private readonly mode: 'normal' | 'stop' | 'drop' = 'normal') {}
  deps: Deps = {
    ...realDeps,
    fetcher: async (url, init) => {
      const { method } = JSON.parse(init.body as string) as { method: string }
      if (this.mode === 'stop' && this.sends > 0)
        return new Response('', { status: 503 })
      if (method !== 'sendTransaction') return fetch(url, init)
      this.sends++
      // Lost on its way: the network never gets it.
      if (this.mode === 'drop')
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: { status: 'PENDING' },
        })
      return fetch(url, init)
    },
    sleep: async (ms) => {
      if (this.mode === 'stop' && this.sends > 0)
        throw new Error('the run was stopped')
      await pause(ms)
    },
  }
}

function options(t: Target, step: StepName, deps: Deps): RunOptions {
  const { expect: e } = t
  const quiet: QuietStatement = {
    version: 1,
    nftContractId: e.nftContractId,
    coreContractId: e.coreContractId,
    balanceContractId: e.balanceContractId,
    chainEpoch: e.chainEpoch,
    deployment: e.deployment,
    worker: 'not_deployed',
    switch: 'absent',
    lease: 'absent',
    openEnvelopes: 0,
    readAt: new Date().toISOString(),
  }
  return {
    env,
    expect: e,
    step,
    wasm: t.wasm,
    quiet: () => quiet,
    deps: {
      ...deps,
      pins: {
        oldWasmSha256: e.oldWasmSha256,
        newWasmSha256: e.newWasmSha256,
        newWasmBytes: t.wasm.length,
      },
    },
  }
}

let runs = 0
/**
 * A new run: another expectation file with another log, the sequence numbers
 * and the minter's balance of now, and what the runs before it were charged.
 */
async function newRun(t: Target) {
  const log = new StepLog(t.expect, Date.now)
  t.expect = {
    ...t.expect,
    startSequences: await sequencesNow(),
    stepLog: join(dir, `run-${++runs}.jsonl`),
    chargedBefore: {
      forward: String(log.charged('forward')),
      back: String(log.charged('back')),
    },
    minterFunding: String((await chain.account(t.minter.publicKey()))!.balance),
  }
}

/** After the minter paid for a mint, a step that names it needs a new run. */
async function renew(t: Target, step: StepName) {
  await expect(runStep(options(t, step, realDeps))).rejects.toEqual(
    refuses('MINTER_CONFLICT')
  )
  await newRun(t)
}

/**
 * The keys of the envelope that landed, beside the set of the step. The set
 * was written from the contract's code; this is the network's own answer.
 */
async function landedKeys(t: Target, step: StepName, hash: string) {
  const reply = await h.server.getTransaction(hash)
  if (reply.status !== rpc.Api.GetTransactionStatus.SUCCESS)
    throw new Error(`${step} did not land`)
  const { envelopeXdr } = reply
  const ext =
    envelopeXdr.type === 'envelopeTypeTx' ? envelopeXdr.v1.tx.ext : undefined
  if (ext?.type !== 'sorobanData') return undefined
  const { resources, ext: more } = ext.sorobanData
  const { readOnly, readWrite } = resources.footprint
  const keys = (list: xdr.LedgerKey[]) => list.map((key) => key.toXDR('base64'))
  const found = { readOnly: keys(readOnly), readWrite: keys(readWrite) }
  const restored =
    more.type === 'resourceExt'
      ? more.resourceExt.archivedSorobanEntries.map(
          (index) => found.readWrite[index]!
        )
      : []
  // The step changed the running code, so either code may have been the one.
  const { oldWasmSha256, newWasmSha256 } = t.expect
  const faults = [oldWasmSha256, newWasmSha256].map((running) =>
    footprintFaults(found, accessOf(step, t.expect, running)!, restored)
  )
  expect(
    faults.some((list) => list.length === 0),
    `${step}: ${JSON.stringify(faults)}`
  ).toBe(true)
  const name = (key: string) =>
    key === codeKey(oldWasmSha256)
      ? 'old code'
      : key === codeKey(newWasmSha256)
        ? 'new code'
        : key === instanceKey(t.expect.nftContractId)
          ? 'instance'
          : (storedName(key, t.expect.nftContractId) ?? key)
  return {
    readOnly: found.readOnly.map(name),
    readWrite: found.readWrite.map(name),
  }
}

const identities = {
  pauser: () => pauser,
  deployer: () => deployer,
  admin: () => admin,
  upgrader: () => upgrader,
}
/** How long each signature took, in milliseconds. */
const turnarounds: number[] = []
async function submit(t: Target, step: StepName, wire: Wire) {
  const { plan } = await runStep(options(t, step, realDeps))
  return runStep({
    ...options(t, step, wire.deps),
    submit: true,
    confirm: plan?.confirm ?? 'none',
    signers: async (role) => ({
      address: identities[role]().publicKey(),
      sign: async (txHash) => {
        const from = performance.now()
        const signature = identities[role]().sign(txHash)
        turnarounds.push(performance.now() - from)
        return signature
      },
    }),
  })
}

/** Sends the step, proves it, and proves that a second run sends nothing. */
async function runOnce(t: Target, step: StepName, label = step as string) {
  const wire = new Wire()
  const sent = await submit(t, step, wire)
  expect(sent.status, label).toBe('sent')
  expect(wire.sends, label).toBe(1)
  record({
    step: label,
    ledger: sent.ledger,
    bid: sent.bid,
    feeCharged: sent.feeCharged,
    signedInMs: turnarounds.at(-1),
    secondsLeft: sent.plan!.secondsLeft,
    keys: await landedKeys(t, step, sent.hash!),
    restores: sent.plan!.restores,
    proof: sent.proof,
  })
  const second = new Wire()
  const again = await submit(t, step, second)
  expect(again.status, `${label}, second run`).toBe('done')
  expect(second.sends, `${label}, second run`).toBe(0)
  return sent
}

/** Waits until an entry is archived, or also out of the live state. */
async function waitGone(
  key: string,
  until: 'archived' | 'evicted',
  seconds: number
): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    const { entries, latestLedger } = await h.server.getLedgerEntries(
      xdr.LedgerKey.fromXDR(key, 'base64')
    )
    const live = entries[0]?.liveUntilLedgerSeq
    if (
      until === 'evicted'
        ? live === 0
        : live !== undefined && live < latestLedger
    )
      return true
    await pause(1_000)
  }
  return false
}

/** A mint built like the backend builds it: simulate, assemble, sign, send. */
async function mintEligible(t: Target, article: Uint8Array) {
  const id = t.expect.nftContractId
  const call = new TransactionBuilder(
    await h.server.getAccount(t.minter.publicKey()),
    { fee: '1000', networkPassphrase: net.passphrase }
  )
    .addOperation(
      new Contract(id).call(
        'mint_eligible',
        new Address(t.minter.publicKey()).toScVal(),
        nativeToScVal(Buffer.from(article), { type: 'bytes' }),
        new Address(token).toScVal(),
        nativeToScVal(THRESHOLD, { type: 'i128' })
      )
    )
    .setTimeout(120)
    .build()
  const simulation = await h.server.simulateTransaction(call)
  if (!rpc.Api.isSimulationSuccess(simulation))
    return { landed: false, simulation: JSON.stringify(simulation) }
  const data = simulation.transactionData.build()
  const archived =
    data.ext.type === 'resourceExt'
      ? data.ext.resourceExt.archivedSorobanEntries
      : []
  const envelope = rpc.assembleTransaction(call, simulation).build()
  envelope.sign(t.minter)
  const sequenceOf = async () =>
    (await chain.account(t.minter.publicKey()))!.sequence
  const first = await sequenceOf()
  const { hash } = await h.server.sendTransaction(envelope)
  const reply = await h.server.pollTransaction(hash, { attempts: 60 })
  return {
    landed: reply.status === rpc.Api.GetTransactionStatus.SUCCESS,
    status: reply.status,
    transactions: Number((await sequenceOf()) - first),
    isSimulationRestore: rpc.Api.isSimulationRestore(simulation),
    restores: archived.map((index) => {
      const key = data.resources.footprint.readWrite[index]!.toXDR('base64')
      return storedName(key, id) ?? key
    }),
    bid: envelope.fee,
    feeCharged:
      'resultXdr' in reply ? String(reply.resultXdr.feeCharged) : null,
  }
}

beforeAll(async () => {
  expect(wasmDir, 'QUILLTIP_WASM_DIR').not.toBe('')
  expect(out, 'QUILLTIP_INTEGRATION_OUT').not.toBe('')
  await h.assertLocalNetwork()
  // Quickstart answers as healthy before it has applied its limits.
  let lifetime = 0
  for (let i = 0; i < 120 && lifetime !== 120; i++) {
    if (i > 0) await pause(1_000)
    lifetime = (await archivalSettings(net)).minPersistentTtl
  }
  expect(lifetime, 'ledgers a new persistent entry lives').toBe(120)
  ;[deployer, admin, upgrader, pauser, author, tipper] = (await h.accounts(
    6
  )) as [Keypair, Keypair, Keypair, Keypair, Keypair, Keypair]
  token = h.ensureNativeSac(deployer)
  coreId = h.deploy(
    h.uploadWasm(join(wasmDir, 'quilltip_core.wasm'), deployer),
    deployer,
    {
      admin: admin.publicKey(),
      pauser: pauser.publicKey(),
      upgrader: upgrader.publicKey(),
      treasury: pauser.publicKey(),
      token,
      min_tip: '1000000',
    }
  )
  oldHash = h.uploadWasm(OLD_WASM, deployer)
  newWasm = new Uint8Array(
    readFileSync(join(wasmDir, 'quilltip_article_nft.wasm'))
  )
})

afterAll(() => {
  writeFileSync(join(out, 'nft-upgrade.json'), JSON.stringify(rows, null, 2))
  rmSync(dir, { recursive: true, force: true })
})

describe('a contract whose role entries are archived', () => {
  let t: Target
  let id: string
  const minterRole = () => roleKeys.has(id, t.expect.minter, 'attester')

  it('starts from the old code, with the upgrader role archived', async () => {
    t = await deployTarget('first', newWasm)
    id = t.expect.nftContractId
    const key = roleKeys.has(id, t.expect.upgrader, 'upgrader')
    const from = { at: Date.now(), ledger: await h.latestLedger() }
    expect(await waitGone(key, 'archived', 400)).toBe(true)
    const ledgers = (await h.latestLedger()) - from.ledger
    record({
      wait: 'HasRole upgrader archived',
      ledgers,
      seconds: Math.round((Date.now() - from.at) / 1000),
    })
    record({
      wait: 'HasRole upgrader evicted',
      reached: await waitGone(key, 'evicted', 600),
    })
    const found = await report({ ...options(t, 'upload', realDeps) })
    record({ report: found })
    expect(found).toMatchObject({ blockers: [], ok: true, code: 'old' })
    const upgrade = found.simulated.find(({ step }) => step === 'upgrade')!
    expect(upgrade.restores).toEqual([`HasRole ${t.expect.upgrader} upgrader`])
  })

  it('uploads, and uploads again what has archived since', async () => {
    await runOnce(t, 'upload')
    const key = codeKey(t.expect.newWasmSha256)
    expect(await waitGone(key, 'archived', 400)).toBe(true)
    await expect(runStep(options(t, 'extend', realDeps))).rejects.toEqual(
      refuses('CODE_ARCHIVED')
    )
    const restored = await runOnce(t, 'upload', 'upload, code archived')
    expect(restored.plan!.restores).toEqual(['new code'])
  })

  it('extends and upgrades', async () => {
    await runOnce(t, 'extend')
    const sent = await runOnce(t, 'upgrade')
    expect(sent.plan!.restores).toEqual([
      `HasRole ${t.expect.upgrader} upgrader`,
    ])
    const reader = nftAs(id, author)
    expect((await reader.owner_of({ token_id: 0 })).result).toBe(
      author.publicKey()
    )
    expect(
      (await reader.token_of_article({ article_id: t.article })).result
    ).toBe(0)
  })

  it('creates the minter and grants the role', async () => {
    await runOnce(t, 'account')
    await runOnce(t, 'grant')
  })

  it('shows what a mint does when the role entry is archived', async () => {
    const article = await registerArticle()
    expect(await waitGone(minterRole(), 'archived', 400)).toBe(true)
    await expect(runStep(options(t, 'extend-role', realDeps))).rejects.toEqual(
      refuses('ROLE_ARCHIVED')
    )
    const mint = await mintEligible(t, article)
    record({ mint: 'role entry archived', ...mint })
    // One transaction restores the one entry and mints, for half a coin.
    expect(mint).toMatchObject({
      landed: true,
      isSimulationRestore: false,
      transactions: 1,
      restores: [`HasRole ${t.expect.minter} attester`],
    })
    expect(Number(mint.bid)).toBeLessThanOrEqual(5_000_000)
    const entry = await chain.entry(minterRole())
    record({
      entry: 'HasRole attester after the mint',
      remaining: entry?.remaining,
    })
  })

  it('extends the role, and mints with a live entry', async () => {
    await renew(t, 'extend-role')
    await runOnce(t, 'extend-role')
    expect((await chain.entry(minterRole()))!.remaining).toBeGreaterThan(
      EXTENDED
    )
    const mint = await mintEligible(t, await registerArticle())
    record({ mint: 'role entry extended', ...mint })
    expect(mint).toMatchObject({ landed: true, restores: [] })
  })

  it('goes back, and forward again', async () => {
    const { plan } = await runStep(options(t, 'rollback-code', realDeps))
    expect(plan!.notes[0]).toBe(
      '3 collectibles exist; 2 of them were created since the upgrade'
    )
    const back = await runOnce(t, 'rollback-code')
    expect(back.proof).toContain(
      'collectibles created since the upgrade: compared 2 of 2 with the read from before the rollback'
    )
    // Read once more by a client of the contract, under the old code.
    expect((await chain.instance(id))!.wasmHash).toBe(oldHash)
    const reader = nftAs(id, author)
    for (const token_id of [1, 2]) {
      const owner = (await reader.owner_of({ token_id })).result
      const article_id = (await reader.article_of_token({ token_id })).result
      expect(owner).toBe(author.publicKey())
      expect((await reader.token_of_article({ article_id })).result).toBe(
        token_id
      )
      record({ tokenUnderOldCode: token_id, owner })
    }
    const revoked = await runOnce(t, 'revoke')
    expect(revoked.plan!.restores.length).toBeGreaterThan(0)
    await runOnce(t, 'upgrade', 'upgrade, again')
    await renew(t, 'grant')
    for (const step of ['grant', 'extend-role'] as const)
      await runOnce(t, step, `${step}, again`)
    const found = await report(options(t, 'upload', realDeps))
    record({ report: found })
    expect(found).toMatchObject({ blockers: [], ok: true, code: 'new' })
    const mint = await mintEligible(t, await registerArticle())
    record({ mint: 'after going forward again', ...mint })
    expect(mint).toMatchObject({ landed: true })
  })

  it('sends no revoke while another account holds the role too', async () => {
    const other = { account: pauser.publicKey(), role: 'attester' }
    const caller = admin.publicKey()
    await sendOk(nftAs(id, admin).grant_role({ ...other, caller }))
    // The admin sent something outside the tool: this run is over.
    await expect(runStep(options(t, 'revoke', realDeps))).rejects.toEqual(
      refuses('UNKNOWN_SEND')
    )
    await newRun(t)
    const refused = runStep(options(t, 'revoke', realDeps))
    await expect(refused).rejects.toThrow(
      'OTHER_ATTESTER: 2 accounts hold attester, and the minter has the index 0'
    )
    const found = await report(options(t, 'revoke', realDeps))
    expect(found.ok).toBe(false)
    expect(found.steps.revoke).toMatchObject({ state: 'refused' })
    const back = await runStep(options(t, 'rollback-code', realDeps))
    expect(back.status).toBe('planned')
    record({ twoAttesters: found.steps.revoke?.why, rollback: back.status })

    await sendOk(nftAs(id, admin).revoke_role({ ...other, caller }))
    await newRun(t)
    const last = await runOnce(t, 'revoke', 'revoke, the minter alone again')
    expect(last.proof).toEqual(['nobody holds attester'])
  })
})

describe('a run that stops right after each send', () => {
  it('finds the envelope on the next run and sends no second one', async () => {
    const t = await deployTarget('second', relabeled(newWasm, 'second'))
    for (const step of [...FORWARD, 'rollback-code', 'revoke'] as StepName[]) {
      const stopped = new Wire('stop')
      await expect(submit(t, step, stopped)).rejects.toThrow(
        'the run was stopped'
      )
      expect(stopped.sends, step).toBe(1)
      const next = new Wire()
      for (let attempt = 0; ; attempt++) {
        try {
          const found = await submit(t, step, next)
          expect(found.status, step).toBe('done')
          record({ stopped: step, nextRun: found.status, proof: found.proof })
          break
        } catch (error) {
          if (
            attempt === 60 ||
            (error as { code?: string }).code !== 'ENVELOPE_OPEN'
          )
            throw error
          await pause(1_000)
        }
      }
      expect(next.sends, step).toBe(0)
    }
  })

  it('does not send an envelope whose signature came after 121 seconds', async () => {
    const t = await deployTarget('late', relabeled(newWasm, 'late'))
    const { plan } = await runStep(options(t, 'upload', realDeps))
    const wire = new Wire()
    const late = runStep({
      ...options(t, 'upload', wire.deps),
      submit: true,
      confirm: plan!.confirm,
      signers: async () => ({
        address: deployer.publicKey(),
        sign: async (txHash) => {
          await pause(121_000)
          return deployer.sign(txHash)
        },
      }),
    })
    await expect(late).rejects.toEqual(refuses('TOO_LATE'))
    expect(wire.sends).toBe(0)
    await runOnce(t, 'upload', 'upload, after a late signature')
  })

  it('refuses a new log after a send, and an old log under a new file', async () => {
    const t = await deployTarget('fourth', relabeled(newWasm, 'fourth'))
    await runOnce(t, 'upload', 'upload, before the log is lost')
    const under = (change: Partial<Expectation>) =>
      runStep(
        options(
          { ...t, expect: { ...t.expect, ...change } },
          'extend',
          realDeps
        )
      )
    await expect(
      under({ stepLog: join(dir, 'another.jsonl') })
    ).rejects.toEqual(refuses('UNKNOWN_SEND'))
    await expect(under({ deployment: 'another' })).rejects.toEqual(
      refuses('LOG_ANCHOR')
    )
  })

  it('sends again only after a lost envelope can no longer land', async () => {
    const t = await deployTarget('third', relabeled(newWasm, 'third'))
    const lost = new Wire('drop')
    const running = submit(t, 'upload', lost)
    await expect(running).rejects.toEqual(refuses('TX_ABSENT'))
    expect(lost.sends).toBe(1)
    await runOnce(t, 'upload', 'upload, after a lost envelope')
  })
})
