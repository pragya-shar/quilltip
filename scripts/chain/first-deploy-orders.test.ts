/// <reference types="vite/client" />
/**
 * The account's first deploy, run by the first grant beside its gift, in
 * orders of failure: the real `grantFirst`, the real deploy and sponsor, and
 * the real stores. Only the network node is a model: one queued transaction
 * per source account, a ledger every 5 s, a fee charged per transaction that
 * lands. Stellar testnet settings throughout.
 */
import { bindFixtureSession } from './fixtures/passkeySession'
import { setTimeout as realSetTimeout } from 'node:timers'
import { convexTest } from 'convex-test'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

type Fate = { delay?: number; hang?: boolean; throws?: boolean; lost?: boolean }
const net = vi.hoisted(() => ({
  lostRecord: false,
  interrupt: '' as '' | 'ack' | 'signed',
  grantSignatures: 0,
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
  stages: [] as { stage: string; at: number; fresh?: boolean }[],
  deployFails: false,
  /** Deploys sent before this time (ms) land only after it. */
  noLedgerUntil: 0,
  holdDeployUntil: 0,
  /** The node is behind the network: it refuses its health. */
  behind: false,
  /** An account whose entry reads an empty balance. */
  poorTreasury: '',
  /** When each transaction was applied (ms), by hash. */
  appliedAt: new Map<string, number>(),
  /** The next first waits (ms) `deploySendWaitMs` gives, in order. */
  waits: [] as number[],
  /** Called once a claim of the deploy succeeds. */
  onClaim: null as null | (() => void),
  /** How long a takeover run starts after its check (a cold start, ms). */
  takeoverCold: 0,
  /** How many node calls had been asked when each reservation answered. */
  reservedAt: [] as number[],
  /** Called as each reservation answers. */
  onReserved: null as null | (() => void),
  /** A scheduled deploy run the platform loses before its claim. */
  lose: null as null | ((args: { firstOnly?: boolean }) => boolean),
  lost: 0,
  /** How long each backend call of a first grant's runs takes (ms), by
   * function name: the hosted backend's latency, which the test backend
   * does not have. */
  fnDelay: null as
    | null
    | ((name: string, kind: 'query' | 'mutation') => number),
  /** How long such a call takes to reach the backend (ms). */
  fnLate: null as null | ((name: string) => number),
  /** When each delayed backend call was asked and answered, by function
   * name. */
  fnDone: [] as { name: string; asked: number; at: number }[],
}))

vi.mock('../../convex/practiceStore', async (o) => {
  const m = (await o()) as Record<string, Loose>
  const record = m.markSigned._handler
  m.markSigned._handler = async (ctx: unknown, args: unknown) => {
    if (net.lostRecord) {
      net.lostRecord = false
      throw new Error('interrupted before the grant record committed')
    }
    return record(ctx, args)
  }
  const reserve = m.reserve._handler
  m.reserve._handler = async (ctx: unknown, args: unknown) => {
    const got = await reserve(ctx, args)
    net.reservedAt.push(net.calls.length)
    net.onReserved?.()
    return got
  }
  return { ...m }
})

vi.mock('../../convex/passkeyAccountStore', async (o) => {
  const m = (await o()) as Record<string, Loose>
  const claim = m.claimDeploy._handler
  m.claimDeploy._handler = async (ctx: unknown, args: unknown) => {
    const got = await claim(ctx, args)
    if (got) net.onClaim?.()
    return got
  }
  return { ...m }
})

vi.mock('../../convex/passkeyDeploy', async (o) => {
  const m = (await o()) as Record<string, Loose>
  const deploy = m.deploy._handler
  m.deploy._handler = async (ctx: unknown, args: Loose) => {
    if (net.lose?.(args)) {
      net.lost++
      throw new Error('the run was lost before its claim')
    }
    if (args.takeover !== undefined && net.takeoverCold)
      await new Promise((r) => setTimeout(r, net.takeoverCold))
    return deploy(ctx, args)
  }
  return { ...m }
})

vi.mock('../../convex/practice', async (o) => {
  const m = (await o()) as Record<string, Loose>
  const { getFunctionName } = await import('convex/server')
  // Both runs that send a first gift: the ask, and its scheduled check.
  for (const name of ['grantFirst', 'sendWhenDeployed']) {
    const handler = m[name]._handler
    m[name]._handler = (ctx: Loose, args: unknown) => {
      if (!net.fnDelay && !net.fnLate) return handler(ctx, args)
      const slow =
        (
          kind: 'query' | 'mutation',
          call: (ref: Loose, a?: unknown) => Promise<unknown>
        ) =>
        async (ref: Loose, a?: unknown) => {
          const name = getFunctionName(ref)
          const late = net.fnLate?.(name) ?? 0
          if (late) await new Promise((r) => setTimeout(r, late))
          // The call runs at once; its answer comes this much later.
          const d = net.fnDelay?.(name, kind) ?? 0
          const asked = Date.now()
          const got = await call(ref, a)
          if (name === 'practiceStore:markSigned' && net.interrupt === 'ack') {
            net.interrupt = ''
            throw new Error('interrupted after commit')
          }
          if (d) await new Promise((r) => setTimeout(r, d))
          net.fnDone.push({ name, asked, at: Date.now() })
          return got
        }
      return handler(
        {
          ...ctx,
          runQuery: slow('query', (r, a) => ctx.runQuery(r, a)),
          runMutation: slow('mutation', (r, a) => ctx.runMutation(r, a)),
        },
        args
      )
    }
  }
  return { ...m }
})

vi.mock('../../convex/lib/practiceDeployWait', async (o) => {
  const m = (await o()) as typeof import('../../convex/lib/practiceDeployWait')
  return {
    ...m,
    deploySendWaitMs: (env?: Record<string, string | undefined>) =>
      net.waits.length ? net.waits.shift()! : m.deploySendWaitMs(env),
  }
})

vi.mock('../../convex/lib/firstTipStages', async (o) => ({
  ...((await o()) as object),
  noteStage: (stage: string, fresh?: boolean) =>
    void net.stages.push({
      stage,
      at: Date.now(),
      ...(fresh === undefined ? {} : { fresh }),
    }),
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
  const sign = m.Transaction.prototype.sign
  vi.spyOn(m.Transaction.prototype, 'sign').mockImplementation(function (
    this: InstanceType<typeof m.Transaction>,
    ...keys
  ) {
    const result = sign.apply(this, keys)
    if (fnOf(this) === 'grant_session') {
      net.grantSignatures++
      if (net.interrupt === 'signed') {
        net.interrupt = ''
        throw new Error('interrupted after signing')
      }
    }
    return result
  })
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
    async getHealth() {
      const answer = await this.go('latest', '', () => ({
        status: 'healthy',
        latestLedger: net.ledger,
      }))
      // A node behind the network refuses, as a JSON-RPC error.
      if (net.behind) throw { code: -32603, message: 'latency is too high' }
      return answer
    }
    getLatestLedger() {
      return this.go('latest_full', '', () => ({ sequence: net.ledger }))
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
import { practiceConfig } from '../../convex/lib/practiceConfig'
import { NOT_QUEUED_PAUSE_MS } from '../../convex/lib/sponsor/turns'
import { RETRY_LOST_MS } from '../../convex/passkeyAccountStore'
import { gateFor } from '../../lib/passkey/routeGate'
import deployFixture from './fixtures/sponsor-deploy.json'
import { loadAll, loadOnce } from './loadOnce'

const modules = loadOnce(import.meta.glob('../../convex/**/*.ts'))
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
  if (Date.now() < net.noLedgerUntil) return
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
    noLedgerUntil: 0,
    behind: false,
    poorTreasury: '',
    appliedAt: new Map(),
    waits: [],
    onClaim: null,
    takeoverCold: 0,
    reservedAt: [],
    onReserved: null,
    lose: null,
    lost: 0,
    fnDelay: null,
    fnLate: null,
    fnDone: [],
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
    await bindFixtureSession(ctx, sessionId)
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
  net.grantSignatures = 0
  net.interrupt = ''
  net.lostRecord = false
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
beforeAll(() => loadAll(modules), 120_000)

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})
vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

/** How the node answered the sends, each answer once. */
const answersOf = (sends: { answer: string }[]) => [
  ...new Set(sends.map((s) => s.answer)),
]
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
    it('sends a deploy reserved just as the ask stops waiting', async () => {
      const w = await world()
      net.fnDelay = (name) =>
        name === 'sponsorStore:reserveDeploy'
          ? 5700
          : name === 'sponsorStore:markSigned'
            ? 300
            : 0
      void w.ask()
      await run(15_000, 100)
      expect((await w.account()).stage).toBe('deployed')
      expect(net.deploySends.map((s) => s.answer)).toEqual(['PENDING'])
      expect(net.grantSignatures).toBe(1)
    })

    it('keeps the previous storage shape for both reservations', async () => {
      const w = await world()
      void w.ask()
      await run(25_000, 100)
      const [call] = await w.calls()
      const [grant] = await w.grants()
      expect(call?.txHash).toBe(net.deploySends[0]!.hash)
      expect(grant?.txHash).toBe(net.grantSends[0]!.hash)
      expect(call).not.toHaveProperty('envelopeSequence')
      expect(grant).not.toHaveProperty('envelopeSequence')
    })

    it.each(['sequence read', 'claim reply'])(
      'an open account can retry promptly after a slow %s',
      async (slow) => {
        const w = await world()
        w.scheduled()
        for (
          let i = 0;
          i < 400 && (await w.account()).stage !== 'deployed';
          i++
        )
          await run(100, 50)
        expect((await w.account()).stage).toBe('deployed')
        let reads = 0
        if (slow === 'sequence read') {
          net.fate = (step, src) =>
            step === 'account' &&
            src === w.treasury.publicKey() &&
            ++reads === 2
              ? { delay: 16_000 }
              : undefined
        } else {
          net.fnDelay = (name) =>
            name === 'practiceStore:claimToSign' ? 16_000 : 0
        }
        void w.ask()
        await run(slow === 'sequence read' ? 13_000 : 20_000, 100)
        const [first] = await w.grants()
        expect(first?.status).toBe('failed')
        if (slow === 'claim reply')
          expect(first?.error).toBe('PRACTICE_CLAIM_EXPIRED')
        expect(first?.txHash).toBeUndefined()
        expect(net.grantSignatures).toBe(0)
        net.fate = null
        net.fnDelay = null
        void w.ask()
        await run(15_000, 100)
        expect((await w.grants()).map((g) => g.status)).toEqual([
          'failed',
          'sent',
        ])
        expect(net.grantSignatures).toBe(1)
        expect(net.grantSends).toHaveLength(1)
        expect(net.grants.size).toBe(1)
      }
    )

    it('a lost grant record never signs one reservation twice', async () => {
      const w = await world()
      net.lostRecord = true
      void w.ask()
      await run(35_000, 100)
      expect(net.lostRecord).toBe(false)
      expect(await w.grants()).toHaveLength(1)
      expect(net.grantSends).toHaveLength(1)
      expect(net.grants.size).toBe(1)
      expect(net.grantSignatures).toBe(1)
    })

    it.each(['ack', 'signed'] as const)(
      'interruption at %s keeps the envelope reserved through takeover and reconciliation',
      async (point) => {
        const w = await world()
        net.interrupt = point
        net.fnDelay = () => 0
        void w.ask()
        await run(35_000, 100)
        expect(net.interrupt).toBe('')
        const [reserved] = await w.grants()
        expect(reserved).toMatchObject({
          status: 'pending',
          txHash: expect.stringMatching(/^[a-f0-9]{64}$/),
          maxTime: expect.any(Number),
        })
        void w.ask()
        await w.crons()
        await run(5_000, 100)
        expect((await w.grants())[0]?.status).toBe('pending')
        await run(120_000, 500)
        await w.crons()
        await run(5_000, 100)
        expect(await w.grants()).toMatchObject([
          { status: 'failed', txHash: reserved!.txHash },
        ])
        expect(net.grantSignatures).toBe(point === 'signed' ? 1 : 0)
        expect(net.grantSends).toHaveLength(0)
        expect(net.grants.size).toBe(0)
      }
    )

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

    it('the node does not queue the deploy, and the ask was refused meanwhile: over at once, with no wait for a send that cannot come', async () => {
      const w = await world()
      await w.t.run((ctx) =>
        ctx.db.insert('practiceUnexplained', {
          eventId: 'e1',
          txHash: 'f'.repeat(64),
          event: 'gift_granted',
          funder: w.treasury.publicKey(),
          reader: w.contractId,
          amount: '1',
          ledger: 1,
          reason: 'no_record',
          seenAt: Date.now(),
        })
      )
      // Another transaction of the sponsor's, one that takes no turn.
      const src = w.sponsor.publicKey()
      net.queue.set(src, {
        hash: 'other',
        seq: (net.seq.get(src) ?? BigInt(1)) + BigInt(1),
        until: 0,
        xdr: '',
        apply: () => 'SUCCESS',
      })
      // The refusal comes while the attempt pauses before its next send.
      net.fnLate = (name) => (name === 'practiceStore:reserve' ? 1_000 : 0)
      void w.ask()
      for (let i = 0; i < 400 && !w.answers.length; i++) await run(20, 20)
      expect(w.answers[0]).toMatch(/^PRACTICE_NOT_READY/)
      const pauseEnds = net.deploySends[0]!.at + NOT_QUEUED_PAUSE_MS
      expect(pauseEnds - Date.now()).toBeGreaterThan(1_000)
      const line = () => w.t.run((ctx) => ctx.db.query('sendTurns').collect())
      await run(300, 20)
      expect(net.deploySends.map((s) => s.answer)).toEqual(['TRY_AGAIN_LATER'])
      // Its turn is free for the next person, and its retry is on its way.
      // The reason stays the node's: the next one starts half a ledger later.
      expect(await line()).toEqual([])
      expect(await w.account()).toMatchObject({
        stage: 'failed',
        error: 'DEPLOY_NOT_QUEUED',
        retrying: true,
        attempts: 1,
      })
      await run(60_000, 250)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 2,
      })
      expect(net.contracts.size).toBe(1)
    })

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

    it("signs nothing for the deploy after the ask's first wait: the late attempt is given back, and the scheduled run sends it at once", async () => {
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
      const answered = Date.now()
      let sentAt = 0
      for (let i = 0; i < 400 && !sentAt; i++) {
        await run(25, 25)
        if (net.deploySends.length) sentAt = Date.now()
      }
      // No retry delay: the given-back attempt is the scheduled run's first.
      expect(sentAt - answered).toBeLessThan(1_000)
      expect(stageNames()).toContain('deploy_given_back')
      await run(60_000)
      expect(net.deploySends).toHaveLength(1)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
      expect(net.contracts.size).toBe(1)
    })

    it('the run a new account scheduled is lost and no ask comes: the sweep deploys it past the lease, not under its own run', async () => {
      const w = await world()
      net.lose = (args) => Boolean(args.firstOnly) && net.lost === 0
      w.scheduled()
      await run(1_000)
      expect(net.lost).toBe(1)
      await run(10 * 60_000, 1_000)
      await w.crons()
      await run(60_000, 1_000)
      expect(net.deploySends).toHaveLength(0)
      expect(await w.account()).toMatchObject({ stage: 'pending' })
      await run(10 * 60_000, 1_000)
      await w.crons()
      await run(60_000)
      expect(net.deploySends).toHaveLength(1)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
    })

    it("the run a give-back scheduled is lost: the sweep deploys the account past the lease with one send, and the reader's next ask gets the gift", async () => {
      vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '1000')
      const w = await world()
      // The deploy's simulation is slow, inside the read bound, for the ask.
      net.fate = (step) =>
        step === 'simulate_deploy' && !w.answers.length
          ? { delay: 1_200 }
          : undefined
      // The run the give-back schedules is lost before its claim.
      net.lose = (args) =>
        Boolean(args.firstOnly) &&
        stageNames().includes('deploy_given_back') &&
        net.lost === 0
      // The creation run starts while the ask holds attempt 1.
      setTimeout(w.scheduled, 800)
      void w.ask()
      for (let i = 0; i < 200 && !w.answers.length; i++) await run(50)
      expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
      expect(stageNames()).toContain('deploy_claim_lost')
      expect(stageNames()).toContain('deploy_given_back')
      await run(1_000)
      expect(net.lost).toBe(1)
      expect(await w.account()).toMatchObject({
        stage: 'pending',
        attempts: 0,
        givenBack: true,
      })
      // An ask and a cron round before the lease: nothing deploys it.
      await run(5 * 60_000, 1_000)
      void w.ask()
      await run(5 * 60_000, 1_000)
      expect(w.answers[1]).toMatch(/^PRACTICE_PENDING/)
      await w.crons()
      await run(60_000, 1_000)
      expect(net.deploySends).toHaveLength(0)
      expect(await w.account()).toMatchObject({ stage: 'pending' })
      // The round past the lease restarts it.
      await run(10 * 60_000, 1_000)
      await w.crons()
      await run(60_000)
      expect(net.deploySends).toHaveLength(1)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
        givenBack: true,
      })
      expect(net.contracts.size).toBe(1)
      // The reader signs in again with the passkey: the session the first
      // ask came from is past its key window by now.
      const sessionId = await w.t.run(async (ctx) => {
        await ctx.db.patch(w.rowId, { lastUsedAt: Date.now() })
        const id = await ctx.db.insert('authSessions', {
          userId: w.userId,
          expirationTime: Date.now() + 864e5,
        })
        await bindFixtureSession(ctx, id)
        return id
      })
      let answer = ''
      void w.t
        .withIdentity({ subject: `${w.userId}|${sessionId}` })
        .action(api.practice.grantFirst, {
          devicePublicKey: DEVICE,
          extractable: false,
        })
        .then(
          () => void (answer = 'ALLOWED'),
          (e: Loose) => void (answer = String(e?.data?.code ?? e))
        )
      for (let i = 0; i < 400 && !answer; i++) await run(50)
      expect(answer).toBe('ALLOWED')
      await run(30_000)
      expect(net.grantSends).toHaveLength(1)
      expect(
        (await w.grants()).filter((g) => g.status !== 'failed')
      ).toHaveLength(1)
      expect(net.deploySends).toHaveLength(1)
    })
  }
)

