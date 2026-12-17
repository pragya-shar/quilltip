/// <reference types="vite/client" />
/**
 * The account's first deploy, run by the first grant beside its gift, in
 * orders of failure: the real `grantFirst`, the real deploy and sponsor, and
 * the real stores. Only the network node is a model: one queued transaction
 * per source account, a ledger every 5 s, a fee charged per transaction that
 * lands. Stellar testnet settings throughout.
 */
import { setTimeout as realSetTimeout } from 'node:timers'
import { convexTest } from 'convex-test'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

type Fate = { delay?: number; hang?: boolean; throws?: boolean; lost?: boolean }
const net = vi.hoisted(() => ({
  ledger: 1000,
  seq: new Map<string, bigint>(),
  queue: new Map<
    string,
    {
      hash: string
      seq: bigint
      xdr: string
      apply: () => string
      /** Not applied before this time (ms): a deploy the node holds. */
      until: number
    }
  >(),
  done: new Map<
    string,
    { status: string; ledger: number; xdr: string; fee: number }
  >(),
  contracts: new Map<string, number>(),
  grants: new Map<string, number>(),
  fees: new Map<string, number>(),
  calls: [] as { step: string; at: number; src: string }[],
  deploySends: [] as { hash: string; at: number; answer: string }[],
  grantSends: [] as { hash: string; at: number; answer: string }[],
  fate: null as null | ((step: string, src: string) => Fate | undefined),
  tab: '',
  token: '',
  simFeeDeploy: 80_000,
  stages: [] as { stage: string; at: number }[],
  deployFails: false,
  /** Deploys sent before this time (ms) land only after it. */
  holdDeployUntil: 0,
  /** An account whose entry reads an empty balance. */
  poorTreasury: '',
  /** When each transaction was applied (ms), by hash. */
  appliedAt: new Map<string, number>(),
}))

vi.mock('../../convex/lib/firstTipStages', async (o) => ({
  ...((await o()) as object),
  noteStage: (stage: string) => void net.stages.push({ stage, at: Date.now() }),
}))