/** An open alert: `reserve` refuses every grant while it is open. */
const openAlert = (w: Awaited<ReturnType<typeof world>>) =>
  w.t.run((ctx) =>
    ctx.db.insert('practiceUnexplained', {
      eventId: 'e1',
      txHash: 'f'.repeat(64),
      event: 'gift_granted',
      funder: w.treasury.publicKey(),
      reader: w.contractId,
      amount: '1',
      ledger: 1,
      reason: 'no_record',
      seenAt: Date.now(),
    })
  )
/** What the account's deploy cost: claims taken, deploy runs scheduled
 * (with the one a new account schedules), and the deploy's node calls. */
const deployCost = async (w: Awaited<ReturnType<typeof world>>) => ({
  claims: net.stages.filter((s) => s.stage === 'deploy_start').length,
  runs:
    1 +
    (await w.t.run(
      async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect()).filter(
          (f) => f.name.endsWith(':deploy')
        ).length
    )),
  nodeCalls: net.calls.filter(
    (c) =>
      c.src === w.sponsor.publicKey() ||
      c.step === 'instance' ||
      c.step.endsWith('deploy')
  ).length,
})

/** The gift's node calls (the treasury's reads and the latest ledger). */
const giftReads = (w: Awaited<ReturnType<typeof world>>) =>
  net.calls
    .filter((c) => c.src === w.treasury.publicKey() || c.step === 'latest')
    .map((c) => c.step)
    .sort()
/** How many asks were marked as their account's first. */
const firstAsks = (w: Awaited<ReturnType<typeof world>>) =>
  w.t.run(
    async (ctx) => (await ctx.db.query('practiceFirstAsks').collect()).length
  )

/** The stage lines' names, in order. */
const stageNames = () => net.stages.map((s) => s.stage)
/** The time (ms) of the first stage line `name`. */
const stageAt = (name: string) => net.stages.find((s) => s.stage === name)?.at

describe(
  'the first deploy, started by the ask before its reservation',
  { timeout: 120_000 },
  () => {
    it('a refusal at the reservation stops the deploy before it signs: nothing signed or paid by it, and the attempt given back opens the account at once', async () => {
      const w = await world()
      // An open alert: `reserve` refuses, after the deploy has started.
      await w.t.run((ctx) =>
        ctx.db.insert('practiceUnexplained', {
          eventId: 'e1',
          txHash: 'f'.repeat(64),
          event: 'gift_granted',
          funder: w.treasury.publicKey(),
          reader: w.contractId,
          amount: '1',
          ledger: 1,
          reason: 'no_record',
          seenAt: Date.now(),
        })
      )
      // The deploy's reads are slow, so the refusal comes before it signs.
      net.fate = (step) =>
        step === 'simulate_deploy' ? { delay: 1_000 } : undefined
      void w.ask()
      for (let i = 0; i < 400 && !w.answers.length; i++) await run(20, 20)
      expect(w.answers[0]).toMatch(/^PRACTICE_NOT_READY/)
      // Started before the reservation's refusal: its claim, then stopped.
      expect(stageNames()).toContain('deploy_start')
      expect(stageNames()).not.toContain('grant_reserved')
      expect(stageNames()).not.toContain('deploy_signed')
      // The gift read only its three reads, asked beside the reservation as
      // the account's first ask; the deploy read at most its four reads.
      const reads = net.calls.map((c) => c.step)
      expect(
        net.calls
          .filter(
            (c) => c.src === w.treasury.publicKey() || c.step === 'latest'
          )
          .map((c) => c.step)
          .sort()
      ).toEqual(['account', 'entry', 'latest'])
      expect(reads.length).toBeLessThanOrEqual(7)
      // Nothing signed or paid by the stopped attempt: it is given back, and
      // the scheduled run takes the first attempt at once (its simulation
      // still takes 1 s), with no retry delay.
      expect(net.deploySends).toEqual([])
      expect(net.fees.size).toBe(0)
      expect(stageNames()).toContain('deploy_given_back')
      const answered = Date.now()
      let sentAt = 0
      for (let i = 0; i < 400 && !sentAt; i++) {
        await run(25, 25)
        if (net.deploySends.length) sentAt = Date.now()
      }
      expect(sentAt).toBeGreaterThan(0)
      expect(sentAt - answered).toBeLessThan(2_000)
      await run(60_000, 250)
      expect(net.deploySends).toHaveLength(1)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
      expect(net.grants.size).toBe(0)
    })

    it.each([
      [
        'signed out',
        async (w: Awaited<ReturnType<typeof world>>) => {
          await w.t
            .action(api.practice.grantFirst, {
              devicePublicKey: DEVICE,
              extractable: false,
            })
            .then(
              () => 'ALLOWED',
              (e: Loose) => String(e?.data?.code ?? e)
            )
            .then((code) => void w.answers.push(code))
        },
        'NOT_SIGNED_IN',
      ],
      [
        'from an account that also signs in another way',
        async (w: Awaited<ReturnType<typeof world>>) => {
          await w.t.run((ctx) =>
            ctx.db.insert('authAccounts', {
              userId: w.userId,
              provider: 'password',
              providerAccountId: 'r1@example.com',
            })
          )
          void w.ask()
        },
        'PRACTICE_NOT_PASSKEY',
      ],
      [
        'from a session the passkey did not make',
        async (w: Awaited<ReturnType<typeof world>>) => {
          await w.t.run((ctx) =>
            ctx.db.patch(w.rowId, { lastUsedAt: Date.now() + 60_000 })
          )
          void w.ask()
        },
        'SIGN_IN_AGAIN',
      ],
      [
        'for an account made more than ten minutes ago',
        async (w: Awaited<ReturnType<typeof world>>) => {
          await w.t.run((ctx) =>
            ctx.db.patch(w.rowId, { createdAt: Date.now() - 11 * 60_000 })
          )
          void w.ask()
        },
        'PRACTICE_ACCOUNT_WAITING',
      ],
    ])('an ask %s starts no deploy', async (_name, asks, code) => {
      const w = await world()
      await asks(w)
      for (let i = 0; i < 400 && !w.answers.length; i++) await run(20, 20)
      expect(w.answers[0]).toMatch(new RegExp('^' + code))
      await run(1_000)
      expect(stageNames()).not.toContain('deploy_start')
      expect(net.calls).toEqual([])
      expect(await w.account()).toMatchObject({
        stage: 'pending',
        attempts: 0,
      })
    })

    it.each([
      ['the same browser asks again', DEVICE, 'PRACTICE_PENDING'],
      ['another browser asks', 'cd'.repeat(32), 'PRACTICE_ALREADY_STARTED'],
    ])(
      'a first grant asked before, and %s: no deploy starts',
      async (_name, device, code) => {
        const w = await world()
        // The first ask is held at its deploy wait; its own deploy start
        // is put back as not attempted, so only the replay rule decides.
        net.fate = (step) =>
          step === 'simulate_deploy' ? { delay: 5_000 } : undefined
        void w.ask()
        await run(500, 20)
        expect((await w.grants()).length).toBe(1)
        await w.t.run(async (ctx) => {
          const row = (await ctx.db.get(w.rowId))!
          await ctx.db.patch(w.rowId, {
            account: { ...row.account!, stage: 'pending', attempts: 0 },
          })
        })
        const starts = startsSince(0).length
        void w.ask(device)
        for (let i = 0; i < 400 && w.answers.length < 1; i++) await run(20, 20)
        expect(w.answers[0]).toMatch(new RegExp('^' + code))
        expect(startsSince(0)).toHaveLength(starts)
      }
    )

    it('the scheduled run that finds the attempt taken writes its line, at its own start', async () => {
      const w = await world()
      const t0 = Date.now()
      setTimeout(w.scheduled, 1900)
      void w.ask()
      await run(10_000, 50)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      const lost = net.stages.filter((s) => s.stage === 'deploy_claim_lost')
      expect(lost).toHaveLength(1)
      expect(lost[0]!.at - t0).toBeGreaterThanOrEqual(1_900)
      expect(lost[0]!.at - t0).toBeLessThan(2_100)
      expect(startsSince(t0)).toHaveLength(1)
    })

    it("the gift ask's line and a scheduled run's deploy line say whether the call was its process's first; the ask's own deploy says nothing", async () => {
      const w = await world()
      void w.ask()
      await run(10_000, 50)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      const line = (s: string) => net.stages.find((x) => x.stage === s)!
      expect(typeof line('grant_entered').fresh).toBe('boolean')
      // The ask ran this deploy itself: no line of its own process.
      expect(line('deploy_start')).not.toHaveProperty('fresh')
      const other = await world()
      other.scheduled()
      await run(10_000, 50)
      expect(typeof line('deploy_start').fresh).toBe('boolean')
    })

    it('a deploy whose signature cannot be recorded is not sent, and the gift is not signed for it', async () => {
      const w = await world()
      net.fate = (step) =>
        step === 'simulate_deploy' ? { delay: 500 } : undefined
      void w.ask()
      await run(200, 10)
      // The sponsor's record of the deploy is closed while it simulates (as
      // the reconciler closes one): its signature cannot be recorded.
      await w.t.run(async (ctx) => {
        for (const row of await ctx.db.query('sponsoredCalls').collect())
          if (row.call === 'deploy')
            await ctx.db.patch(row._id, { status: 'failed' })
      })
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(10, 10)
      expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
      expect(net.deploySends).toEqual([])
      expect(net.grantSends).toEqual([])
    })

    it("the gift waits for the deploy's signature and is signed after it with no poll: at every point of the poll's interval", async () => {
      const gaps: number[] = []
      for (let k = 0; k < 10; k++) {
        const w = await world(60 + k)
        // The deploy signs after the gift is ready to sign; its signature's
        // phase moves by 10 ms each time.
        net.fate = (step) =>
          step === 'simulate_deploy'
            ? { delay: 900 + k * 10 }
            : step === 'account'
              ? { delay: 5 }
              : { delay: 20 }
        void w.ask()
        for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
        expect(w.answers[0]).toMatch(/^ALLOWED/)
        const signed = stageAt('deploy_signed')!
        const simulated = stageAt('grant_simulated')!
        expect(simulated).toBeLessThan(signed)
        gaps.push(stageAt('grant_signed')! - signed)
        vi.useRealTimers()
      }
      // One step of this clock (5 ms): no read of the deploy, no poll.
      expect(Math.max(...gaps)).toBeLessThanOrEqual(10)
    })

    it('a deploy signed before the gift is ready: the gift waits for nothing, and is signed one read after its simulation', async () => {
      const w = await world()
      // The gift's reads are slow: the deploy is signed first.
      net.fate = (step, src) =>
        src === w.treasury.publicKey() || step === 'latest'
          ? { delay: 800 }
          : { delay: 20 }
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      expect(stageAt('deploy_signed')!).toBeLessThan(
        stageAt('grant_simulated')!
      )
      // The treasury's sequence number, read again before signing (800 ms).
      expect(
        stageAt('grant_signed')! - stageAt('grant_simulated')!
      ).toBeLessThanOrEqual(810)
    })

    it.each([
      ['30 at once', 30, 0],
      ['200 one after another', 200, 50],
    ])(
      'refused asks, %s: one give-back at most, and the deploy costs what one refused ask costs',
      async (_name, n, gap) => {
        const w = await world()
        await openAlert(w)
        setTimeout(w.scheduled, 1900)
        if (gap === 0) for (let k = 0; k < n; k++) void w.ask()
        else
          void (async () => {
            for (let k = 0; k < n; k++) {
              await w.ask()
              await new Promise((r) => setTimeout(r, gap))
            }
          })()
        for (let i = 0; i < 4000 && w.answers.length < n; i++) await run(50, 50)
        await run(30_000, 250)
        expect(w.answers).toHaveLength(n)
        expect(new Set(w.answers.map((a) => a.split(' ')[0]))).toEqual(
          new Set(['PRACTICE_NOT_READY'])
        )
        expect(
          net.stages.filter((s) => s.stage === 'deploy_given_back').length
        ).toBeLessThanOrEqual(1)
        // One refused ask: its claim and the scheduled run's, two runs, and
        // the deploy's reads (base: 2 claims, 2 runs, 6 node calls).
        const cost = await deployCost(w)
        expect(cost.claims).toBeLessThanOrEqual(2)
        expect(cost.runs).toBeLessThanOrEqual(3)
        expect(cost.nodeCalls).toBeLessThanOrEqual(8)
        // The gift's reads: the first ask's three, beside its reservation,
        // and none for any other ask (base: none at all).
        expect(giftReads(w)).toEqual(['account', 'entry', 'latest'])
        expect(await firstAsks(w)).toBe(1)
        expect(net.deploySends).toHaveLength(1)
        expect(await w.account()).toMatchObject({
          stage: 'deployed',
          attempts: 1,
        })
      }
    )

    it('an account given back once is claimed by no request again', async () => {
      const w = await world()
      await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: w.rowId,
        firstOnly: true,
        inline: true,
      })
      expect(
        await w.t.mutation(internal.passkeyAccountStore.giveBackInline, {
          rowId: w.rowId,
          contractId: w.contractId,
        })
      ).toBe(true)
      expect(await w.account()).toMatchObject({
        stage: 'pending',
        attempts: 0,
        givenBack: true,
      })
      // No request starts its deploy, and none claims it.
      expect(
        await w.t.query(internal.practiceStore.firstGrantDeployRow, {
          userId: w.userId,
          sessionId: w.sessionId,
          passphrase: 'Test SDF Network ; September 2015',
          now: Date.now(),
        })
      ).toBeNull()
      expect(
        await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
          rowId: w.rowId,
          firstOnly: true,
          inline: true,
        })
      ).toBeNull()
      // The scheduled run claims it as usual.
      expect(
        await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
          rowId: w.rowId,
          firstOnly: true,
        })
      ).toMatchObject({ attempts: 1 })
    })

    it("the claim's check ran while the stopped run lived on: nothing is given back, and one run alone signs and sends", async () => {
      const w = await world()
      net.fate = (step) => ({
        delay: step === 'instance' || step.endsWith('deploy') ? 800 : 30,
      })
      // The takeover the check schedules starts 1 s later (a cold start).
      net.takeoverCold = 1_000
      // The ask's claim; its run is stopped but lives on past its check.
      await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: w.rowId,
        firstOnly: true,
        inline: true,
      })
      await run(120_200, 100)
      // The check ran and scheduled its takeover, which has not claimed
      // yet; the run now ends, stopped and unsigned.
      expect(await w.account()).toMatchObject({
        stage: 'deploying',
        attempts: 1,
      })
      const given = await w.t.mutation(
        internal.passkeyAccountStore.giveBackInline,
        { rowId: w.rowId, contractId: w.contractId }
      )
      await run(120_000, 250)
      // One run signed and sent: the takeover's.
      expect(net.deploySends).toHaveLength(1)
      expect(await w.calls()).toHaveLength(1)
      expect(given).toBe(false)
      expect(net.contracts.size).toBe(1)
      expect((await w.account()).stage).toBe('deployed')
    })

    it('a failure no retry can fix, while the ask stops: recorded at once, never given back', async () => {
      const w = await world()
      // A setting is missing, and the ask stops while its claim is taken.
      vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', '')
      const stops: AbortController[] = []
      const Real = globalThis.AbortController
      vi.stubGlobal(
        'AbortController',
        class extends Real {
          constructor() {
            super()
            stops.push(this)
          }
        }
      )
      net.onClaim = () => {
        net.onClaim = null
        for (const c of stops) c.abort()
      }
      void w.ask()
      await run(10_000, 100)
      expect(stageNames()).not.toContain('deploy_given_back')
      expect(await w.account()).toMatchObject({
        stage: 'failed',
        attempts: 1,
      })
      expect(net.deploySends).toHaveLength(0)
    })

    it.each([100, 300, 600])(
      'parallel asks: ask A claims the deploy, ask B reserves, A is refused %i ms later: the attempt given back is sent at once, and B answers allowed',
      async (stopAfter) => {
        const w = await world()
        // Ask A's claim; B, asking beside it, finds the attempt taken and
        // starts no deploy of its own.
        expect(
          await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
            rowId: w.rowId,
            firstOnly: true,
            inline: true,
          })
        ).toMatchObject({ attempts: 1 })
        setTimeout(w.scheduled, 1900)
        void w.ask()
        await run(stopAfter, 10)
        expect(await w.grants()).toHaveLength(1)
        expect(net.grantSends).toEqual([])
        // A is refused before it signs: what its stopped attempt does.
        expect(
          await w.t.mutation(internal.passkeyAccountStore.giveBackInline, {
            rowId: w.rowId,
            contractId: w.contractId,
          })
        ).toBe(true)
        expect(await w.account()).toMatchObject({
          stage: 'pending',
          attempts: 0,
        })
        for (let i = 0; i < 1500 && !w.answers.length; i++) await run(10, 10)
        expect(w.answers[0]).toMatch(/^ALLOWED/)
        // The base answers in about 3.2 s with no claim before it.
        expect(answeredIn(w.answers)).toBeLessThan(4.5)
        // The claim's check was cancelled with the attempt it watched.
        await run(150_000, 250)
        expect(net.deploySends).toHaveLength(1)
        expect(net.grants.size).toBe(1)
        expect(await w.account()).toMatchObject({
          stage: 'deployed',
          attempts: 1,
        })
        expect(net.contracts.size).toBe(1)
      }
    )

    it("an attempt given back takes its claim's check with it: the check never takes over the next first attempt", async () => {
      const w = await world()
      await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
        rowId: w.rowId,
        firstOnly: true,
        inline: true,
      })
      expect(
        await w.t.mutation(internal.passkeyAccountStore.giveBackInline, {
          rowId: w.rowId,
          contractId: w.contractId,
        })
      ).toBe(true)
      // The next first attempt, claimed by a run that then stops and
      // records nothing: the run the give-back scheduled finds it taken.
      expect(
        await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
          rowId: w.rowId,
          firstOnly: true,
        })
      ).toMatchObject({ attempts: 1 })
      await run(130_000, 250)
      expect(net.deploySends).toHaveLength(0)
      expect(await w.account()).toMatchObject({
        stage: 'deploying',
        attempts: 1,
      })
      const checks = await w.t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter((f) => f.name.endsWith(':checkInlineDeploy'))
          .map((f) => f.state.kind)
      )
      expect(checks).toEqual(['canceled'])
    })

    it('an attempt is given back only while it is the first, holds the row, waits for nothing, and signed nothing', async () => {
      const w = await world()
      const giveBack = () =>
        w.t.mutation(internal.passkeyAccountStore.giveBackInline, {
          rowId: w.rowId,
          contractId: w.contractId,
        })
      const claim = () =>
        w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
          rowId: w.rowId,
          firstOnly: true,
          inline: true,
        })
      // Not claimed.
      expect(await giveBack()).toBe(false)
      await claim()
      // Another address: the row is not held at it.
      expect(
        await w.t.mutation(internal.passkeyAccountStore.giveBackInline, {
          rowId: w.rowId,
          contractId: 'C'.padEnd(56, 'A'),
        })
      ).toBe(false)
      // Waiting for a deploy of its own that can still land.
      const account = await w.account()
      await w.t.run((ctx) =>
        ctx.db.patch(w.rowId, {
          account: { ...account, waitingUntil: Date.now() + 60_000 },
        })
      )
      expect(await giveBack()).toBe(false)
      await w.t.run((ctx) => ctx.db.patch(w.rowId, { account }))
      // A deploy of ours to this address was signed.
      const now = Date.now()
      const signedId = await w.t.run((ctx) =>
        ctx.db.insert('sponsoredCalls', {
          requestId: 'r1',
          reader: w.contractId,
          call: 'deploy',
          amount: '0',
          key: null,
          keyId: null,
          status: 'pending',
          entries: [],
          maxExpiration: 0,
          feeStroops: '0',
          txHash: 'a'.repeat(64),
          day: new Date(now).toISOString().slice(0, 10),
          expiresAt: now + 60_000,
          createdAt: now,
          updatedAt: now,
        })
      )
      expect(await giveBack()).toBe(false)
      expect(await w.account()).toMatchObject({
        stage: 'deploying',
        attempts: 1,
      })
      // A deploy of ours reserved and never signed: given back.
      await w.t.run(async (ctx) => {
        const { txHash, ...rest } = (await ctx.db.get(signedId))!
        void txHash
        await ctx.db.replace(signedId, { ...rest, status: 'failed' })
      })
      expect(await giveBack()).toBe(true)
      // A later attempt: never given back.
      await w.t.run(async (ctx) => {
        for (const f of await ctx.db.system
          .query('_scheduled_functions')
          .collect())
          if (f.state.kind === 'pending') await ctx.scheduler.cancel(f._id)
      })
      await w.t.run((ctx) =>
        ctx.db.patch(w.rowId, {
          account: { ...account, stage: 'pending', attempts: 1 },
        })
      )
      expect(
        await w.t.mutation(internal.passkeyAccountStore.claimDeploy, {
          rowId: w.rowId,
        })
      ).toMatchObject({ attempts: 2 })
      expect(
        await w.t.mutation(internal.passkeyAccountStore.giveBackInline, {
          rowId: w.rowId,
          contractId: w.contractId,
        })
      ).toBe(false)
    })

    it("the deploy may be signed for as long as the gift waits for it: a reservation later than the ask's start moves the deploy's bound", async () => {
      // The ask's own first wait is 1 s; the gift's, from its reservation,
      // ends 2 s later (as when the reservation comes late).
      const w = await world()
      net.waits = [1_000, 3_000]
      // The deploy is ready to sign 1.5 s after the ask: past the ask's
      // own bound, inside the gift's wait.
      net.fate = (step) =>
        step === 'simulate_deploy' ? { delay: 1_500 } : undefined
      setTimeout(w.scheduled, 1900)
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(10, 10)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      expect(stageNames()).not.toContain('deploy_given_back')
      expect(stageAt('deploy_signed')!).toBeLessThan(stageAt('grant_signed')!)
      await run(60_000, 250)
      expect(net.deploySends).toHaveLength(1)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 1,
      })
    })

    it('the gift waits for its own account only: a signed deploy of another address reads on until the deadline', async () => {
      await world()
      const practice = (await modules[
        '../../convex/practice.ts'
      ]!()) as typeof import('../../convex/practice')
      const reader = 'C'.padEnd(56, 'B')
      let reads = 0
      const ctx = {
        runQuery: async () => {
          reads++
          return {
            gone: false,
            failed: false,
            feeOverCap: false,
            deployed: false,
            deploySent: false,
          }
        },
      } as never
      const wait = (signed: string) => {
        const stop = new AbortController()
        const deadline = Date.now() + 1_000
        const result = practice
          .waitForDeploySend(ctx, 'g' as never, deadline, {
            reader,
            signed: Promise.resolve(signed),
            stop: stop.signal,
          })
          .then(
            (waited) => ({ waited }),
            (error: unknown) => ({ error })
          )
        return result
      }
      // Another address signed: the gift reads until its deadline, and
      // signs nothing.
      const other = wait('C'.padEnd(56, 'D'))
      await run(1_200, 10)
      const o = await other
      expect('error' in o && o.error).toBeInstanceOf(practice.DeployNotSent)
      // One read per poll (100 ms), no faster.
      expect(reads).toBeGreaterThanOrEqual(9)
      expect(reads).toBeLessThanOrEqual(12)
      // Its own address signed: no read, no wait.
      reads = 0
      expect(await wait(reader)).toEqual({ waited: false })
      expect(reads).toBe(0)
    })
  }
)