/** The model node takes the SDK's transactions and keys as they come. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const m = (await importOriginal()) as typeof import('@stellar/stellar-sdk')
  const b64 = (x: { toXDR(f: 'base64'): string }) => x.toXDR('base64')
  const fnOf = (tx: Loose) => {
    const f = tx.operations[0].func
    return f.type === 'hostFunctionTypeInvokeContract'
      ? String(f.invokeContract.functionName)
      : 'deploy'
  }
  const contractOf = (func: Loose, passphrase: string) => {
    const id = m.xdr.HashIdPreimage.envelopeTypeContractId(
      new m.xdr.HashIdPreimageContractId({
        networkId: m.hash(Buffer.from(passphrase)),
        contractIdPreimage: func.value.contractIdPreimage,
      } as never)
    )
    return m.StrKey.encodeContract(m.hash(Buffer.from(id.toXDR())))
  }
  class Server {
    timeout?: number
    constructor(
      public url: string,
      opts?: { timeout?: number }
    ) {
      this.timeout = opts?.timeout
    }
    async go<R>(step: string, src: string, effect: () => R): Promise<R> {
      net.calls.push({ step, at: Date.now(), src })
      const f = net.fate?.(step, src) ?? {}
      if (f.hang && !this.timeout) await new Promise(() => {})
      const d = f.hang ? 1e9 : (f.delay ?? 60)
      const cut = this.timeout !== undefined && d > this.timeout
      const r = f.throws ? undefined : effect()
      await new Promise((ok) => setTimeout(ok, cut ? this.timeout! : d))
      if (cut) throw new Error('timeout exceeded')
      if (f.throws || f.lost) throw new Error('socket hang up')
      return r as R
    }
    getAccount(id: string) {
      return this.go(
        'account',
        id,
        () => new m.Account(id, String(net.seq.get(id) ?? BigInt(1)))
      )
    }
    getAccountEntry(id: string) {
      return this.go('entry', id, () => ({
        balance: id === net.poorTreasury ? '1' : '100000000000',
      }))
    }
    getLatestLedger() {
      return this.go('latest', '', () => ({ sequence: net.ledger }))
    }
    getLedgerEntries(key: Loose) {
      if (key.type === 'contractCode')
        return this.go('code', '', () => ({
          latestLedger: net.ledger,
          entries: [{}],
        }))
      return this.go('instance', '', () => {
        for (const [id, l] of net.contracts)
          if (b64(new m.Contract(id).getFootprint() as never) === b64(key))
            return {
              latestLedger: net.ledger,
              entries: [{ lastModifiedLedgerSeq: l }],
            }
        return { latestLedger: net.ledger, entries: [] }
      })
    }
    simulateTransaction(tx: Loose) {
      const name = fnOf(tx)
      return this.go('simulate_' + name, tx.source, () => {
        const base = {
          _parsed: true,
          id: '1',
          latestLedger: net.ledger,
          events: [],
        }
        if (
          name === 'deploy' &&
          net.contracts.has(
            contractOf(tx.operations[0].func, tx.networkPassphrase)
          )
        )
          return { ...base, error: 'HostError: Error(Storage, ExistingValue)' }
        const sym = (k: string, val: Loose) =>
          new m.xdr.ScMapEntry({ key: m.xdr.ScVal.scvSymbol(k), val })
        const i128 = (n: bigint) => m.nativeToScVal(n, { type: 'i128' })
        const retval =
          name === 'has_role'
            ? m.nativeToScVal(0, { type: 'u32' })
            : name === 'grant_limits'
              ? m.xdr.ScVal.scvMap(
                  ['daily_cap', 'key_cap', 'reader_cap'].map((k) =>
                    sym(k, i128(BigInt(1e12)))
                  )
                )
              : name === 'config'
                ? m.xdr.ScVal.scvMap([
                    sym('min_deposit', i128(BigInt(10_000_000))),
                    sym('token', new m.Address(net.token).toScVal()),
                  ])
                : name === 'grant_session'
                  ? m.nativeToScVal(0, { type: 'u32' })
                  : m.xdr.ScVal.scvVoid()
        const fee = name === 'deploy' ? net.simFeeDeploy : 1_300_000
        return {
          ...base,
          minResourceFee: String(fee),
          transactionData: new m.SorobanDataBuilder().setResourceFee(
            BigInt(fee)
          ),
          result: { auth: [], retval },
        }
      })
    }
    sendTransaction(tx: Loose) {
      const name = fnOf(tx)
      const hash = Buffer.from(tx.hash()).toString('hex')
      const src = tx.source as string
      const log = name === 'deploy' ? net.deploySends : net.grantSends
      const row = { hash, at: Date.now(), answer: 'never' }
      log.push(row)
      return this.go('send_' + name, src, () => {
        const q = net.queue.get(src)
        const seq = BigInt(tx.sequence)
        const at = net.seq.get(src) ?? BigInt(1)
        if (q?.hash === hash)
          return { status: (row.answer = 'DUPLICATE'), hash }
        if (q) return { status: (row.answer = 'TRY_AGAIN_LATER'), hash }
        if (seq !== at + BigInt(1)) {
          row.answer = 'txBadSeq'
          return {
            status: 'ERROR',
            hash,
            errorResult: { result: { type: 'txBadSeq' } },
          }
        }
        row.answer = 'PENDING'
        const who =
          name === 'deploy'
            ? contractOf(tx.operations[0].func, tx.networkPassphrase)
            : String(
                m.scValToNative(
                  (tx.operations[0].func as Loose).invokeContract.args[1]
                )
              )
        net.queue.set(src, {
          hash,
          seq,
          until: name === 'deploy' ? net.holdDeployUntil : 0,
          xdr: tx.toEnvelope().toXDR('base64'),
          apply: () => {
            const book = name === 'deploy' ? net.contracts : net.grants
            if (book.has(who) || (name === 'deploy' && net.deployFails))
              return 'FAILED'
            book.set(who, net.ledger)
            return 'SUCCESS'
          },
        })
        return { status: 'PENDING', hash }
      })
    }
    getTransaction(hash: string) {
      return this.go('get', '', () => {
        const d = net.done.get(hash)
        const now = Math.floor(Date.now() / 1000)
        if (!d)
          return {
            status: 'NOT_FOUND',
            latestLedgerCloseTime: String(now),
            oldestLedgerCloseTime: '1',
          }
        return {
          status: d.status,
          ledger: d.ledger,
          envelopeXdr: d.xdr,
          resultXdr: { feeCharged: d.fee },
          returnValue: m.nativeToScVal(0, { type: 'u32' }),
        }
      })
    }
    getTransactions() {
      return this.go('history', '', () => ({ transactions: [], cursor: '' }))
    }
    getEvents() {
      return this.go('events', '', () => ({
        events: [],
        latestLedger: net.ledger,
        cursor: '',
      }))
    }
  }
  return { ...m, rpc: { ...m.rpc, Server } }
})

import { Keypair, StrKey } from '@stellar/stellar-sdk'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { accountAddress } from '../../convex/lib/passkey/account'
import deployFixture from './fixtures/sponsor-deploy.json'

const modules = import.meta.glob('../../convex/**/*.ts')
const PASS = 'Test SDF Network ; September 2015'
const c = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const WASM = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'
const KEY = deployFixture.signerKey.slice(0, 130)
const CRED = Buffer.from(deployFixture.signerKey.slice(130), 'hex').toString(
  'base64url'
)
const DEVICE = 'ab'.repeat(32)
let T0 = 0