describe(
  "the gift's reads beside the reservation, for a new account's first ask only",
  { timeout: 120_000 },
  () => {
    const mark = (w: Awaited<ReturnType<typeof world>>) =>
      w.as.mutation(internal.practiceStore.markFirstAsk, {
        passphrase: PASS,
        now: Date.now(),
      })

    it('the mark: once per account, for its passkey session, whoever runs the deploy', async () => {
      const w = await world()
      // Signed out: never marked.
      expect(
        await w.t.mutation(internal.practiceStore.markFirstAsk, {
          passphrase: PASS,
          now: Date.now(),
        })
      ).toBe('no')
      // The scheduled run took the deploy: the mark does not look at it.
      const held = await w.account()
      await w.t.run((ctx) =>
        ctx.db.patch(w.rowId, {
          account: { ...held, stage: 'deploying', attempts: 1 },
        } as never)
      )
      const marks = await Promise.all([mark(w), mark(w), mark(w)])
      expect(marks.filter((m) => m === 'first')).toHaveLength(1)
      expect(await mark(w)).toBe('no')
      expect(await firstAsks(w)).toBe(1)
    })

    it('the mark: not for an account made over ten minutes ago, a session its passkey did not make, or one whose first grant was asked', async () => {
      const w = await world()
      const fresh = () =>
        w.t.run(async (ctx) => {
          for (const r of await ctx.db.query('practiceFirstAsks').collect())
            await ctx.db.delete(r._id)
        })
      // A session older than the passkey's last use.
      await w.t.run((ctx) =>
        ctx.db.patch(w.rowId, { lastUsedAt: Date.now() + 1000 } as never)
      )
      expect(await mark(w)).toBe('no')
      await w.t.run(async (ctx) => {
        const made = (await ctx.db.get(w.sessionId))!._creationTime
        await ctx.db.patch(w.rowId, { lastUsedAt: made } as never)
      })
      expect(await mark(w)).toBe('first')
      // A first grant asked before (the mark itself cleared).
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      await fresh()
      expect(await mark(w)).toBe('no')
      // Made over ten minutes ago, with no grant. (The ask deployed the
      // account: its first ask now reads no account early.)
      await w.t.run(async (ctx) => {
        for (const g of await ctx.db.query('practiceGrants').collect())
          await ctx.db.delete(g._id)
      })
      expect(await mark(w)).toBe('first_deployed')
      await fresh()
      await run(10 * 60_000 + 1000, 60_000)
      expect(await mark(w)).toBe('no')
    })

    it('the first ask reads the treasury before its reservation answers, also when the scheduled run took the deploy, and the send reads none of it again', async () => {
      const w = await world()
      w.scheduled()
      for (let i = 0; i < 100 && !stageNames().includes('deploy_start'); i++)
        await run(5, 5)
      expect(stageNames()).toContain('deploy_start')
      const before = net.calls.length
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      // The deploy was the scheduled run's: the ask claimed nothing.
      expect(net.stages.filter((x) => x.stage === 'deploy_start')).toHaveLength(
        1
      )
      const asked = net.calls.slice(before, net.reservedAt[0])
      const treasury = w.treasury.publicKey()
      expect(
        asked
          .filter((c) => c.src === treasury)
          .map((c) => c.step)
          .sort()
      ).toEqual(['account', 'entry'])
      expect(asked.map((c) => c.step)).toContain('latest')
      // The entry and the ledger are read once; the account again only
      // right before signing (`beforeSign`), as without the early reads.
      const gift = giftReads(w)
      expect(gift.filter((x) => x === 'entry')).toHaveLength(1)
      expect(gift.filter((x) => x === 'latest')).toHaveLength(1)
      expect(gift.filter((x) => x === 'account')).toHaveLength(2)
      expect(await firstAsks(w)).toBe(1)
    })

    it.each([
      ['a healthy node', false, ['latest']],
      ['a node behind the network', true, ['latest', 'latest_full']],
    ])(
      "%s: the key's life counts from the node's latest ledger",
      async (_case, behind, reads) => {
        const w = await world()
        net.behind = behind
        void w.ask()
        for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
        expect(w.answers[0]).toMatch(/^ALLOWED/)
        expect(
          net.calls
            .map((c) => c.step)
            .filter((step) => step.startsWith('latest'))
        ).toEqual(reads)
        const [row] = (await w.grants()) as Loose[]
        // Read before the first ledger closes in this world: ledger 1000.
        expect(row.validUntil).toBe(1000 + practiceConfig().keyDays * 17_280)
      }
    )

    it("a node that refuses its health late, then never gives the ledger: each ledger read ends at one request's limit, and the gift still lands once", async () => {
      const w = await world()
      net.behind = true
      net.fate = (step) =>
        step === 'latest'
          ? { delay: 1000 }
          : step === 'latest_full'
            ? { hang: true }
            : undefined
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
      const at = (name: string) => net.stages.find((x) => x.stage === name)!.at
      const asked = net.calls.filter((c) => c.step === 'latest')
      // The read beside the reservation, then the send's own: 1.5 s each.
      expect([
        at('grant_early_read') - asked[0]!.at,
        at('grant_read') - asked[1]!.at,
      ]).toEqual([1500, 1500])
      expect(net.grantSends).toHaveLength(0)
      // The node catches up: a later check sends the gift, once.
      net.behind = false
      net.fate = null
      for (let i = 0; i < 2000 && !net.grantSends.length; i++)
        await run(100, 50)
      await run(30_000, 50)
      expect(net.grantSends.map((x) => x.answer)).toEqual(['PENDING'])
    })

    it('a first ask whose account was deployed before its reservation claims the grant and refreshes its sequence before signing', async () => {
      const w = await world()
      w.scheduled()
      for (let i = 0; i < 400 && (await w.account()).stage !== 'deployed'; i++)
        await run(50, 50)
      expect((await w.account()).stage).toBe('deployed')
      // Another treasury transaction lands while the reservation answers:
      // the early read's sequence number is old by then.
      const treasury = w.treasury.publicKey()
      net.onReserved = () =>
        void net.seq.set(
          treasury,
          (net.seq.get(treasury) ?? BigInt(1)) + BigInt(1)
        )
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      expect(net.grantSends.map((x) => x.answer)).toEqual(['PENDING'])
      // Its entry and ledger came from the early reads. The mark saw the
      // account deployed, so the treasury's account was not read early: the
      // send reads it to simulate and again after the claim.
      const gift = giftReads(w)
      expect(gift.filter((x) => x === 'entry')).toHaveLength(1)
      expect(gift.filter((x) => x === 'latest')).toHaveLength(1)
      expect(gift.filter((x) => x === 'account')).toHaveLength(2)
      expect((await w.grants())[0]).toMatchObject({
        signClaim: expect.any(String),
        txHash: net.grantSends[0]!.hash,
      })
      expect(net.seq.get(treasury)).toBe(BigInt(3))
      expect(net.grantSignatures).toBe(1)
      const asked = net.calls.slice(0, net.reservedAt[0])
      expect(
        asked.filter((c) => c.src === treasury).map((c) => c.step)
      ).toEqual(['entry'])
      expect(stageNames()).toContain('grant_marked')
      expect(await firstAsks(w)).toBe(1)
    })

    it('a mark that answers after the send starts: the send reads at once and never waits for it', async () => {
      const w = await world()
      // The mark is slow (a hosted retry, say); the reservation is not.
      net.fnDelay = (name) => (name === 'practiceStore:markFirstAsk' ? 200 : 0)
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      const at = (s: string) => net.stages.find((x) => x.stage === s)?.at
      const start = at('grant_send_start')!
      // Given up at the send's start; the send's reads are its own, asked at
      // once, as without the early reads.
      expect(at('grant_early_given_up')).toBe(start)
      expect(at('grant_read')! - start).toBe(60)
      const marked = net.fnDone.find(
        (x) => x.name === 'practiceStore:markFirstAsk'
      )!.at
      // The mark answers `first` while the send is under way, before the
      // gift is sent: no early read is asked then, nor after.
      expect(stageNames()).toContain('grant_marked')
      expect(marked).toBeGreaterThan(start)
      expect(marked).toBeLessThan(at('grant_submitted')!)
      await run(10_000, 50)
      const gift = giftReads(w)
      expect(gift.filter((x) => x === 'entry')).toHaveLength(1)
      expect(gift.filter((x) => x === 'latest')).toHaveLength(1)
      expect(stageNames()).not.toContain('grant_early_read')
      expect(net.grantSends).toHaveLength(1)
    })

    it('with hosted latencies, the early reads end before the send needs them, and the send waits only for what is left', async () => {
      // Walk-like latencies: a query 40 ms, a mutation 120 ms, the
      // reservation 250 ms, and each of the gift's node reads 450 ms.
      const timeline = async (first: boolean) => {
        const w = await world()
        if (!first)
          // The account's first ask was marked already: no early reads.
          await w.as.mutation(internal.practiceStore.markFirstAsk, {
            passphrase: PASS,
            now: Date.now(),
          })
        net.fnDelay = (name, kind) =>
          name === 'practiceStore:reserve'
            ? 250
            : kind === 'mutation'
              ? 120
              : 40
        const treasury = w.treasury.publicKey()
        net.fate = (step, src) =>
          src === treasury || step === 'latest' ? { delay: 450 } : undefined
        const t0 = Date.now()
        void w.ask()
        for (let i = 0; i < 3000 && !w.answers.length; i++) await run(5, 5)
        expect(w.answers[0]).toMatch(/^ALLOWED/)
        const at = (s: string) => {
          const x = net.stages.find((y) => y.stage === s)?.at
          return x === undefined ? undefined : x - t0
        }
        return {
          marked: at('grant_marked'),
          reserved: at('grant_reserved')!,
          earlyRead: at('grant_early_read'),
          sendStart: at('grant_send_start')!,
          read: at('grant_read')!,
        }
      }
      const head = await timeline(true)
      const without = await timeline(false)
      // One 40 ms live-caller query precedes reservation. It runs alongside
      // the mark. The early reads still finish at 570 ms, with no extra
      // delay to that path. The control without early reads pays the 40 ms.
      expect(head.marked).toBe(120)
      expect(head.reserved).toBe(290)
      expect(head.sendStart).toBe(290)
      expect(head.earlyRead).toBe(570)
      expect(head.read).toBe(570)
      expect(without.read).toBe(740)
      expect(head.marked).toBeDefined()
      expect(head.earlyRead).toBeDefined()
      // The send's reads are the early ones: the send waits only for the
      // part of them the reservation did not cover.
      expect(head.read).toBe(head.earlyRead)
      expect(head.read - head.sendStart).toBe(
        450 - (head.sendStart - head.marked!)
      )
      // Without the early reads the send waits for all of them.
      expect(without.read - without.sendStart).toBe(450)
      expect(without.earlyRead).toBeUndefined()
    })

    it('an early read that failed is asked again at the send, once', async () => {
      const w = await world()
      let failed = false
      net.fate = (step, src) => {
        if (!failed && step === 'entry' && src === w.treasury.publicKey()) {
          failed = true
          return { throws: true }
        }
        return undefined
      }
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      expect(giftReads(w).filter((x) => x === 'entry')).toHaveLength(2)
      expect(net.grantSends).toHaveLength(1)
    })

    it('an ask refused for its key, or asked signed out, takes no mark and reads nothing', async () => {
      const w = await world()
      await expect(
        w.as.action(api.practice.grantFirst, {
          devicePublicKey: DEVICE,
          extractable: true,
        })
      ).rejects.toMatchObject({ data: { code: 'TAB_KEY_UNPROTECTED' } })
      await expect(
        w.t.action(api.practice.grantFirst, {
          devicePublicKey: DEVICE,
          extractable: false,
        })
      ).rejects.toMatchObject({ data: { code: 'NOT_SIGNED_IN' } })
      await run(2000, 50)
      expect(await firstAsks(w)).toBe(0)
      expect(giftReads(w)).toEqual([])
      // The account's first ask is still to come.
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      expect(await firstAsks(w)).toBe(1)
    })

    it('a signed-out caller is answered only once its mark has answered', async () => {
      const w = await world()
      net.fnDelay = (name) => (name === 'practiceStore:markFirstAsk' ? 800 : 0)
      const t0 = Date.now()
      let answeredAt = 0
      const refused = w.t
        .action(api.practice.grantFirst, {
          devicePublicKey: DEVICE,
          extractable: false,
        })
        .catch((e: unknown) => {
          answeredAt = Date.now()
          return e
        })
      for (let i = 0; i < 400 && !answeredAt; i++) await run(5, 5)
      expect(await refused).toMatchObject({ data: { code: 'NOT_SIGNED_IN' } })
      const marked = net.fnDone.find(
        (x) => x.name === 'practiceStore:markFirstAsk'
      )
      expect(marked).toBeDefined()
      expect(answeredAt).toBeGreaterThanOrEqual(marked!.at)
      expect(answeredAt - t0).toBeGreaterThanOrEqual(800)
      expect(await firstAsks(w)).toBe(0)
    })

    it.each([
      ['a repeated ask, still pending', 'PRACTICE_PENDING'],
      ['a repeated ask, its gift sent', 'ALLOWED'],
      ['no current price', 'PRACTICE_PRICE_UNAVAILABLE'],
      ['a refusal at the reservation', 'PRACTICE_NOT_READY'],
    ])(
      "%s: the answer comes only once the ask's mark has answered",
      async (name, answer) => {
        const w = await world()
        if (answer === 'ALLOWED') {
          void w.ask()
          for (let i = 0; i < 3000 && !w.answers.length; i++) await run(5, 5)
          expect(w.answers[0]).toMatch(/^ALLOWED/)
        }
        if (answer === 'PRACTICE_PENDING') {
          // Its deploy never signs: the gift waits for it.
          net.fate = (step) =>
            step === 'simulate_deploy' ? { hang: true } : undefined
          void w.ask()
          for (let i = 0; i < 3000 && !w.answers.length; i++) await run(5, 5)
          expect(w.answers[0]).toMatch(/^PRACTICE_PENDING/)
          expect((await w.grants())[0]!.status).toBe('pending')
        }
        if (answer === 'PRACTICE_PRICE_UNAVAILABLE')
          await w.t.run(async (ctx) => {
            for (const r of await ctx.db.query('xlmPriceCache').collect())
              await ctx.db.delete(r._id)
          })
        if (answer === 'PRACTICE_NOT_READY') await openAlert(w)
        w.answers.length = 0
        net.fnDone = []
        // The mark's answer is late (a hosted retry, say); nothing else is.
        net.fnDelay = (fn) => (fn === 'practiceStore:markFirstAsk' ? 900 : 0)
        const asked = Date.now()
        void w.ask()
        for (let i = 0; i < 3000 && !w.answers.length; i++) await run(5, 5)
        const at = (fn: string) => net.fnDone.find((x) => x.name === fn)?.at
        expect({ name, answer: w.answers[0]?.split(' ')[0] }).toEqual({
          name,
          answer,
        })
        expect(at('practiceStore:markFirstAsk')! - asked).toBe(900)
        // The wait has its bound: no answer is held past it.
        expect(Date.now() - asked).toBeLessThan(2500)
      }
    )

    it('an ask that is not the first asks no read before its reservation', async () => {
      const w = await world()
      void w.ask()
      for (let i = 0; i < 1500 && !w.answers.length; i++) await run(5, 5)
      expect(w.answers[0]).toMatch(/^ALLOWED/)
      // The same browser asks again: the same grant, and no gift read.
      const reads = giftReads(w).length
      void w.ask()
      for (let i = 0; i < 1500 && w.answers.length < 2; i++) await run(5, 5)
      expect(w.answers[1]).toMatch(/^ALLOWED/)
      expect(giftReads(w)).toHaveLength(reads)
      expect(await firstAsks(w)).toBe(1)
    })
  }
)

describe(
  "the gift's checks and its simulation side by side, then its claim",
  { timeout: 120_000 },
  () => {
    const store = (name: string) =>
      net.fnDone.filter((x) => x.name === `practiceStore:${name}`)
    /** The gift's own node calls of one step, by when they were asked. */
    const node = (w: Awaited<ReturnType<typeof world>>, step: string) =>
      net.calls.filter(
        (c) =>
          c.step === step && (c.src === '' || c.src === w.treasury.publicKey())
      )
    /** Hosted latencies, but `slow` takes 900 ms. */
    const latencies = (w: Awaited<ReturnType<typeof world>>, slow?: string) => {
      net.fnDelay = (name, kind) =>
        slow === name ? 900 : kind === 'mutation' ? 60 : 40
      net.fate = (step, src) =>
        src === w.treasury.publicKey() || step === 'latest'
          ? { delay: slow === step ? 900 : 70 }
          : undefined
    }
    const ended = async (w: Awaited<ReturnType<typeof world>>) => {
      for (let i = 0; i < 4000 && !w.answers.length; i++) await run(5, 5)
      return w.answers[0]
    }

    it('the simulation is asked as its reads end, not after the checks; the claim only after both', async () => {
      const w = await world()
      latencies(w, 'sponsorStore:readiness')
      void w.ask()
      expect(await ended(w)).toMatch(/^ALLOWED/)
      const start = stageAt('grant_send_start')!
      expect(store('alertState')[0]!.asked).toBe(start)
      expect(store('grantSessionLive')[0]!.asked).toBe(start)
      expect(node(w, 'simulate_grant_session')[0]!.at).toBe(
        stageAt('grant_read')!
      )
      expect(stageAt('grant_simulated')!).toBeLessThan(
        stageAt('grant_checked')!
      )
      // Readiness is the last to answer; the claim is asked right then.
      expect(stageAt('grant_checked')! - start).toBe(900)
      expect(store('claimToSign')[0]!.asked).toBe(stageAt('grant_checked')!)
      expect(net.grantSends).toHaveLength(1)
    })

    it('with nothing slow, the gift is signed one claim, one read and the record of its hash after its last check', async () => {
      const w = await world()
      latencies(w)
      void w.ask()
      expect(await ended(w)).toMatch(/^ALLOWED/)
      const last = Math.max(
        stageAt('grant_checked')!,
        stageAt('grant_simulated')!
      )
      expect(store('claimToSign')[0]!.asked).toBe(last)
      // A second claim only after a wait for the deploy. Then one account
      // read (70 ms) and the record of the hash (60 ms).
      expect(store('claimToSign').length).toBeLessThanOrEqual(2)
      expect(stageAt('grant_claimed')!).toBe(store('claimToSign').at(-1)!.at)
      expect(stageAt('grant_signed')! - stageAt('grant_claimed')!).toBe(130)
    })

    it.each([
      ['the alerts', 'practiceStore:alertState'],
      ['the session', 'practiceStore:grantSessionLive'],
      ['readiness', 'sponsorStore:readiness'],
      ['the claim', 'practiceStore:claimToSign'],
      ["the treasury's balance", 'entry'],
      ['the latest ledger', 'latest'],
      ['the simulation', 'simulate_grant_session'],
    ])(
      'with %s the last to answer: the hash is recorded only after every check, the simulation and the claim answered, and the gift sent only after that record',
      async (_name, slow) => {
        const w = await world()
        latencies(w, slow)
        void w.ask()
        expect(await ended(w)).toMatch(/^ALLOWED/)
        expect(store('markSigned')).toHaveLength(1)
        const record = store('markSigned')[0]!
        const answered = [
          ...['alertState', 'grantSessionLive', 'claimToSign'].map(
            (name) => store(name)[0]!.at
          ),
          net.fnDone.find((x) => x.name === 'sponsorStore:readiness')!.at,
          stageAt('grant_read')!,
          stageAt('grant_checked')!,
          stageAt('grant_simulated')!,
          stageAt('grant_claimed')!,
          store('claimToSign').at(-1)!.at,
        ]
        expect(record.asked).toBeGreaterThanOrEqual(Math.max(...answered))
        for (const { asked } of store('claimToSign'))
          expect(asked).toBeGreaterThanOrEqual(
            Math.max(stageAt('grant_checked')!, stageAt('grant_simulated')!)
          )
        expect(net.grantSends).toHaveLength(1)
        expect(net.grantSends[0]!.at).toBeGreaterThanOrEqual(record.at)
        // The row the send left: the hash, its time bound and the key's end
        // recorded together.
        const row = (await w.grants())[0]!
        expect(row).toMatchObject({ txHash: net.grantSends[0]!.hash })
        expect(row.maxTime).toBeGreaterThan(0)
        expect(row.validUntil).toBeGreaterThan(1000)
      }
    )

    /** Until the run that will send the gift has started its send. */
    const sendStarted = async (
      w: Awaited<ReturnType<typeof world>>,
      path: 'the ask' | 'the scheduled check'
    ) => {
      if (path === 'the scheduled check') {
        // No wait for the deploy in the ask, nor in the first check: the
        // ask answers "wait", and a later check sends the gift.
        vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '0')
        void w.ask()
        expect(await ended(w)).toMatch(/^PRACTICE_PENDING/)
        // The deploy starts once the short checks are over: it ends within
        // the 15 s before the next one.
        await run(12_500, 500)
        w.scheduled()
        await run(11_000, 250)
        expect((await w.account()).stage).toBe('deployed')
        expect(stageAt('grant_send_start')).toBeUndefined()
        net.stages = []
        net.fnDone = []
      } else void w.ask()
      for (let i = 0; i < 4000 && !stageAt('grant_send_start'); i++)
        await run(5, 5)
      expect(stageAt('grant_send_start')).toBeDefined()
    }
    const interrupt = (
      w: Awaited<ReturnType<typeof world>>,
      what: 'an alert opens' | 'the reader signs out'
    ) =>
      what === 'an alert opens'
        ? openAlert(w)
        : w.t.run((ctx) => ctx.db.delete(w.sessionId))

    it('closes the scheduled check’s expired claim without signing', async () => {
      const w = await world()
      net.fnDelay = (name) =>
        name === 'practiceStore:claimToSign' ? 16_000 : 0
      await sendStarted(w, 'the scheduled check')
      await run(20_000, 100)
      expect(await w.grants()).toMatchObject([
        { status: 'failed', error: 'PRACTICE_CLAIM_EXPIRED' },
      ])
      expect(net.grantSignatures).toBe(0)
      expect(net.grantSends).toHaveLength(0)
    })

    describe.each(['the ask', 'the scheduled check'] as const)(
      'sent by %s',
      (path) => {
        it.each(['an alert opens', 'the reader signs out'] as const)(
          'the deploy signed and the checks passed, then %s while the simulation is still out: nothing is signed',
          async (what) => {
            const w = await world()
            net.fnDelay = () => 0
            net.fate = (step) => ({
              delay: step === 'simulate_grant_session' ? 900 : 40,
            })
            await sendStarted(w, path)
            for (let i = 0; i < 200 && !stageAt('grant_checked'); i++)
              await run(5, 5)
            await run(300, 5)
            expect(stageAt('grant_checked')).toBeDefined()
            expect(stageAt('grant_simulated')).toBeUndefined()
            expect(net.deploySends.length).toBeGreaterThan(0)
            await interrupt(w, what)
            await run(3000, 5)
            expect(stageAt('grant_simulated')).toBeDefined()
            expect(store('markSigned')).toEqual([])
            expect(net.grantSends).toEqual([])
            const error =
              what === 'an alert opens' ? 'PRACTICE_NOT_READY' : 'SIGN_IN_AGAIN'
            const row = (await w.grants())[0]!
            expect(row).toMatchObject({ status: 'failed', error })
            expect(row.txHash).toBeUndefined()
            expect(row.validUntil).toBeUndefined()
            if (path === 'the ask') expect(w.answers[0]).toContain(error)
          }
        )

        it.each([
          ['an alert opens', 'entry'],
          ['an alert opens', 'simulate_grant_session'],
          ['the reader signs out', 'entry'],
          ['the reader signs out', 'simulate_grant_session'],
        ] as const)(
          '%s at any time, with %s slow: signed only when a claim asked after the checks and the simulation came first',
          async (what, slow) => {
            const seen = { signed: 0, refused: 0 }
            for (let ms = 50; ms <= 1250; ms += 150) {
              const w = await world()
              net.fnDelay = () => 0
              net.fate = (step) => ({ delay: step === slow ? 900 : 40 })
              await sendStarted(w, path)
              await run(ms, 10)
              const at = Date.now()
              await interrupt(w, what)
              await run(3000, 50)
              const claim = store('claimToSign').at(-1)
              const point = { ms, at, claim, row: (await w.grants())[0]! }
              if (net.grantSends.length) {
                seen.signed++
                expect(
                  claim!.asked,
                  `asked before its checks: ${JSON.stringify(point)}`
                ).toBeGreaterThanOrEqual(
                  Math.max(
                    stageAt('grant_checked')!,
                    stageAt('grant_simulated')!
                  )
                )
                expect(
                  at,
                  `signed after it: ${JSON.stringify(point)}`
                ).toBeGreaterThanOrEqual(claim!.asked)
              } else {
                seen.refused++
                expect(store('markSigned')).toEqual([])
                expect(point.row).toMatchObject({
                  status: 'failed',
                  error:
                    what === 'an alert opens'
                      ? 'PRACTICE_NOT_READY'
                      : 'SIGN_IN_AGAIN',
                })
              }
              vi.useRealTimers()
            }
            // Both sides of the claim were tried.
            expect(seen.signed).toBeGreaterThanOrEqual(2)
            expect(seen.refused).toBeGreaterThanOrEqual(6)
          }
        )
      }
    )

    it('the read after the claim fails: the ask signs nothing and gives its claim back, so the next check sends the gift', async () => {
      const w = await world()
      net.fnDelay = () => 0
      let failed = false
      net.fate = (step, src) => {
        if (failed || step !== 'account' || src !== w.treasury.publicKey())
          return undefined
        if (!store('claimToSign').length) return undefined
        failed = true
        return { throws: true }
      }
      void w.ask()
      expect(await ended(w)).toMatch(/^PRACTICE_PENDING/)
      expect(failed).toBe(true)
      expect(stageNames()).toContain('grant_claimed')
      const row = (await w.grants())[0]!
      expect(row.status).toBe('pending')
      expect(row.txHash).toBeUndefined()
      expect(row.signClaim).toBeUndefined()
      expect(net.grantSends).toEqual([])
      // Well within the 15 s a claim that was kept would hold it.
      await run(10_000, 50)
      expect(net.grantSends).toHaveLength(1)
      // Its ledger closes.
      await run(6_000, 50)
      expect(net.grants.size).toBe(1)
    })

    it.each([
      ['the alerts answer last', 'practiceStore:alertState'],
      ['the session answers last', 'practiceStore:grantSessionLive'],
    ])(
      'an open alert and a session gone, asked together, %s: the alert refuses, and nothing is signed',
      async (_name, late) => {
        const w = await world()
        net.fnDelay = (name) => (name === late ? 300 : 0)
        net.onReserved = () => void openAlertAndEndSession()
        const openAlertAndEndSession = async () => {
          net.onReserved = null
          await openAlert(w)
          await w.t.run((ctx) => ctx.db.delete(w.sessionId))
        }
        void w.ask()
        expect(await ended(w)).toMatch(/^PRACTICE_NOT_READY/)
        expect((await w.grants())[0]).toMatchObject({
          status: 'failed',
          error: 'PRACTICE_NOT_READY',
        })
        expect(store('markSigned')).toEqual([])
        expect(net.grantSends).toEqual([])
      }
    )

    it('a session gone with no alert, the alerts answering last: SIGN_IN_AGAIN, and nothing is signed', async () => {
      const w = await world()
      net.fnDelay = (name) => (name === 'practiceStore:alertState' ? 300 : 0)
      net.onReserved = () => {
        net.onReserved = null
        void w.t.run((ctx) => ctx.db.delete(w.sessionId))
      }
      void w.ask()
      expect(await ended(w)).toMatch(/^SIGN_IN_AGAIN/)
      expect(store('markSigned')).toEqual([])
      expect(net.grantSends).toEqual([])
    })

    it('the replay and the price are read inside the reservation: no backend call between the ask and it', async () => {
      const w = await world()
      latencies(w)
      void w.ask()
      expect(await ended(w)).toMatch(/^ALLOWED/)
      const reserve = store('reserve')[0]!
      expect(reserve.asked).toBe(stageAt('grant_asked')!)
      expect(
        net.fnDone.filter((x) => x.name.includes('getCachedXlmPrice'))
      ).toEqual([])
      expect(store('deviceReplay').filter((x) => x.asked < reserve.at)).toEqual(
        []
      )
    })
  }
)