function closeLedger() {
  net.ledger++
  for (const [src, q] of [...net.queue]) {
    if (Date.now() < q.until) continue
    net.queue.delete(src)
    net.appliedAt.set(q.hash, Date.now())
    const status = q.apply()
    const fee = 100_000
    net.seq.set(src, q.seq)
    net.fees.set(src, (net.fees.get(src) ?? 0) + fee)
    net.done.set(q.hash, { status, ledger: net.ledger, xdr: q.xdr, fee })
  }
}
/** Moves the fake clock; a ledger closes every 5 s. */
async function run(ms: number, step = 50) {
  for (let i = 0; i < ms; i += step) {
    await vi.advanceTimersByTimeAsync(step)
    await new Promise((r) => realSetTimeout(r, 0))
    if (
      Math.floor((Date.now() - T0) / 5000) >
      Math.floor((Date.now() - step - T0) / 5000)
    )
      closeLedger()
  }
}

async function world(saltByte = 9) {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'Date',
      'setInterval',
      'clearInterval',
    ],
  })
  T0 = Date.now()
  Object.assign(net, {
    ledger: 1000,
    seq: new Map(),
    queue: new Map(),
    done: new Map(),
    contracts: new Map(),
    grants: new Map(),
    fees: new Map(),
    calls: [],
    deploySends: [],
    grantSends: [],
    fate: null,
    stages: [],
    deployFails: false,
    holdDeployUntil: 0,
    poorTreasury: '',
    appliedAt: new Map(),
    token: c(22),
    simFeeDeploy: 80_000,
  })
  const sponsor = Keypair.random()
  const treasury = Keypair.random()
  for (const [k, v] of Object.entries({
    STELLAR_NETWORK: 'TESTNET',
    STELLAR_RPC_URL: 'http://127.0.0.1:9',
    SPONSOR_ENABLED: 'true',
    SETTLEMENT_ENABLED: 'true',
    PRACTICE_GRANTS_ENABLED: 'true',
    TAB_CONTRACT_ID: c(21),
    TOKEN_CONTRACT_ID: c(22),
    SPONSOR_ACCOUNT_WASM_HASH: WASM,
    SPONSOR_ACCOUNT_VERIFIER: deployFixture.verifier,
    SPONSOR_PUBLIC_KEY: sponsor.publicKey(),
    SPONSOR_SECRET: sponsor.secret(),
    SPONSOR_DAILY_BUDGET_STROOPS: '20000000000',
    PRACTICE_TREASURY_PUBLIC_KEY: treasury.publicKey(),
    PRACTICE_TREASURY_SECRET: treasury.secret(),
    PRACTICE_INDEX_WAIT_MS: '0',
    CORE_CONTRACT_ID: '',
  }))
    vi.stubEnv(k, v)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('no network')))
  )
  const t = convexTest(schema, modules)
  const now = Date.now()
  const salt = saltByte.toString(16).padStart(2, '0').repeat(32)
  const contractId = accountAddress(salt, PASS, sponsor.publicKey())
  const ids = await t.run(async (ctx) => {
    await ctx.db.insert('xlmPriceCache', {
      priceUsd: 0.1273,
      source: 'test',
      fetchedAt: now,
    } as never)
    const userId = await ctx.db.insert('users', {
      username: 'r1',
      createdAt: now,
      updatedAt: now,
    } as never)
    const sessionId = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: now + 864e5,
    })
    const made = (await ctx.db.get(sessionId))!._creationTime
    const rowId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CRED,
      publicKey: 'pk',
      publicKeyRaw: KEY,
      userHandle: 'h',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '0',
      account: {
        contractId,
        salt,
        deployer: sponsor.publicKey(),
        network: PASS,
        stage: 'pending',
        attempts: 0,
        updatedAt: now,
      },
      createdAt: made,
      lastUsedAt: made,
    } as never)
    await ctx.db.insert('authAccounts', {
      userId,
      provider: 'passkey',
      providerAccountId: CRED,
    })
    return { userId, sessionId, rowId }
  })
  // Both readiness rows fresh, as the crons keep them.
  const warm = async () => {
    const a = t.action(internal.sponsor.checkReadiness, {})
    const b = t.action(internal.practice.checkReadiness, {})
    await run(2000)
    return [await a, await b]
  }
  const ready = await warm()
  expect(ready.map((r) => r?.ready)).toEqual([true, true])
  net.calls = []
  T0 = Date.now() - ((Date.now() - T0) % 5000)
  const as = t.withIdentity({ subject: `${ids.userId}|${ids.sessionId}` })
  const answers: string[] = []
  const ask = (device = DEVICE) => {
    const from = Date.now()
    return as
      .action(api.practice.grantFirst, {
        devicePublicKey: device,
        extractable: false,
      })
      .then(
        () =>
          void answers.push(
            `ALLOWED after ${((Date.now() - from) / 1000).toFixed(2)} s`
          ),
        (e: Loose) =>
          void answers.push(
            `${e?.data?.code ?? 'THROWN ' + e} after ${((Date.now() - from) / 1000).toFixed(2)} s`
          )
      )
  }
  // As a new account schedules it (`passkeys.insertCredential`).
  const scheduled = () =>
    void t
      .action(internal.passkeyDeploy.deploy, {
        rowId: ids.rowId,
        firstOnly: true,
      })
      .catch(() => {})
  const account = () =>
    t.run(async (ctx) => (await ctx.db.get(ids.rowId))!.account!)
  const grants = () => t.run((ctx) => ctx.db.query('practiceGrants').collect())
  const calls = () => t.run((ctx) => ctx.db.query('sponsoredCalls').collect())
  const crons = async () => {
    void t.action(internal.sponsor.reconcile, {}).catch(() => {})
    void t.action(internal.practice.reconcile, {}).catch(() => {})
    void t.action(internal.sponsor.checkReadiness, {}).catch(() => {})
    void t.action(internal.practice.checkReadiness, {}).catch(() => {})
    await t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
  }
  return {
    t,
    as,
    ask,
    scheduled,
    account,
    grants,
    calls,
    crons,
    answers,
    sponsor,
    treasury,
    contractId,
    ...ids,
  }
}
// Modules load in real time, before any fake clock.
beforeAll(async () => {
  for (const [k, load] of Object.entries(modules))
    if (!k.includes('.test.')) await load().catch(() => {})
}, 120_000)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