/** Another reader in the same world, with an account of their own to open. */
async function reader(w: Awaited<ReturnType<typeof world>>, n: number) {
  const now = Date.now()
  const salt = (0x20 + n).toString(16).repeat(32)
  const contractId = accountAddress(salt, PASS, w.sponsor.publicKey())
  const credentialId = Buffer.alloc(16, n).toString('base64url')
  const ids = await w.t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: `reader${n}`,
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
      credentialId,
      publicKey: 'pk',
      publicKeyRaw: KEY,
      userHandle: `h${n}`,
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '0',
      account: {
        contractId,
        salt,
        deployer: w.sponsor.publicKey(),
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
      providerAccountId: credentialId,
    })
    await bindFixtureSession(ctx, sessionId)
    return { userId, sessionId, rowId }
  })
  return {
    ...ids,
    contractId,
    device: n.toString(16).padStart(2, '0').repeat(32),
  }
}
type Reader = Awaited<ReturnType<typeof reader>>

/** The page's part of a first tip: it asks for the gift, and again while the
 * answer is that it is on its way, for two minutes
 * (`components/newcomer/flow.ts`). */
function page(w: Awaited<ReturnType<typeof world>>, r: Reader) {
  const from = Date.now()
  const seen = { ready: null as number | null, end: null as string | null }
  const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
  const seconds = () => (Date.now() - from) / 1000
  const opened = () =>
    w.t.run(async (ctx) => (await ctx.db.get(r.rowId))!.account!.stage)
  void (async () => {
    // As a new account schedules it (`passkeys.insertCredential`).
    void w.t
      .action(internal.passkeyDeploy.deploy, {
        rowId: r.rowId,
        firstOnly: true,
      })
      .catch(() => {})
    while (seconds() < 120) {
      try {
        await as.action(api.practice.grantFirst, {
          devicePublicKey: r.device,
          extractable: false,
        })
        seen.ready = seconds()
        return
      } catch (e) {
        const code = (e as Loose)?.data?.code
        if (
          code !== 'PRACTICE_PENDING' &&
          code !== 'PRACTICE_ACCOUNT_WAITING'
        ) {
          seen.end = code ?? String(e)
          return
        }
      }
      // The next ask comes when the account opens, or after its pause.
      const next = seconds() + (seconds() < 30 ? 3 : 10)
      const before = await opened()
      while (seconds() < next) {
        await new Promise((ok) => setTimeout(ok, 500))
        if ((await opened()) === 'deployed' && before !== 'deployed') break
      }
    }
    seen.end = 'not in two minutes'
  })()
  return seen
}

describe('several first tips at once', { timeout: 300_000 }, () => {
  const crowd = async (
    n: number,
    first?: (
      readers: Reader[],
      t: Awaited<ReturnType<typeof world>>['t']
    ) => Promise<void>
  ) => {
    const w = await world()
    vi.stubEnv('PRACTICE_DAILY_BUDGET_STROOPS', '26400000000')
    vi.stubEnv('PRACTICE_TOTAL_BUDGET_STROOPS', '126400000000')
    const readers: Reader[] = []
    for (let i = 1; i <= n; i++) readers.push(await reader(w, i))
    await run(100)
    await first?.(readers, w.t)
    net.deploySends = []
    net.grantSends = []
    return { ...w, readers, pages: readers.map((r) => page(w, r)) }
  }

  const line = (w: { t: Awaited<ReturnType<typeof world>>['t'] }) =>
    w.t.run((ctx) => ctx.db.query('sendTurns').collect())
  const jobs = (w: { t: Awaited<ReturnType<typeof world>>['t'] }) =>
    w.t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).map(
        (j) => j.name
      )
    )
  /** Which ledger each account opened in, in the order the readers came. */
  const openedIn = (readers: Reader[]) =>
    readers.map((r) => net.contracts.get(r.contractId) ?? null)
  const answers = answersOf
  /** Nobody has two accounts or two gifts, and everybody has one. */
  const oneEach = async (w: Awaited<ReturnType<typeof crowd>>) => {
    expect(w.pages.map((p) => p.end)).toEqual(w.readers.map(() => null))
    expect(net.contracts.size).toBe(w.readers.length)
    expect(net.grants.size).toBe(w.readers.length)
    const sent = (await w.grants()).filter((g) => g.status === 'sent')
    expect(sent.map((g) => g.reader).sort()).toEqual(
      w.readers.map((r) => r.contractId).sort()
    )
    expect(await line(w)).toEqual([])
  }

  it.each([
    [4, 25],
    [10, 55],
  ])(
    '%i people: one account and its gift in each ledger, in the order they came, all within %i s',
    async (n, within) => {
      const w = await crowd(n)
      await run(within * 1000, 100)
      await oneEach(w)
      // Sent once each, and never refused by the node.
      expect(net.deploySends).toHaveLength(n)
      expect(net.grantSends).toHaveLength(n)
      expect(answers([...net.deploySends, ...net.grantSends])).toEqual([
        'PENDING',
      ])
      const first = openedIn(w.readers)[0]!
      expect(openedIn(w.readers)).toEqual(w.readers.map((_, i) => first + i))
      // Its gift lands beside it.
      expect(w.readers.map((r) => net.grants.get(r.contractId))).toEqual(
        openedIn(w.readers)
      )
    }
  )

  it('one person alone: no watch, and no run more than before the line', async () => {
    const w = await crowd(1)
    const before = (await jobs(w)).length
    await run(20_000, 100)
    await oneEach(w)
    const names = (await jobs(w)).slice(before)
    expect(names.filter((name) => name.startsWith('sendTurns'))).toEqual([])
    expect(names.filter((name) => name.includes('sendWhenDeployed'))).toEqual([
      'practice:sendWhenDeployed',
    ])
    expect(names.filter((name) => name.includes('passkeyDeploy'))).toEqual([])
  })

  it('an account that never gets into a ledger holds up the others for 20 s, and opens later', async () => {
    const w = await crowd(4)
    let sends = 0
    // The node never has the first one, and its answer is lost.
    net.fate = (step) =>
      step === 'send_deploy' && ++sends === 1 ? { throws: true } : undefined
    await run(45_000, 100)
    const [stuck, ...others] = openedIn(w.readers)
    expect(stuck).toBeNull()
    expect(others.every((ledger) => ledger !== null)).toBe(true)
    expect(w.pages.slice(1).every((p) => p.ready !== null)).toBe(true)
    // The second one is sent as the first one's turn ends, not later.
    const gap = (net.deploySends[1]!.at - net.deploySends[0]!.at) / 1000
    expect(gap).toBeGreaterThan(18)
    expect(gap).toBeLessThan(22)
    expect(await line(w)).toEqual([])
    // Its time bound passes without it: it is sent once more, and lands.
    await run(120_000, 100)
    expect(w.pages[0]!.end).toBe('not in two minutes')
    w.pages[0] = page(w, w.readers[0]!)
    await run(20_000, 100)
    await oneEach(w)
    expect(net.deploySends).toHaveLength(5)
  })

  it('a deploy that fails is over at once: the next one goes then, and it is tried again behind it', async () => {
    const w = await crowd(3)
    let asked = 0
    // The node does not answer the first one's simulation: nothing is sent.
    net.fate = (step) =>
      step === 'simulate_deploy' && ++asked === 1 ? { throws: true } : undefined
    const from = Date.now()
    await run(60_000, 100)
    await oneEach(w)
    expect(net.deploySends).toHaveLength(3)
    // Not in the failed one's turn, whose own retry comes after 5 s.
    expect(net.deploySends[0]!.at - from).toBeLessThan(3_000)
    const [failed, second, third] = openedIn(w.readers) as number[]
    expect(third! - second!).toBe(1)
    expect(failed!).toBeGreaterThan(third!)
  })

  it('an account that had failed and waits in line reads as opening, with no failure left, and opens', async () => {
    const w = await crowd(1)
    const late = await reader(w, 2)
    await w.t.run(async (ctx) => {
      const { account } = (await ctx.db.get(late.rowId))!
      await ctx.db.patch(late.rowId, {
        account: {
          ...account!,
          stage: 'failed',
          attempts: 5,
          retrying: false,
          error: 'SPONSOR_FEE_OVER_CAP',
        },
      })
    })
    await run(1_000, 100)
    void w.t.action(internal.passkeyDeploy.deploy, { rowId: late.rowId })
    await run(500, 50)
    const account = () =>
      w.t.run(async (ctx) => (await ctx.db.get(late.rowId))!.account!)
    const waiting = await account()
    expect((await line(w)).map((place) => place.ref)).toContain(late.contractId)
    expect({ retrying: waiting.retrying, error: waiting.error }).toEqual({
      retrying: true,
      error: undefined,
    })
    await run(25_000, 100)
    expect((await account()).stage).toBe('deployed')
    expect(net.contracts.size).toBe(2)
  })

  it('a turn whose run is lost: the ones behind it go on after 20 s, and then it gets another', async () => {
    const w = await crowd(4)
    const second = w.readers[1]!
    net.lose = (args) => {
      const run = args as { rowId?: string; firstOnly?: boolean }
      return !net.lost && !run.firstOnly && run.rowId === second.rowId
    }
    await run(55_000, 100)
    expect(net.lost).toBe(1)
    await oneEach(w)
    expect(net.deploySends).toHaveLength(4)
    const [a, b, c, d] = openedIn(w.readers) as number[]
    expect([c! - a!, d! - c!, b! - d!]).toEqual([5, 1, 1])
  })

  /** A send of the account's that takes no turn: it lands with the ledger. */
  const inTheWay = (src: string) => {
    const seq = (net.seq.get(src) ?? BigInt(1)) + BigInt(1)
    net.queue.set(src, {
      hash: 'other',
      seq,
      until: 0,
      xdr: '',
      apply: () => 'SUCCESS',
    })
  }

  it('another send of the sponsor in the way: the same attempt sends again by itself, in its turn', async () => {
    const w = await crowd(2)
    inTheWay(w.sponsor.publicKey())
    await run(25_000, 100)
    await oneEach(w)
    expect(net.deploySends[0]!.answer).toBe('TRY_AGAIN_LATER')
    expect(answers(net.deploySends.slice(-2))).toEqual(['PENDING'])
    const attempts = await w.t.run(async (ctx) =>
      Promise.all(
        w.readers.map(
          async (r) => (await ctx.db.get(r.rowId))!.account!.attempts
        )
      )
    )
    expect(attempts).toEqual([1, 1])
    // In the order they came all the same.
    const [a, b] = openedIn(w.readers)
    expect(b! - a!).toBe(1)
  })

  it('another send of the treasury in the way: the gift is asked for again, once each', async () => {
    const w = await crowd(3)
    inTheWay(w.treasury.publicKey())
    await run(45_000, 100)
    await oneEach(w)
    expect(net.grantSends[0]!.answer).toBe('TRY_AGAIN_LATER')
    // The next one goes then, not at the end of that turn.
    const [refused, next] = net.grantSends.map((x) => x.at)
    expect(next! - refused!).toBeLessThan(6_000)
  })

  /** Somebody else has the treasury's turn for `ms` more. */
  const treasuryTaken = (
    w: Pick<Awaited<ReturnType<typeof crowd>>, 't' | 'readers'>,
    ms: number
  ) =>
    w.t.run((ctx) =>
      ctx.db.insert('sendTurns', {
        account: 'treasury',
        ref: 'somebody else',
        run: { kind: 'deploy', rowId: w.readers[0]!.rowId },
        rank: 1,
        askedAt: Date.now(),
        heldAt: Date.now() - 20_000 + ms,
      })
    )

  it('the deploy is signed between the claim and the first look at it: the gift still asks for its turn', async () => {
    let from = 0
    const w = await crowd(1, async (readers, t) => {
      from = Date.now()
      await treasuryTaken({ t, readers }, 10_000)
      // The claim comes before the deploy is signed, the look after it.
      net.fate = (step) => (step === 'simulate_deploy' ? { delay: 500 } : {})
      net.fnLate = (name) =>
        name === 'practiceStore:reservedGrant' ? 1_000 : 0
    })
    await run(8_000, 50)
    expect(net.contracts.size).toBe(1)
    expect(net.grantSignatures).toBe(0)
    net.fnLate = null
    await run(20_000, 100)
    await oneEach(w)
    expect(net.grantSends[0]!.at - from).toBeGreaterThanOrEqual(10_000)
    expect((await w.grants()).map((g) => g.status)).toEqual(['sent'])
  })

  it('a gift whose place was lost asks for another in its own check, and is never closed for it', async () => {
    const w = await crowd(1)
    await treasuryTaken(w, 20_000)
    await run(5_000, 100)
    const [gift] = await w.grants()
    const place = async () =>
      (await line(w)).find(({ ref }) => ref === gift!._id)?._id
    const first = await place()
    expect(first).toBeDefined()
    await w.t.run((ctx) => ctx.db.delete(first!))
    // Its check, 8 s after it was reserved.
    await run(8_000, 100)
    expect(await place()).toBeDefined()
    await run(15_000, 100)
    await oneEach(w)
    expect((await w.grants()).map((g) => g.status)).toEqual(['sent'])
  })

  it('gifts for accounts that are open already go one after the other too', async () => {
    const w = await crowd(3, async (readers, t) => {
      for (const { rowId } of readers)
        void t.action(internal.passkeyDeploy.deploy, { rowId })
      await run(25_000, 100)
      expect(net.contracts.size).toBe(3)
      expect(net.grants.size).toBe(0)
    })
    await run(20_000, 100)
    await oneEach(w)
    expect(net.grantSends).toHaveLength(3)
    expect(answers(net.grantSends)).toEqual(['PENDING'])
    const landed = w.readers.map((r) => net.grants.get(r.contractId)!)
    expect(landed.map((ledger) => ledger - landed[0]!)).toEqual([0, 1, 2])
  })

  it('a gift that the node does not queue: the one behind it goes after a pause, and lands', async () => {
    const w = await crowd(2, async (readers, t) => {
      for (const { rowId } of readers)
        void t.action(internal.passkeyDeploy.deploy, { rowId })
      await run(20_000, 100)
      expect(net.contracts.size).toBe(2)
    })
    inTheWay(w.treasury.publicKey())
    await run(40_000, 100)
    await oneEach(w)
    const [refused, next] = net.grantSends
    expect(refused!.answer).toBe('TRY_AGAIN_LATER')
    expect(next!.at - refused!.at).toBeGreaterThanOrEqual(2_500)
    expect(next!.at - refused!.at).toBeLessThan(4_000)
  })

  it('a reader in line is answered at once that their gift waits, not held on the line', async () => {
    const said: { code?: string; after: number }[] = []
    const w = await crowd(3, async (readers, t) => {
      // Their first asks, one after the other: the last one is in line.
      for (const r of readers) {
        const from = Date.now()
        void t
          .withIdentity({ subject: `${r.userId}|${r.sessionId}` })
          .action(api.practice.grantFirst, {
            devicePublicKey: r.device,
            extractable: false,
          })
          .catch((e: Loose) => {
            said.push({ code: e?.data?.code, after: Date.now() - from })
          })
        await run(200, 50)
      }
      await run(1_000, 50)
      expect(said).toEqual([
        { code: 'PRACTICE_PENDING', after: expect.any(Number) },
        { code: 'PRACTICE_PENDING', after: expect.any(Number) },
      ])
      expect(said.every((x) => x.after < 1_000)).toBe(true)
    })
    await run(30_000, 100)
    await oneEach(w)
  })

  it('signed out while waiting: no gift for them, and the ones behind go on', async () => {
    const w = await crowd(4)
    await run(3_000, 100)
    const gone = w.readers[2]!
    await w.t.run((ctx) => ctx.db.delete(gone.sessionId))
    await run(40_000, 100)
    expect(net.grants.has(gone.contractId)).toBe(false)
    expect(w.pages.map((p) => p.ready !== null)).toEqual([
      true,
      true,
      false,
      true,
    ])
    expect(net.grants.size).toBe(3)
    expect(await line(w)).toEqual([])
  })

  it('asked from two tabs, and again after a reload, in the line: one account and one gift', async () => {
    const w = await crowd(4)
    const last = w.readers[3]!
    const again = page(w, last)
    await run(4_000, 100)
    const reloaded = page(w, last)
    expect(await line(w)).toHaveLength(4)
    await run(40_000, 100)
    await oneEach(w)
    expect([again.end, reloaded.end]).toEqual([null, null])
    expect(net.deploySends).toHaveLength(4)
    expect(net.grantSends).toHaveLength(4)
  })

  /** Every row of the books names the one transaction that landed for it, and
   * nothing else is booked as sent. */
  const booked = async (
    w: Awaited<ReturnType<typeof crowd>>,
    open: string[] = ['pending']
  ) => {
    const landed = [...net.done].filter(([, d]) => d.status === 'SUCCESS')
    const hashes = new Set(landed.map(([hash]) => hash))
    const deploys = (await w.calls()).filter((r) => r.call === 'deploy')
    const paid = deploys.filter((r) => r.txHash && hashes.has(r.txHash))
    expect(paid.map((r) => r.reader).sort()).toEqual(
      w.readers.map((r) => r.contractId).sort()
    )
    expect(paid.map((r) => r.status)).toEqual(paid.map(() => 'sent'))
    const rest = deploys.filter((r) => !paid.includes(r))
    expect(rest.map((r) => r.status)).toEqual(
      expect.not.arrayContaining(['sent'])
    )
    expect(
      rest.filter((r) => r.status !== 'failed' && !open.includes(r.status))
    ).toEqual([])
    const gifts = (await w.grants()).filter((g) => g.status === 'sent')
    expect(gifts.map((g) => hashes.has(g.txHash!))).toEqual(
      gifts.map(() => true)
    )
    expect(new Set(gifts.map((g) => g.txHash)).size).toBe(w.readers.length)
  }

  it('no ledger for 25 s: the first one lands after the next one has started, and all are booked once', async () => {
    const w = await crowd(3)
    net.noLedgerUntil = Date.now() + 25_000
    await run(24_000, 100)
    // The second one's turn has come, and nothing is in a ledger yet.
    expect(net.deploySends.length).toBeGreaterThan(1)
    expect(net.contracts.size + net.grants.size).toBe(0)
    await run(60_000, 100)
    await oneEach(w)
    await booked(w)
    // Refused while the first one was in the way, then sent once.
    expect(net.deploySends.filter((x) => x.answer === 'PENDING')).toHaveLength(
      3
    )
    expect(net.grantSends.filter((x) => x.answer === 'PENDING')).toHaveLength(3)
  })

  it('the node forgets the first one, takes the next one, and the first one lands all the same: one account and one gift each', async () => {
    const w = await crowd(3)
    const src = w.sponsor.publicKey()
    net.noLedgerUntil = Date.now() + 25_000
    await run(15_000, 100)
    // Another node still has it.
    const first = net.queue.get(src)!
    net.queue.delete(src)
    await run(9_000, 100)
    const next = net.queue.get(src)!
    // Both carry the same number: only one of them can ever land.
    expect([next.hash === first.hash, next.seq === first.seq]).toEqual([
      false,
      true,
    ])
    net.queue.set(src, first)
    await run(16_000, 100)
    expect(net.contracts.has(w.readers[0]!.contractId)).toBe(true)
    // The other one can never land. Its time bound passes, and it is sent
    // once more; its reader reads that it is not open yet, and asks again.
    await run(120_000, 100)
    expect(w.pages.map((p) => p.end)).toEqual([
      null,
      'not in two minutes',
      null,
    ])
    w.pages[1] = page(w, w.readers[1]!)
    await run(10_000, 100)
    await oneEach(w)
    await booked(w)
    expect(net.deploySends).toHaveLength(4)
    expect(net.done.has(next.hash)).toBe(false)
    // The reconciler closes the one that never landed.
    await run(600_000, 1_000)
    await w.crons()
    await run(20_000, 100)
    await booked(w, [])
  })
})

describe(
  'an account that failed with its gift already sent',
  { timeout: 300_000 },
  () => {
    type World = Awaited<ReturnType<typeof world>>
    const HOUR = 60 * 60_000
    const sweep = (w: World) =>
      w.t.mutation(internal.passkeyAccountStore.sweepStuckDeploys, {})
    /** The world with nobody in it. */
    const empty = async () => {
      const w = await world()
      await w.t.run((ctx) => ctx.db.delete(w.rowId))
      return w
    }
    /** The clock goes on with nothing under way. */
    const pass = (ms: number) => {
      vi.setSystemTime(Date.now() + ms)
      T0 += ms
    }
    const accountOf = (w: World, r: { rowId: Reader['rowId'] }) =>
      w.t.run(async (ctx) => (await ctx.db.get(r.rowId))!.account!)
    /** A reader as the last attempt left them, `ago` ms ago. */
    const failed = async (
      w: World,
      n: number,
      opts: {
        ago?: number
        attempts?: number
        error?: string
        gift?: 'sent' | 'pending' | 'failed' | 'elsewhere' | null
      } = {}
    ) => {
      const { ago = HOUR + 1_000, attempts = 5, gift = 'sent' } = opts
      const r = await reader(w, n)
      await w.t.run(async (ctx) => {
        const row = (await ctx.db.get(r.rowId))!
        const at = Date.now() - ago
        await ctx.db.patch(r.rowId, {
          account: {
            ...row.account!,
            stage: 'failed',
            attempts,
            error: opts.error ?? 'DEPLOY_FAILED',
            retrying: false,
            updatedAt: at,
          },
        })
        if (gift)
          await ctx.db.insert('practiceGrants', {
            userId: r.userId,
            reader: gift === 'elsewhere' ? c(99) : r.contractId,
            kind: 'session',
            amount: '50000000',
            day: '2026-12-28',
            status: gift === 'elsewhere' ? 'sent' : gift,
            createdAt: at,
            updatedAt: at,
          } as never)
      })
      return r
    }

    it('its five attempts end FAILED beside the gift that landed: an hour after the last one the account opens, with its one gift', async () => {
      const w = await world()
      net.deployFails = true
      w.scheduled()
      void w.ask()
      await run(16 * 60_000, 1_000)
      expect(net.grants.size).toBe(1)
      const left = await w.account()
      expect(left).toMatchObject({
        stage: 'failed',
        attempts: 5,
        retrying: false,
      })
      net.deployFails = false
      // Every run of the sweep before the hour leaves it alone.
      for (let i = 0; i < 4; i++) {
        await run(10 * 60_000, 5_000)
        expect(await sweep(w)).toBe(0)
      }
      expect(await w.account()).toEqual(left)
      await run(20 * 60_000, 5_000)
      expect(await sweep(w)).toBe(1)
      await run(15_000)
      expect(await w.account()).toMatchObject({
        stage: 'deployed',
        attempts: 6,
      })
      expect(net.contracts.size).toBe(1)
      expect(net.grants.size).toBe(1)
      expect((await w.grants()).map((g) => g.status)).toEqual(['sent'])
      // Open: nothing more is done for it.
      pass(2 * HOUR)
      expect(await sweep(w)).toBe(0)
    })

    it('failed longer than a day ago: never touched, however often the run comes', async () => {
      const w = await empty()
      const old = [
        await failed(w, 1, { ago: 24 * HOUR + 1_000 }),
        await failed(w, 2, { ago: 90 * 24 * HOUR }),
      ]
      const before = await Promise.all(old.map((r) => accountOf(w, r)))
      const calls = net.calls.length
      for (let i = 0; i < 12; i++) {
        expect(await sweep(w)).toBe(0)
        pass(HOUR)
      }
      await run(5_000)
      expect(await Promise.all(old.map((r) => accountOf(w, r)))).toEqual(before)
      expect(net.calls.length).toBe(calls)
    })

    it.each([
      ['no gift', { gift: null }],
      ['a gift not sent yet', { gift: 'pending' }],
      ['a gift that failed', { gift: 'failed' }],
      ['a gift to an address it had before', { gift: 'elsewhere' }],
      ['less than an hour since its last attempt', { ago: HOUR - 1_000 }],
      ['twenty-four tries used', { attempts: 29 }],
      ...[
        'SPONSOR_DISABLED',
        'SPONSOR_CONFIG_INVALID',
        'SPONSOR_DEPLOY_DISABLED',
        'SPONSOR_DEPLOY_REFUSED',
        'PASSKEY_CONFIG_INVALID',
        'NETWORK_NOT_ALLOWED',
        'NOT_OUR_CREATION',
        'OUR_CREATION_DIFFERS',
      ].map((error) => [`a cause that cannot pass (${error})`, { error }]),
    ] as [string, NonNullable<Parameters<typeof failed>[2]>][])(
      '%s: not tried again',
      async (_name, opts) => {
        const w = await empty()
        const r = await failed(w, 1, opts)
        const before = await accountOf(w, r)
        expect(await sweep(w)).toBe(0)
        await run(2_000)
        expect(await accountOf(w, r)).toEqual(before)
      }
    )

    it.each([
      ['its last run died', { error: 'DEPLOY_STUCK' }],
      ['the retry that was to come was lost', { attempts: 2 }],
    ])('%s: tried again', async (_name, opts) => {
      const w = await empty()
      const r = await failed(w, 1, opts)
      expect(await sweep(w)).toBe(1)
      await run(12_000)
      expect(await accountOf(w, r)).toMatchObject({ stage: 'deployed' })
    })

    it('it never gets better: one attempt an hour, twenty-four in all, and then none', async () => {
      const w = await empty()
      const r = await failed(w, 1)
      net.fate = (step) =>
        step === 'simulate_deploy' ? { throws: true } : undefined
      const tries: number[] = []
      // Every ten minutes for three days, as the cron runs.
      for (let i = 0; i < 3 * 24 * 6; i++) {
        if (await sweep(w)) {
          tries.push(i)
          await run(1_000)
          const now = await accountOf(w, r)
          expect(now).toMatchObject({ stage: 'failed', retrying: false })
          expect(now.attempts).toBe(5 + tries.length)
        }
        pass(10 * 60_000)
      }
      expect(tries).toHaveLength(24)
      // An hour and one run of the sweep apart.
      expect(
        Math.min(...tries.slice(1).map((t, i) => t - tries[i]!))
      ).toBeGreaterThanOrEqual(6)
      expect(net.grantSends).toEqual([])
    })

    /** What their balance says of the account that did not open. */
    const saysOf = async (
      w: World,
      r: Pick<Reader, 'userId' | 'sessionId'>
    ) => {
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      const answer = (await as.query(api.balance.session))!
      return {
        opening: answer.practice.opening ?? null,
        open: answer.accountAddress !== null,
      }
    }
    /** Goes on, and adds each new word to `said`. */
    const listen = async (
      w: World,
      r: Pick<Reader, 'userId' | 'sessionId'>,
      said: (string | null)[],
      steps: number,
      ms: number
    ) => {
      for (let i = 0; i < steps; i++) {
        await run(ms, Math.min(ms, 1_000))
        const { opening } = await saysOf(w, r)
        if (opening !== said.at(-1)) said.push(opening)
      }
    }

    it('its reader is told: tried again soon, then each hour with no gap while one runs, until it is open', async () => {
      const w = await world()
      const said: (string | null)[] = [(await saysOf(w, w)).opening]
      net.deployFails = true
      w.scheduled()
      void w.ask()
      await listen(w, w, said, 200, 5_000)
      expect(await w.account()).toMatchObject({ stage: 'failed', attempts: 5 })
      expect(said).toEqual([null, 'soon', 'trying'])
      // One that fails again, seen at each step of it.
      pass(HOUR)
      expect(await sweep(w)).toBe(1)
      await listen(w, w, said, 150, 100)
      expect(await w.account()).toMatchObject({ stage: 'failed', attempts: 6 })
      expect(said).toEqual([null, 'soon', 'trying'])
      net.deployFails = false
      pass(HOUR)
      expect(await sweep(w)).toBe(1)
      await listen(w, w, said, 150, 100)
      expect(said).toEqual([null, 'soon', 'trying', null])
      expect(await saysOf(w, w)).toEqual({ opening: null, open: true })
    })

    it.each([
      ['a gift sent', {}, 'trying'],
      ['its last run died', { error: 'DEPLOY_STUCK' }, 'trying'],
      ['its next try was lost', { attempts: 2 }, 'trying'],
      ['one try left', { attempts: 28 }, 'trying'],
      ['no try left', { attempts: 29 }, 'ended'],
      ['a day less a minute', { ago: 24 * HOUR - 60_000 }, 'trying'],
      ['a day without a try', { ago: 24 * HOUR + 1_000 }, 'ended'],
      ['no gift', { gift: null }, 'ended'],
      ['a gift not sent yet', { gift: 'pending' }, 'ended'],
      ['a gift that failed', { gift: 'failed' }, 'ended'],
      ['a gift to an address it had before', { gift: 'elsewhere' }, 'ended'],
      ['a cause that cannot pass', { error: 'SPONSOR_DISABLED' }, 'ended'],
      ['an address not ours', { error: 'NOT_OUR_CREATION' }, 'ended'],
    ] as [
      string,
      NonNullable<Parameters<typeof failed>[2]>,
      'trying' | 'ended',
    ][])(
      '%s: its reader is told that it is tried again exactly when it is',
      async (_name, opts, opening) => {
        const w = await empty()
        const r = await failed(w, 1, opts)
        expect(await saysOf(w, r)).toEqual({ opening, open: false })
        expect(await sweep(w)).toBe(opening === 'trying' ? 1 : 0)
      }
    )

    it.each([
      ['its first run is to come', { stage: 'pending', attempts: 0 }, null],
      ['its first try goes on', { stage: 'deploying', attempts: 1 }, null],
      ['its second try goes on', { stage: 'deploying', attempts: 2 }, 'soon'],
      ['its next try is to come', { attempts: 1, retrying: true }, 'soon'],
      ['the person asked again', { attempts: 5, retrying: true }, 'soon'],
      ['the address is another’s', { stage: 'conflict' }, 'ended'],
      [
        'a wallet took its place',
        { stage: 'conflict', error: 'WALLET_LINKED' },
        null,
      ],
      ['it is on another network', { network: 'elsewhere' }, null],
    ] as [string, Loose, string | null][])(
      'no gift, and %s',
      async (_name, account, opening) => {
        const w = await empty()
        const r = await failed(w, 1, { gift: null })
        await w.t.run(async (ctx) => {
          const row = (await ctx.db.get(r.rowId))!
          await ctx.db.patch(r.rowId, {
            account: { ...row.account!, updatedAt: Date.now(), ...account },
          })
        })
        expect(await saysOf(w, r)).toEqual({ opening, open: false })
      }
    )

    it('its reader linked a wallet instead: nothing is said', async () => {
      const w = await empty()
      const r = await failed(w, 1, { gift: null })
      expect((await saysOf(w, r)).opening).toBe('ended')
      await w.t.run((ctx) =>
        ctx.db.patch(r.userId, {
          stellarAddress: Keypair.random().publicKey(),
          stellarAddressVerifiedAt: Date.now(),
          stellarAddressVerifiedNetwork: PASS,
        })
      )
      expect(await saysOf(w, r)).toEqual({ opening: null, open: true })
    })

    it('no passkey account: nothing is said', async () => {
      const w = await empty()
      const r = await failed(w, 1, { gift: null })
      await w.t.run((ctx) => ctx.db.delete(r.rowId))
      expect(await saysOf(w, r)).toEqual({ opening: null, open: false })
    })

    it('no try of ours is left, and its reader asks: tried at once, and open', async () => {
      const w = await empty()
      const r = await failed(w, 1, { attempts: 29 })
      const said = [(await saysOf(w, r)).opening]
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      expect(
        await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      ).toBe(true)
      await listen(w, r, said, 150, 100)
      expect(said).toEqual(['ended', 'trying', null])
      expect(await saysOf(w, r)).toEqual({ opening: null, open: true })
    })

    it('at most five accounts a run, the ones that wait for their first run before them, one ledger apart', async () => {
      const w = await empty()
      for (let n = 1; n <= 7; n++)
        await failed(w, n, { ago: HOUR + n * 60_000 })
      const waiting = await reader(w, 8)
      await w.t.run(async (ctx) => {
        const row = (await ctx.db.get(waiting.rowId))!
        await ctx.db.patch(waiting.rowId, {
          account: { ...row.account!, updatedAt: Date.now() - 20 * 60_000 },
        })
      })
      const jobs = () =>
        w.t.run(async (ctx) =>
          (await ctx.db.system.query('_scheduled_functions').collect())
            .filter((j) => j.name.startsWith('passkeyDeploy'))
            .map((j) => [
              (j.args[0] as { rowId: string }).rowId === waiting.rowId,
              Math.round((j.scheduledTime - Date.now()) / 1000),
            ])
        )
      expect(await sweep(w)).toBe(5)
      expect(await jobs()).toEqual([
        [true, 0],
        [false, 6],
        [false, 12],
        [false, 18],
        [false, 24],
      ])
      await run(40_000, 100)
      expect(net.contracts.size).toBe(5)
      // The others at the next run.
      pass(10 * 60_000)
      expect(await sweep(w)).toBe(3)
      await run(40_000, 100)
      expect(net.contracts.size).toBe(8)
      expect(answersOf(net.deploySends)).toEqual(['PENDING'])
    })

    it('many that cannot be tried do not hide one that can', async () => {
      const w = await empty()
      for (let n = 1; n <= 12; n++)
        await failed(w, n, { ago: 3 * HOUR, gift: null })
      const r = await failed(w, 13)
      expect(await sweep(w)).toBe(1)
      await run(12_000)
      expect(await accountOf(w, r)).toMatchObject({ stage: 'deployed' })
    })

    it('its last deploy landed after all, unseen: found, and nothing is sent', async () => {
      const w = await empty()
      const r = await failed(w, 1, { attempts: 0, ago: 0, gift: null })
      // It opens, and the record of it is lost with its run.
      void w.t.action(internal.passkeyDeploy.deploy, { rowId: r.rowId })
      await run(12_000)
      const opened = await accountOf(w, r)
      expect(opened.stage).toBe('deployed')
      await w.t.run(async (ctx) => {
        await ctx.db.patch(r.rowId, {
          account: {
            ...opened,
            stage: 'failed',
            error: 'DEPLOY_STUCK',
            attempts: 5,
            creationTransactionHash: undefined,
            creationLedger: undefined,
            updatedAt: Date.now(),
          },
        })
        await ctx.db.insert('practiceGrants', {
          userId: r.userId,
          reader: r.contractId,
          kind: 'session',
          amount: '50000000',
          day: '2026-12-28',
          status: 'sent',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        } as never)
      })
      const sent = net.deploySends.length
      pass(HOUR + 1_000)
      expect(await sweep(w)).toBe(1)
      await run(5_000)
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'deployed',
        creationTransactionHash: opened.creationTransactionHash,
      })
      expect(net.deploySends.length).toBe(sent)
      expect(net.contracts.size).toBe(1)
    })

    it('the reader presses for it in the same moment: one attempt', async () => {
      const w = await empty()
      const r = await failed(w, 1)
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      expect(await sweep(w)).toBe(1)
      expect(
        await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      ).toBe(true)
      await run(15_000)
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'deployed',
        attempts: 6,
      })
      expect(net.deploySends).toHaveLength(1)
    })

    it.each([
      ['for good', () => void vi.stubEnv('SPONSOR_ENABLED', 'false')],
      [
        'for now',
        () =>
          void (net.fate = (step) =>
            step === 'simulate_deploy' ? { throws: true } : undefined),
      ],
    ])(
      'the reader presses while its try waits some seconds, and that attempt fails %s: it was the try, no second one follows at once',
      async (_how, fails) => {
        const w = await empty()
        await failed(w, 1, { ago: HOUR + 60_000 })
        const r = await failed(w, 2)
        const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
        // Its own try comes six seconds after the first account's.
        expect(await sweep(w)).toBe(2)
        fails()
        expect(
          await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
        ).toBe(true)
        await run(5_000, 100)
        const own = await accountOf(w, r)
        expect(own).toMatchObject({ stage: 'failed', attempts: 6 })
        await run(20_000, 100)
        expect(await accountOf(w, r)).toEqual(own)
      }
    )

    it('the deploy that landed is older than thirty failed ones: found, and nothing is sent', async () => {
      const w = await empty()
      const r = await failed(w, 1, { attempts: 0, ago: 0 })
      void w.t.action(internal.passkeyDeploy.deploy, { rowId: r.rowId })
      await run(12_000)
      const opened = await accountOf(w, r)
      expect(opened.stage).toBe('deployed')
      await w.t.run(async (ctx) => {
        const [landed] = await ctx.db.query('sponsoredCalls').collect()
        const { _id, _creationTime, ...call } = landed!
        void _id
        void _creationTime
        for (let n = 0; n < 30; n++) {
          const txHash = n.toString(16).padStart(64, 'f')
          await ctx.db.insert('sponsoredCalls', {
            ...call,
            requestId: `later-${n}`,
            status: 'failed',
            txHash,
          })
          net.done.set(txHash, {
            ...net.done.get(landed!.txHash!)!,
            status: 'FAILED',
          })
        }
        await ctx.db.patch(r.rowId, {
          account: {
            ...opened,
            stage: 'failed',
            error: 'DEPLOY_STUCK',
            attempts: 28,
            creationTransactionHash: undefined,
            creationLedger: undefined,
            updatedAt: Date.now(),
          },
        })
      })
      const sent = net.deploySends.length
      pass(HOUR + 1_000)
      expect(await sweep(w)).toBe(1)
      await run(5_000)
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'deployed',
        creationTransactionHash: opened.creationTransactionHash,
      })
      expect(net.deploySends.length).toBe(sent)
    })

    it.each([
      ['SPONSOR_ENABLED', 'false'],
      ['SPONSOR_DAILY_BUDGET_STROOPS', '1'],
    ])('%s is %s: nothing is signed or sent for it', async (name, value) => {
      const w = await empty()
      const r = await failed(w, 1)
      vi.stubEnv(name, value)
      expect(await sweep(w)).toBe(1)
      await run(5_000)
      expect(net.deploySends).toEqual([])
      expect(await accountOf(w, r)).toMatchObject({ stage: 'failed' })
      expect(
        await w.t.run((ctx) => ctx.db.query('sendTurns').collect())
      ).toEqual([])
    })
  }
)