/** Seconds after `t0` at which each deploy attempt started. */
const startsSince = (t0: number) =>
  net.stages
    .filter((s) => s.stage === 'deploy_start')
    .map((s) => (s.at - t0) / 1000)
/** Seconds the ask took to answer, from its answer line. */
const answeredIn = (answers: string[]) =>
  Number(/after ([\d.]+) s/.exec(answers[0] ?? '')?.[1] ?? NaN)

describe(
  'the first deploy run by the ask, in orders of failure',
  { timeout: 120_000 },
  () => {
    it('a read fails during the ask: one retry chain at the usual backoff, at most 5 attempts, and the scheduled run does nothing', async () => {
      const w = await world()
      const t0 = Date.now()
      // The node refuses every call for 3 minutes.
      net.fate = () =>
        Date.now() - t0 < 180_000 ? { throws: true, delay: 40 } : undefined
      setTimeout(w.scheduled, 1900)
      void w.ask()
      let most = 0
      for (let s = 0; s < 800; s++) {
        await run(1000, 250)
        most = Math.max(most, (await w.account()).attempts)
      }
      const starts = startsSince(t0)
      // The ask's attempt, then its retries only: 5 s, 30 s, 2 min, 10 min.
      expect(starts).toHaveLength(5)
      const gaps = starts.slice(1).map((s, i) => s - starts[i]!)
      gaps.forEach((gap, i) =>
        expect(Math.abs(gap - [5, 30, 120, 600][i]!)).toBeLessThan(1.5)
      )
      expect(most).toBe(5)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 5,
      })
      expect(net.contracts.size).toBe(1)
    })

    it('the node takes the deploy but its answer is lost: one deploy sent, and the account opens', async () => {
      const w = await world()
      let n = 0
      net.fate = (step) =>
        step === 'send_deploy' && n++ === 0 ? { lost: true } : undefined
      setTimeout(w.scheduled, 1900)
      void w.ask()
      await run(60_000)
      expect(net.deploySends).toHaveLength(1)
      expect(net.contracts.size).toBe(1)
      expect((await w.account()).stage).toBe('deployed')
      expect(w.answers).toHaveLength(1)
    })

    it('a deploy read hangs: the ask answers within its first wait, and the retry opens the account', async () => {
      const w = await world()
      const t0 = Date.now()
      net.fate = (step) =>
        step === 'instance' && Date.now() - t0 < 4_000
          ? { hang: true }
          : undefined
      setTimeout(w.scheduled, 1900)
      void w.ask()
      await run(7_000)
      // The deploy's read ends at the ask's read bound and its attempt
      // fails with a retry; the gift waits out the first wait (6 s) for a
      // deploy signature, as it does when the deploy runs elsewhere.
      expect(w.answers).toHaveLength(1)
      expect(answeredIn(w.answers)).toBeLessThan(6.5)
      await run(60_000)
      expect(await w.account()).toMatchObject({ stage: 'deployed' })
      expect(net.deploySends).toHaveLength(1)
      expect(net.contracts.size).toBe(1)
    })

    it('the deploy is sent but never lands: the ask answers once its gift is in, and nothing is sent again while the first can still land', async () => {
      const w = await world()
      setTimeout(w.scheduled, 1900)
      void w.ask()
      for (let i = 0; i < 400 && !net.deploySends.length; i++) await run(50)
      await run(100)
      // The node drops the queued deploy; the gift goes on.
      net.queue.delete(w.sponsor.publicKey())
      for (let i = 0; i < 400 && !w.answers.length; i++) await run(50)
      expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
      expect(answeredIn(w.answers)).toBeLessThan(8)
      expect(net.grants.size).toBe(1)
      await run(300_000, 250)
      // Sent again only after the first one's time bound (120 s from its
      // signature), and one ledger past it: the network may close its last
      // ledger late.
      expect(net.deploySends).toHaveLength(2)
      const first = (await w.calls()).find(
        (c) => c.call === 'deploy' && c.txHash === net.deploySends[0]!.hash
      )!
      const bound = first.maxTime! * 1000
      // The bound is in whole seconds, from the signature just before.
      expect(bound - net.deploySends[0]!.at).toBeGreaterThan(118_000)
      const resent = net.deploySends[1]!.at - bound
      expect(resent).toBeGreaterThanOrEqual(6_000)
      // And not much later: the look as that ledger ends sends again (a
      // look every 2.5 s, the last one as the margin ends).
      expect(resent).toBeLessThan(9_000)
      expect(await w.account()).toMatchObject({ stage: 'deployed' })
      expect((await w.account()).attempts).toBeLessThanOrEqual(5)
      expect(net.contracts.size).toBe(1)
    })

    it('the deploy lands one ledger after the gift: recorded within one look of landing, as the one attempt', async () => {
      const w = await world()
      net.holdDeployUntil = Date.now() + 6_000
      setTimeout(w.scheduled, 1900)
      void w.ask()
      let recorded = 0
      for (let k = 0; k < 600 && !recorded; k++) {
        await run(100, 100)
        if ((await w.account()).stage === 'deployed') recorded = Date.now()
      }
      const landed = net.appliedAt.get(net.deploySends[0]!.hash)!
      expect(landed).toBeGreaterThan(0)
      expect(recorded - landed).toBeLessThanOrEqual(3_500)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
      expect(net.deploySends).toHaveLength(1)
    })

    it('five retry presses while the deploy is on its way: never failed, one attempt, opened as it lands', async () => {
      const w = await world()
      net.holdDeployUntil = Date.now() + 100_000
      setTimeout(w.scheduled, 1900)
      void w.ask()
      for (let k = 0; k < 5; k++)
        setTimeout(
          () =>
            void w.as
              .mutation(api.passkeyAccountStore.retryMyAccount, {})
              .catch(() => {}),
          4500 + k * 1500
        )
      const seen = new Set<string>()
      let most = 0
      let recorded = 0
      for (let k = 0; k < 140 && !recorded; k++) {
        await run(1000, 250)
        const a = await w.account()
        seen.add(a.stage)
        most = Math.max(most, a.attempts)
        if (a.stage === 'deployed') recorded = Date.now()
      }
      expect([...seen]).not.toContain('failed')
      expect(most).toBe(1)
      const landed = net.appliedAt.get(net.deploySends[0]!.hash)!
      expect(recorded - landed).toBeLessThanOrEqual(3_500)
      expect(net.deploySends).toHaveLength(1)
      expect(net.contracts.size).toBe(1)
    })

    it.each([
      ['every read of the deploy', true],
      // The gift's reads take longer than the address's, so the refusal
      // comes while the sponsor's first read is under way.
      ["the sponsor's reads, under way at the refusal", false],
    ])(
      'a gift refused at once while the deploy reads slowly (%s): the ask answers at once, and the account still opens',
      async (_, own) => {
        const w = await world()
        net.poorTreasury = w.treasury.publicKey()
        const gift = (step: string, src: string) =>
          step === 'latest' || src === w.treasury.publicKey()
        net.fate = (step, src) => ({
          delay:
            (own && (step === 'instance' || step.endsWith('deploy'))) ||
            src === w.sponsor.publicKey()
              ? 1_400
              : !own && gift(step, src)
                ? 300
                : 60,
        })
        setTimeout(w.scheduled, 1900)
        void w.ask()
        for (let i = 0; i < 400 && !w.answers.length; i++) await run(50)
        expect(w.answers[0]).toMatch(/^PRACTICE_EMPTY/)
        expect(answeredIn(w.answers)).toBeLessThan(0.5)
        await run(90_000, 250)
        expect(await w.account()).toMatchObject({ stage: 'deployed' })
        expect(net.deploySends).toHaveLength(1)
        expect(net.contracts.size).toBe(1)
      }
    )

    it("the ask stops right after its claim: the claim's check takes the attempt over within minutes, not after the sweep", async () => {
      const w = await world()
      const t0 = Date.now()
      // What a stopped ask leaves: its claim, and nothing after it.
      expect(
        await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
          rowId: w.rowId,
          firstOnly: true,
          inline: true,
        })
      ).toMatchObject({ attempts: 1 })
      setTimeout(w.scheduled, 1900)
      await run(110_000, 250)
      expect(await w.account()).toMatchObject({
        stage: 'deploying',
        attempts: 1,
      })
      expect(net.deploySends).toHaveLength(0)
      await run(20_000, 250)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 2,
      })
      expect(startsSince(t0)).toHaveLength(1)
      expect(startsSince(t0)[0]).toBeGreaterThanOrEqual(120)
      expect(net.deploySends).toHaveLength(1)
    })

    it('a look dies while the deploy is on its way: the backup look records it just past the bound, not after the sweep', async () => {
      const w = await world()
      net.holdDeployUntil = Date.now() + 65_000
      setTimeout(w.scheduled, 1900)
      void w.ask()
      let until = 0
      for (let k = 0; k < 200 && !until; k++) {
        await run(100, 100)
        until = (await w.account()).waitingUntil ?? 0
      }
      expect(until).toBeGreaterThan(0)
      await run(3_000, 100)
      // The pending look dies: no look follows it.
      const killed = await w.t.run(async (ctx) => {
        const looks = (
          await ctx.db.system.query('_scheduled_functions').collect()
        ).filter((f) => f.name.endsWith(':look') && f.state.kind === 'pending')
        for (const f of looks) await ctx.scheduler.cancel(f._id)
        return looks.length
      })
      expect(killed).toBe(1)
      let recorded = 0
      for (let k = 0; k < 900 && !recorded; k++) {
        await run(250, 250)
        if ((await w.account()).stage === 'deployed') recorded = Date.now()
      }
      const landed = net.appliedAt.get(net.deploySends[0]!.hash)!
      expect(landed).toBeGreaterThan(0)
      expect(recorded).toBeGreaterThan(landed)
      // One ledger past the bound, then 10 s: the backup's look.
      expect(recorded).toBeGreaterThanOrEqual(until + 16_000)
      expect(recorded).toBeLessThan(until + 22_000)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
      expect((await w.account()).waitingUntil).toBeUndefined()
      expect(net.deploySends).toHaveLength(1)
    })

    it('the deploy lands FAILED after the ask answered: a look sees it, and the retry follows at the usual backoff', async () => {
      const w = await world()
      net.holdDeployUntil = Date.now() + 6_000
      net.deployFails = true
      setTimeout(w.scheduled, 1900)
      void w.ask()
      let failedAt = 0
      let recorded = 0
      for (let k = 0; k < 1200 && !recorded; k++) {
        await run(100, 100)
        const first = net.deploySends[0]
        if (
          !failedAt &&
          first &&
          net.done.get(first.hash)?.status === 'FAILED'
        ) {
          failedAt = Date.now()
          // Only that deploy fails: the next one lands.
          net.deployFails = false
        }
        if ((await w.account()).stage === 'deployed') recorded = Date.now()
      }
      expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
      expect(failedAt).toBeGreaterThan(0)
      // A look within 2.5 s, the retry 5 s later, its deploy in the next
      // ledger: well before the first deploy's bound.
      expect(recorded - failedAt).toBeLessThan(16_000)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 2,
      })
      expect(net.deploySends).toHaveLength(2)
      expect(net.contracts.size).toBe(1)
    })

    it("the gift's result is read before the deploy's, at every point of the ledger: the ask's last read records the deploy, and it answers allowed", async () => {
      // The node's server reads through `this` (its methods call `go`), as
      // the SDK's does, so a result read that does not run on the server
      // itself is refused after the stop.
      const codes: string[] = []
      for (let k = 0; k < 20; k++) {
        const w = await world(30 + k)
        let x = 500 + k
        const r = () => ((x = (x * 48271) % 2147483647) / 2147483647) * 200
        net.fate = () => ({ delay: 40 + r() })
        await run(k * 250 + 10, 10)
        setTimeout(w.scheduled, 1900)
        void w.ask()
        for (let i = 0; i < 1500 && !w.answers.length; i++) await run(20, 20)
        codes.push((w.answers[0] ?? 'none').split(' ')[0]!)
        expect(net.deploySends).toHaveLength(1)
        vi.useRealTimers()
      }
      expect(codes).toEqual(Array(20).fill('ALLOWED'))
    })

    it("the ask's own attempt succeeds: the scheduled run and the claim's check do nothing", async () => {
      const w = await world()
      setTimeout(w.scheduled, 1900)
      void w.ask()
      await run(150_000, 250)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
      expect(net.deploySends).toHaveLength(1)
      expect(net.grants.size).toBe(1)
    })

    it("signs nothing for the deploy after the ask's first wait: a late attempt is left to its retry", async () => {
      vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '1000')
      const w = await world()
      // The deploy's simulation is slow, inside the read bound.
      net.fate = (step) =>
        step === 'simulate_deploy' && !w.answers.length
          ? { delay: 1_200 }
          : undefined
      setTimeout(w.scheduled, 1900)
      void w.ask()
      for (let i = 0; i < 200 && !w.answers.length; i++) await run(50)
      expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
      expect(net.deploySends).toHaveLength(0)
      await run(60_000)
      expect(net.deploySends).toHaveLength(1)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 2,
      })
      expect(net.contracts.size).toBe(1)
    })
  }
)