describe('a first tip that starts again', { timeout: 300_000 }, () => {
  /** A reader whose account opened, and whose gift was never asked for. */
  const opened = async (n = 1) => {
    const w = await world()
    vi.stubEnv('PASSKEY_REGISTRATION', 'open')
    const r = await reader(w, n)
    void w.t.action(internal.passkeyDeploy.deploy, { rowId: r.rowId })
    await run(8_000, 100)
    expect(net.contracts.has(r.contractId)).toBe(true)
    return { w, r, ...tabs(w, r) }
  }
  const tabs = (w: Awaited<ReturnType<typeof world>>, r: Reader) => {
    const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
    return {
      /** The server's word: the passkey its first tip may start again with. */
      word: async () => (await as.query(api.balance.session))?.practice.first,
      ask: (device = r.device, gate?: Loose) =>
        as
          .action(api.practice.grantFirst, {
            devicePublicKey: device,
            extractable: false,
            ...(gate ? { gate } : {}),
          })
          .then(
            () => 'ALLOWED',
            (e: Loose) => String(e?.data?.code ?? e)
          ),
    }
  }
  const passkeyOf = (n: number) => Buffer.alloc(16, n).toString('base64url')
  const mine = async (w: Awaited<ReturnType<typeof world>>, r: Reader) =>
    (await w.grants()).filter((g) => g.userId === r.userId)

  it('an account that is open and never had its gift: the word, until its gift is asked for', async () => {
    const { w, r, word, ask } = await opened()
    expect(await word()).toBe(passkeyOf(1))
    const got = ask()
    await run(300, 50)
    // On its way: nothing more is offered beside it.
    expect(await word()).toBeUndefined()
    await run(10_000, 100)
    expect(await got).toBe('ALLOWED')
    expect(await word()).toBeUndefined()
    expect((await mine(w, r)).map((g) => g.status)).toEqual(['sent'])
    expect(net.grants.size).toBe(1)
  })

  it('no word before the account is open', async () => {
    const w = await world()
    const r = await reader(w, 1)
    expect(await tabs(w, r).word()).toBeUndefined()
  })

  it.each([
    [
      'a balance',
      async (w: Loose, r: Reader) => void (await balanceOf(w, r, 'OPEN')),
    ],
    [
      'a balance that was closed',
      async (w: Loose, r: Reader) => void (await balanceOf(w, r, 'CLOSED')),
    ],
    [
      'another way to sign in',
      (w: Loose, r: Reader) =>
        w.t.run((ctx: Loose) =>
          ctx.db.insert('authAccounts', {
            userId: r.userId,
            provider: 'password',
            providerAccountId: 'mail',
          })
        ),
    ],
    [
      'a wallet for its address',
      (w: Loose, r: Reader) =>
        w.t.run((ctx: Loose) =>
          ctx.db.patch(r.userId, {
            stellarAddress: Keypair.random().publicKey(),
          })
        ),
    ],
    [
      'practice money that is off',
      () => void vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false'),
    ],
    [
      'no practice money left today',
      () => void vi.stubEnv('PRACTICE_DAILY_BUDGET_STROOPS', '500000000'),
      '450000000',
    ],
  ] as [string, (w: Loose, r: Reader) => unknown, string?][])(
    'no word with %s',
    async (_, change, given) => {
      const { w, r, word } = await opened()
      expect(await word()).toBe(passkeyOf(1))
      await change(w, r)
      if (given)
        await w.t.run((ctx) =>
          ctx.db.insert('practiceDays', {
            day: new Date().toISOString().slice(0, 10),
            givenStroops: given,
          } as never)
        )
      expect(await word()).toBeUndefined()
    }
  )
  const balanceOf = (w: Loose, r: Reader, status: 'OPEN' | 'CLOSED') =>
    w.t.run(async (ctx: Loose) => {
      const { readChainEnv } = await import('../../convex/lib/chain/env')
      const chain = readChainEnv()
      await ctx.db.insert('tabAccounts', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        userId: r.userId,
        readerAddress: r.contractId,
        tabContractId: chain.tabContractId,
        settledSinceBalance: [],
        confirmedBalance: '0',
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: '2026-11-27',
        status,
        pendingKeys: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })

  it('the first gift was sent and its answer was lost: no word, a start again asks for no second one, and it lands late', async () => {
    const { w, r, word, ask } = await opened()
    net.fate = (step) =>
      step === 'send_grant_session' ? { lost: true } : undefined
    net.noLedgerUntil = Date.now() + 40_000
    const first = ask()
    await run(30_000, 100)
    expect(await first).toBe('PRACTICE_PENDING')
    expect(net.grantSends).toHaveLength(1)
    expect(await word()).toBeUndefined()
    // Asked again by this browser, and by another one with a key of its own.
    const again = [ask(), ask('cd'.repeat(32))]
    await run(5_000, 100)
    expect(await word()).toBeUndefined()
    await run(60_000, 100)
    expect((await Promise.all(again)).slice(1)).not.toContain('ALLOWED')
    await w.crons()
    await run(10_000, 100)
    expect(net.grantSends).toHaveLength(1)
    expect(net.grants.size).toBe(1)
    expect((await mine(w, r)).map((g) => g.status)).toEqual(['sent'])
    expect(await word()).toBeUndefined()
  })

  it('the first gift never reached a ledger: the word is back once that is certain, and one gift comes', async () => {
    const { w, r, word, ask } = await opened()
    net.fate = (step) =>
      step === 'send_grant_session' ? { throws: true } : undefined
    void ask()
    await run(30_000, 100)
    expect(await word()).toBeUndefined()
    net.fate = null
    // Its time bound passes, and the reconciler closes it.
    await run(600_000, 1_000)
    await w.crons()
    await run(5_000, 100)
    expect((await mine(w, r)).map((g) => g.status)).toEqual(['failed'])
    expect(await word()).toBe(passkeyOf(1))
    // This sign-in is too old for a new key: the passkey is asked for once.
    const old = ask()
    await run(1_000, 100)
    expect(await old).toBe('SIGN_IN_AGAIN')
    const sessionId = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert('authSessions', {
        userId: r.userId,
        expirationTime: Date.now() + 864e5,
      })
      const made = (await ctx.db.get(id))!._creationTime
      await ctx.db.patch(r.rowId, { lastUsedAt: made })
      await bindFixtureSession(ctx, id)
      return id
    })
    const again = tabs(w, { ...r, sessionId }).ask()
    await run(15_000, 100)
    expect(await again).toBe('ALLOWED')
    expect(net.grants.size).toBe(1)
    expect((await mine(w, r)).map((g) => g.status).sort()).toEqual([
      'failed',
      'sent',
    ])
  })

  it('two pages start again at once, each with a key of its own: one gift', async () => {
    const { w, r, ask } = await opened()
    const both = [ask(), ask('cd'.repeat(32))]
    await run(20_000, 100)
    const said = await Promise.all(both)
    expect(said.filter((x) => x === 'ALLOWED')).toHaveLength(1)
    expect(net.grantSends).toHaveLength(1)
    expect(net.grants.size).toBe(1)
    expect((await mine(w, r)).map((g) => g.status)).toEqual(['sent'])
  })

  it('refused for its connection: refused there again that day, and given at once over another one', async () => {
    const { w, r, word, ask } = await opened()
    const secret = 'first gift fixture'
    vi.stubEnv('PASSKEY_GATE_SECRET', secret)
    vi.stubEnv('CONVEX_CLOUD_URL', 'https://example.convex.cloud')
    const over = async (ip: string) =>
      (await gateFor(
        new Request('https://example.test/api/practice/first', {
          headers: { 'x-vercel-forwarded-for': ip },
        }),
        'practice-first',
        { VERCEL: '1', PASSKEY_GATE_SECRET: secret }
      ))!
    const home = await over('192.0.2.1')
    await w.t.run((ctx) =>
      ctx.db.insert('practiceFirstConnections', {
        caller: home.caller,
        day: new Date(home.at).toISOString().slice(0, 10),
        reservedStroops: practiceConfig(
          process.env
        ).dailyBudgetStroops.toString(),
      })
    )
    const counted = () =>
      w.t.run(async (ctx) =>
        (await ctx.db.query('practiceFirstConnections').collect()).map((c) => [
          c.caller === home.caller,
          c.reservedStroops,
        ])
      )
    const full = await counted()
    for (let press = 1; press <= 3; press++) {
      const said = ask(r.device, home)
      await run(2_000, 100)
      expect(await said).toBe('PRACTICE_CONNECTION_LIMIT')
      // Nothing is held for it, and the bar may offer it still.
      expect(await word()).toBe(passkeyOf(1))
      expect(await mine(w, r)).toEqual([])
      expect(await counted()).toEqual(full)
    }
    expect(net.grantSends).toEqual([])
    const elsewhere = ask(r.device, await over('198.51.100.7'))
    await run(15_000, 100)
    expect(await elsewhere).toBe('ALLOWED')
    expect(await word()).toBeUndefined()
    const [gift] = await mine(w, r)
    expect(await counted()).toEqual([...full, [false, gift!.amount]])
    expect(net.grants.size).toBe(1)
  })

  describe('after an account that did not open', () => {
    /** The network's price, as the next checks read it. */
    const checked = async (
      w: Awaited<ReturnType<typeof world>>,
      deployFee: number
    ) => {
      net.simFeeDeploy = deployFee
      await w.t.run(async (ctx) => {
        const price = await ctx.db.query('xlmPriceCache').first()
        await ctx.db.patch(price!._id, { fetchedAt: Date.now() })
      })
      void w.t.action(internal.sponsor.checkReadiness)
      void w.t.action(internal.practice.checkReadiness)
      await run(3_000, 100)
    }
    const DEAR = 2_000_000
    const LOW = 80_000
    const accountOf = (
      w: Awaited<ReturnType<typeof world>>,
      r: Pick<Reader, 'rowId'>
    ) => w.t.run(async (ctx) => (await ctx.db.get(r.rowId))!.account!)
    /** The page's start: the account first, then its gift, asked for again
     * while the account opens. */
    const startOf = (w: Awaited<ReturnType<typeof world>>, r: Reader) => {
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      return async (gate?: Loose) => {
        const retried = await as.mutation(
          api.passkeyAccountStore.retryMyAccount,
          {}
        )
        const waits = ['PRACTICE_ACCOUNT_WAITING', 'PRACTICE_PENDING']
        const asked: string[] = []
        do {
          if (asked.length) await new Promise((ok) => setTimeout(ok, 3_000))
          asked.push(await tabs(w, r).ask(r.device, gate))
        } while (asked.length < 20 && waits.includes(asked.at(-1)!))
        return { retried, said: asked.at(-1) }
      }
    }
    /** One account and one gift, after the first press's gift was closed. */
    const oneOfEach = async (
      w: Awaited<ReturnType<typeof world>>,
      r: Reader
    ) => {
      expect([...net.contracts.keys()]).toEqual([r.contractId])
      expect(net.grantSends).toHaveLength(1)
      expect(net.grants.size).toBe(1)
      expect((await mine(w, r)).map((g) => g.status)).toEqual([
        'failed',
        'sent',
      ])
    }
    /** The reader signs in with the same passkey again. */
    const signedIn = async (
      w: Awaited<ReturnType<typeof world>>,
      r: Reader
    ): Promise<Reader> => {
      const sessionId = await w.t.run(async (ctx) => {
        const id = await ctx.db.insert('authSessions', {
          userId: r.userId,
          expirationTime: Date.now() + 864e5,
        })
        const made = (await ctx.db.get(id))!._creationTime
        await ctx.db.patch(r.rowId, { lastUsedAt: made })
        await bindFixtureSession(ctx, id)
        return id
      })
      return { ...r, sessionId }
    }
    /** Their account cost more than Quilltip pays, at every try. */
    const shut = async () => {
      const w = await world()
      vi.stubEnv('PASSKEY_REGISTRATION', 'open')
      const r = await reader(w, 1)
      net.simFeeDeploy = DEAR
      void w.t.action(internal.passkeyDeploy.deploy, { rowId: r.rowId })
      const first = tabs(w, r).ask()
      await run(14 * 60_000, 1_000)
      expect(await first).toBe('PRACTICE_ACCOUNT_FEE')
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'failed',
        attempts: 5,
        retrying: false,
        error: 'SPONSOR_FEE_OVER_CAP',
      })
      expect(net.deploySends).toEqual([])
      return { w, r }
    }

    it('no word while the network costs too much, and the word once it is low again', async () => {
      const { w, r } = await shut()
      const { word } = tabs(w, r)
      await checked(w, DEAR)
      expect(await word()).toBeUndefined()
      await checked(w, LOW)
      expect(await word()).toBe(passkeyOf(1))
      // Not an open account: its page asks for the account first.
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      expect((await as.query(api.balance.session))!.accountAddress).toBeNull()
      // Nothing is started or held by the word.
      expect(net.deploySends).toEqual([])
      expect((await mine(w, r)).map((g) => g.status)).toEqual(['failed'])
    })

    it('the start opens the account and gives the one gift', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      const r = await signedIn(w, before)
      const { word } = tabs(w, r)
      const started = startOf(w, r)()
      await run(300, 50)
      // Under way: nothing more is offered beside it.
      expect(await word()).toBeUndefined()
      await run(30_000, 100)
      expect(await started).toEqual({ retried: true, said: 'ALLOWED' })
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'deployed',
        contractId: before.contractId,
        attempts: 6,
      })
      await oneOfEach(w, r)
      expect(await word()).toBeUndefined()
    })

    it('two pages start at once: one account, one gift', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      const r = await signedIn(w, before)
      const both = [
        startOf(w, r)(),
        startOf(w, { ...r, device: 'cd'.repeat(32) })(),
      ]
      await run(80_000, 100)
      const said = (await Promise.all(both)).map((x) => x.said)
      expect(said.filter((x) => x === 'ALLOWED')).toHaveLength(1)
      expect(net.deploySends).toHaveLength(1)
      await oneOfEach(w, r)
    })

    it('one that will still be tried is not offered, and not opened twice', async () => {
      const w = await world()
      vi.stubEnv('PASSKEY_REGISTRATION', 'open')
      const r = await reader(w, 1)
      const { word } = tabs(w, r)
      net.simFeeDeploy = DEAR
      void w.t.action(internal.passkeyDeploy.deploy, { rowId: r.rowId })
      // Three tries failed, the next one is minutes away.
      await run(60_000, 100)
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'failed',
        retrying: true,
      })
      await checked(w, LOW)
      expect(await word()).toBeUndefined()
      // The next try is under way, or sent.
      for (let waited = 0; waited < 130; waited++) {
        if ((await accountOf(w, r)).stage === 'deploying') break
        await run(1_000, 50)
      }
      expect((await accountOf(w, r)).stage).toBe('deploying')
      expect(await word()).toBeUndefined()
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      expect(
        await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      ).toBe(false)
      await run(20_000, 100)
      expect((await accountOf(w, r)).stage).toBe('deployed')
      expect(net.deploySends).toHaveLength(1)
      expect(net.contracts.size).toBe(1)
    })

    it('it costs too much again at the press: nothing is sent, and the word goes', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      const r = await signedIn(w, before)
      const { word } = tabs(w, r)
      expect(await word()).toBe(passkeyOf(1))
      net.simFeeDeploy = DEAR
      const started = startOf(w, r)()
      await run(30_000, 100)
      expect(await started).toEqual({
        retried: true,
        said: 'PRACTICE_ACCOUNT_FEE',
      })
      expect(net.deploySends).toEqual([])
      expect(net.grantSends).toEqual([])
      expect((await accountOf(w, r)).retrying).toBe(false)
      await checked(w, DEAR)
      expect(await word()).toBeUndefined()
      // At most five tries in an hour, and none is left over by the last.
      for (let press = 2; press <= 7; press++) {
        const next = startOf(w, r)()
        await run(10_000, 100)
        expect(await next).toEqual({
          retried: press <= 5,
          said: 'PRACTICE_ACCOUNT_FEE',
        })
      }
      expect((await accountOf(w, r)).attempts).toBe(10)
      expect(net.deploySends).toEqual([])
    })

    it('the limits of a first gift hold: its connection, and the day', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      const r = await signedIn(w, before)
      const { word } = tabs(w, r)
      const secret = 'first gift fixture'
      vi.stubEnv('PASSKEY_GATE_SECRET', secret)
      vi.stubEnv('CONVEX_CLOUD_URL', 'https://example.convex.cloud')
      const over = async (ip: string) =>
        (await gateFor(
          new Request('https://example.test/api/practice/first', {
            headers: { 'x-vercel-forwarded-for': ip },
          }),
          'practice-first',
          { VERCEL: '1', PASSKEY_GATE_SECRET: secret }
        ))!
      const home = await over('192.0.2.1')
      const daily = practiceConfig(process.env).dailyBudgetStroops.toString()
      await w.t.run((ctx) =>
        ctx.db.insert('practiceFirstConnections', {
          caller: home.caller,
          day: new Date(home.at).toISOString().slice(0, 10),
          reservedStroops: daily,
        })
      )
      const started = startOf(w, r)(home)
      await run(30_000, 100)
      expect(await started).toEqual({
        retried: true,
        said: 'PRACTICE_CONNECTION_LIMIT',
      })
      expect(net.grantSends).toEqual([])
      // Its account is open now: the word goes on, for the gift alone.
      expect(await word()).toBe(passkeyOf(1))
      // The day's money is given out.
      await w.t.run(async (ctx) => {
        const day = new Date().toISOString().slice(0, 10)
        const row = await ctx.db
          .query('practiceDays')
          .filter((q) => q.eq(q.field('day'), day))
          .first()
        if (row) await ctx.db.patch(row._id, { givenStroops: daily })
        else
          await ctx.db.insert('practiceDays', {
            day,
            givenStroops: daily,
          } as never)
      })
      expect(await word()).toBeUndefined()
      const late = tabs(w, r).ask(r.device, await over('198.51.100.7'))
      await run(5_000, 100)
      expect(await late).toBe('PRACTICE_BUSY')
      expect(net.grantSends).toEqual([])
    })

    it('stopped by another cause: the start waits for the new try, not for the old answer', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      await w.t.run(async (ctx) => {
        const { account } = (await ctx.db.get(before.rowId))!
        await ctx.db.patch(before.rowId, {
          account: { ...account!, error: 'DEPLOY_STUCK' },
        })
      })
      const r = await signedIn(w, before)
      expect(await tabs(w, r).word()).toBe(passkeyOf(1))
      const started = startOf(w, r)()
      await run(30_000, 100)
      expect(await started).toEqual({ retried: true, said: 'ALLOWED' })
      await oneOfEach(w, r)
    })

    it('a new try that was lost: the word comes back, and one press opens the account', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      const r = await signedIn(w, before)
      const { word, ask } = tabs(w, r)
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      const asked = async () => {
        const said = ask()
        await run(5_000, 100)
        return said
      }
      net.lose = () => true
      expect(
        await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      ).toBe(true)
      await run(1_000, 100)
      expect(net.lost).toBe(1)
      net.lose = null
      expect(await word()).toBeUndefined()
      expect(await asked()).toBe('PRACTICE_ACCOUNT_WAITING')
      // No earlier than the last moment that try could still have run.
      await run(RETRY_LOST_MS - 60_000, 1_000)
      await checked(w, LOW)
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'failed',
        attempts: 5,
        retrying: true,
      })
      expect(await word()).toBeUndefined()
      expect(await asked()).toBe('PRACTICE_ACCOUNT_WAITING')
      await run(60_000, 1_000)
      expect(await word()).toBe(passkeyOf(1))
      // A page that still waits for that try hears its end.
      expect(await asked()).toBe('PRACTICE_ACCOUNT_FAILED')
      expect(net.deploySends).toEqual([])
      // The start signs in with the passkey first.
      const started = startOf(w, await signedIn(w, r))()
      await run(300, 50)
      expect(await word()).toBeUndefined()
      await run(30_000, 100)
      expect(await started).toEqual({ retried: true, said: 'ALLOWED' })
      expect(net.deploySends).toHaveLength(1)
      await oneOfEach(w, r)
    })

    it('a new try that waits in line, however long, is not lost', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      const r = await signedIn(w, before)
      const { word, ask } = tabs(w, r)
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      const other = await reader(w, 2)
      await w.t.run((ctx) =>
        ctx.db.insert('sendTurns', {
          account: 'sponsor',
          ref: other.contractId,
          run: { kind: 'deploy', rowId: other.rowId },
          rank: 1,
          askedAt: Date.now(),
          heldAt: Date.now(),
        })
      )
      await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      await run(1_000, 100)
      const early = Date.now() - RETRY_LOST_MS - 60_000
      await w.t.run(async (ctx) => {
        const { account } = (await ctx.db.get(r.rowId))!
        await ctx.db.patch(r.rowId, {
          account: { ...account!, updatedAt: early },
        })
      })
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'failed',
        retrying: true,
        updatedAt: early,
      })
      expect(await word()).toBeUndefined()
      const said = ask()
      await run(1_000, 100)
      expect(await said).toBe('PRACTICE_ACCOUNT_WAITING')
      expect(net.deploySends).toEqual([])
      // Its turn comes: opened once.
      await run(60_000, 100)
      expect(await accountOf(w, r)).toMatchObject({
        stage: 'deployed',
        attempts: 6,
      })
      expect(net.contracts.get(r.contractId)).toBeDefined()
    })

    it('an address that holds something else: no word, and no gift after a new try', async () => {
      const { w, r: before } = await shut()
      await checked(w, LOW)
      await w.t.run(async (ctx) => {
        const { account } = (await ctx.db.get(before.rowId))!
        await ctx.db.patch(before.rowId, {
          account: { ...account!, error: 'NOT_OUR_CREATION' },
        })
      })
      net.contracts.set(before.contractId, 1)
      const r = await signedIn(w, before)
      expect(await tabs(w, r).word()).toBeUndefined()
      const as = w.t.withIdentity({ subject: `${r.userId}|${r.sessionId}` })
      expect(
        await as.mutation(api.passkeyAccountStore.retryMyAccount, {})
      ).toBe(true)
      // At once, before the new try has found it again.
      const early = tabs(w, r).ask()
      await run(30_000, 100)
      expect(await early).toBe('PRACTICE_NOT_PASSKEY')
      expect(net.deploySends).toEqual([])
      expect(net.grantSends).toEqual([])
      expect(await tabs(w, r).word()).toBeUndefined()
    })

    it.each([
      [
        'another way to sign in',
        (w: Loose, r: Reader) =>
          w.t.run((ctx: Loose) =>
            ctx.db.insert('authAccounts', {
              userId: r.userId,
              provider: 'password',
              providerAccountId: 'mail',
            })
          ),
      ],
      [
        'a wallet for its address',
        (w: Loose, r: Reader) =>
          w.t.run((ctx: Loose) =>
            ctx.db.patch(r.userId, {
              stellarAddress: Keypair.random().publicKey(),
              stellarAddressVerifiedAt: Date.now(),
              stellarAddressVerifiedNetwork: PASS,
            })
          ),
      ],
      [
        'practice money that is off',
        () => void vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false'),
      ],
      [
        'new accounts that are off',
        () => void vi.stubEnv('PASSKEY_REGISTRATION', 'closed'),
      ],
    ] as [string, (w: Loose, r: Reader) => unknown][])(
      'no word with %s',
      async (_, change) => {
        const { w, r } = await shut()
        await checked(w, LOW)
        expect(await tabs(w, r).word()).toBe(passkeyOf(1))
        await change(w, r)
        expect(await tabs(w, r).word()).toBeUndefined()
      }
    )
  })
})
