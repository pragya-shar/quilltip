/// <reference types="vite/client" />
/**
 * The practice treasury's actions (convex/practice.ts) end to end against a
 * fake RPC node: the readiness check that fails closed, the public answer,
 * a grant's record before its send, what the client is told, and how the
 * reconciler closes grants. Each test names the rule it proves.
 */
import { signedInFixture } from './fixtures/liveCaller'
import { bindFixtureSession } from './fixtures/passkeySession'
import { setTimeout as nodeSetTimeout } from 'node:timers'
import { convexTest } from 'convex-test'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'

type SendMode = 'pending' | 'error' | 'bad_seq' | 'try_again' | 'throws'
type GetMode = 'not_found' | 'success' | 'failed'
type Union = { type: string } & Record<string, unknown>

const node = vi.hoisted(() => ({
  send: 'pending' as SendMode,
  /** The last sequence number the treasury has used. */
  sequence: '1',
  /** The sequence number of each transaction sent. */
  sequences: [] as string[],
  get: 'success' as GetMode,
  closeTime: 0,
  oldestCloseTime: 0,
  balance: '2000000000',
  grantor: true,
  minDeposit: BigInt(10_000_000),
  /** The Tab's grant limits; null when none are set. */
  grantLimits: BigInt(1_000_000_000_000) as bigint | null,
  /** One limit set apart from the others. */
  limitOf: {} as Record<string, bigint>,
  /** The `grant_limits` read answers an error, or throws. */
  grantLimitsFails: null as null | 'error' | 'throw',
  configThrows: false,
  /** A contract error code for a grant simulation: every one, or raises only. */
  tabRefuses: null as null | { code: number; raiseOnly?: boolean },
  /**
   * What the Tab's `is_granted_key(reader, 0)` answers; any other key id
   * answers false. `nonbool` answers a number.
   */
  grantedKeyZero: false as boolean | 'error' | 'throw' | 'nonbool',
  /** The key ids `is_granted_key` was asked for. */
  grantedKeyAsks: [] as number[],
  rpcThrows: '',
  /**
   * The next treasury balance read waits until `until`, then fails
   * (`throw`, a network error), answers an empty treasury (`low`), or
   * answers as without the hold (`pass`).
   */
  hold: null as null | { until: Promise<void>; then: 'throw' | 'low' | 'pass' },
  /** Each RPC client's bound per request (ms), in the order made. */
  timeouts: [] as (number | undefined)[],
  /**
   * The node takes each send at once but answers it this late (ms); a
   * client with a shorter bound gets a timeout error instead.
   */
  sendDelayMs: 0,
  /** The bound of the client each send went through. */
  sendTimeouts: [] as (number | undefined)[],
  sent: [] as string[],
  simulated: [] as string[],
  calls: [] as { name: string; args: unknown[] }[],
  ledgerReads: 0,
  /** The resource fee a grant's simulation answers (`grant_session`, `grant_gift`). */
  grantSimFee: 1_300_000,
  /**
   * What a confirmed transaction's answer carries: its place in the ledger
   * and each operation's events. None when null.
   */
  confirmedEvents: null as null | { order: number; ops: unknown[][] },
  reset() {
    this.confirmedEvents = null
    this.send = 'pending'
    this.sequence = '1'
    this.sequences = []
    this.get = 'success'
    this.closeTime = 0
    this.oldestCloseTime = 0
    this.balance = '2000000000'
    this.grantor = true
    this.minDeposit = BigInt(10_000_000)
    this.grantLimits = BigInt(1_000_000_000_000)
    this.limitOf = {}
    this.grantLimitsFails = null
    this.configThrows = false
    this.tabRefuses = null
    this.grantedKeyZero = false
    this.grantedKeyAsks = []
    this.rpcThrows = ''
    this.hold = null
    this.timeouts = []
    this.sendDelayMs = 0
    this.sendTimeouts = []
    this.sent = []
    this.simulated = []
    this.calls = []
    this.ledgerReads = 0
    this.grantSimFee = 1_300_000
  },
}))

/** When on, the send's own read of the open alerts sees one; the reservation's does not. */
const alertAtSend = vi.hoisted(() => ({ on: false }))
/** When on, the send's signed record carries no upper time bound. */
const noTimeBound = vi.hoisted(() => ({ on: false }))
/** Every `markSigned` call: each is a signature about to be sent. */
const signs = vi.hoisted(() => ({ n: 0 }))
/**
 * When set, the first treasury account read after the next first grant's
 * simulation (the read just before signing) waits until `until`.
 */
const holdBeforeSign = vi.hoisted(() => ({
  armed: null as null | Promise<void>,
  simulated: false,
}))
vi.mock('../../convex/lib/firstTipStages', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  return {
    ...m,
    noteStage: (stage: string) => {
      if (stage === 'grant_simulated' && holdBeforeSign.armed) {
        holdBeforeSign.simulated = true
      }
      return (m.noteStage as (s: string) => void)(stage)
    },
  }
})
/** Runs right after a reservation is written, before the send's own checks. */
/** Runs inside `practiceStore.fail`, before its own read of the row. */
const beforeFail = vi.hoisted(() => ({
  run: null as null | ((ctx: { db: unknown }) => Promise<void>),
}))
/**
 * The first tip's prepare inside `grantFirst` (`practiceStore.
 * prepareFirstTip`): each call with the grant rows as they stood, and what
 * it answers (`answer`), or the real prepare when `answer` is null.
 */
const firstPrepare = vi.hoisted(() => ({
  calls: [] as {
    args: Record<string, unknown>
    grants: unknown[]
    at: number
  }[],
  answer: null as null | 'refuse' | Record<string, unknown>,
  /** What `refuse` says; null: an error with no code. */
  refusal: null as null | { code: string; tipRevision?: string },
}))
/** When each ask of the index wait (`practiceStore.indexedThrough`) came. */
const indexAsks = vi.hoisted(() => [] as number[])
/** Called with each read of a device's answer (`practiceStore.deviceReplay`). */
const onReplayRead = vi.hoisted(() => ({ run: null as null | (() => void) }))
const afterReserve = vi.hoisted(() => ({
  attempts: 0,
  run: null as
    | null
    | ((ctx: {
        db: { delete: (id: never) => Promise<void> }
      }) => unknown | Promise<unknown>),
}))
vi.mock('../../convex/practiceStore', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  const { internalMutation, internalQuery } =
    await import('../../convex/_generated/server')
  const { v } = await import('convex/values')
  const real = (m.alertState as { _handler: (...a: unknown[]) => unknown })
    ._handler
  const realReserve = (m.reserve as { _handler: (...a: unknown[]) => unknown })
    ._handler
  const realMarkSigned = (
    m.markSigned as { _handler: (...a: unknown[]) => unknown }
  )._handler
  const realFail = (m.fail as { _handler: (...a: unknown[]) => unknown })
    ._handler
  const realIndexed = (
    m.indexedThrough as { _handler: (...a: unknown[]) => unknown }
  )._handler
  const realReplay = (
    m.deviceReplay as { _handler: (...a: unknown[]) => unknown }
  )._handler
  const realPrepare = (
    m.prepareFirstTip as { _handler: (...a: unknown[]) => unknown }
  )._handler
  return {
    ...m,
    prepareFirstTip: internalMutation({
      handler: async (ctx, args: Record<string, unknown>) => {
        firstPrepare.calls.push({
          args,
          grants: await ctx.db.query('practiceGrants').collect(),
          at: Date.now(),
        })
        const a = firstPrepare.answer
        if (a === 'refuse') {
          if (!firstPrepare.refusal) throw new Error('no code')
          const { ConvexError } = await import('convex/values')
          throw new ConvexError(firstPrepare.refusal)
        }
        if (a) return a as never
        return realPrepare(ctx, args) as never
      },
    }),
    fail: internalMutation({
      handler: async (ctx, args: never) => {
        await beforeFail.run?.(ctx as never)
        return realFail(ctx, args) as never
      },
    }),
    markSigned: internalMutation({
      handler: async (ctx, args: { maxTime: number }) => {
        signs.n++
        return realMarkSigned(ctx, {
          ...args,
          ...(noTimeBound.on ? { maxTime: 0 } : {}),
        }) as never
      },
    }),
    reserve: internalMutation({
      handler: async (ctx, args: never) => {
        afterReserve.attempts++
        const r = await realReserve(ctx, args)
        await afterReserve.run?.(ctx as never)
        return r as never
      },
    }),
    deviceReplay: internalQuery({
      handler: async (ctx, args: never) => {
        onReplayRead.run?.()
        return realReplay(ctx, args) as never
      },
    }),
    indexedThrough: internalQuery({
      handler: async (ctx, args: never) => {
        indexAsks.push(Date.now())
        return realIndexed(ctx, args) as never
      },
    }),
    alertState: internalQuery({
      args: { now: v.number() },
      handler: async (ctx, args) =>
        alertAtSend.on
          ? {
              unexplained: 1,
              unindexed: 0,
              unexplainedEvents: ['e1'],
              unindexedHashes: [],
            }
          : (real(ctx, args) as never),
    }),
  }
})

/**
 * The account's deploy as the first grant runs it beside the gift
 * (`passkeyDeploy.deployAccount`): the real claim, then it waits for
 * `until` (the deploy's own steps are tested with the sponsor).
 */
const deployBeside = vi.hoisted(() => ({
  calls: [] as { ask?: { signBy: number; stop: AbortSignal } }[],
  ran: [] as string[],
  until: Promise.resolve() as Promise<void>,
}))
vi.mock('../../convex/passkeyDeploy', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  const { internal } = await import('../../convex/_generated/api')
  return {
    ...m,
    deployAccount: async (
      ctx: { runMutation: (f: unknown, a: unknown) => Promise<unknown> },
      rowId: string,
      opts: { ask?: { signBy: number; stop: AbortSignal } } = {}
    ) => {
      deployBeside.calls.push(opts)
      // The claim the real run makes for the ask (`passkeyDeploy`).
      const target = await ctx.runMutation(
        internal.passkeyAccountStore.claimDeploy,
        { rowId, ...(opts.ask ? { firstOnly: true, inline: true } : {}) }
      )
      if (!target) return
      deployBeside.ran.push(rowId)
      await deployBeside.until
    },
  }
})

/**
 * The index's store for one transaction's own events
 * (`indexer.ingestOwnTransaction`, tested with the real handlers in
 * tab-grant.test.ts): here it marks the grant of that hash seen and
 * answers as `answer` says.
 */
const ownIngest = vi.hoisted(() => ({
  calls: [] as { txHash: string; events: { id: string; txHash: string }[] }[],
  answer: 'done' as 'done' | 'orphan' | 'stopped',
}))
vi.mock('../../convex/chain/indexer', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  const { internalMutation } = await import('../../convex/_generated/server')
  const { v } = await import('convex/values')
  return {
    ...m,
    ingestOwnTransaction: internalMutation({
      args: { txHash: v.string(), events: v.array(v.any()) },
      handler: async (ctx, args) => {
        ownIngest.calls.push(args)
        if (ownIngest.answer === 'stopped') return null
        // The grant's handler marks it seen before it finds the account
        // (`checkGrant`): an orphan leaves the grant seen too.
        for (const g of await ctx.db.query('practiceGrants').collect()) {
          if (g.txHash === args.txHash)
            await ctx.db.patch(g._id, { indexedAt: Date.now() })
        }
        // The real store applies all or nothing: an orphan undoes it all.
        if (ownIngest.answer === 'orphan')
          throw new (await import('convex/values')).ConvexError({
            code: 'OWN_EVENTS_NOT_APPLIED',
          })
        return {
          stored: args.events.length,
          duplicates: 0,
          skipped: 0,
          byResult: { done: args.events.length },
          maxEventId: null,
        }
      },
    }),
  }
})

/**
 * The held first tip's acceptance as the gift's own path asks for it
 * (`firstTips.acceptHold`): each call, with how many transactions the node
 * had been sent and how many first-tip prepares had run by then, and what
 * it answers (`answer`), or the real acceptance when null.
 */
const heldAccept = vi.hoisted(() => ({
  calls: [] as { holdId: string; sent: number; prepares: number }[],
  answer: null as null | 'throw' | Record<string, unknown>,
}))
vi.mock('../../convex/firstTips', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown>
  const real = m.acceptHold as (...a: unknown[]) => Promise<unknown>
  return {
    ...m,
    acceptHold: async (ctx: unknown, of: { holdId: string }) => {
      heldAccept.calls.push({
        holdId: of.holdId,
        sent: node.sent.length,
        prepares: firstPrepare.calls.length,
      })
      if (heldAccept.answer === 'throw') throw new Error('no answer')
      return heldAccept.answer ?? real(ctx, of)
    },
  }
})

/** Passkey registration's switch, as `passkeys.isRegistrationOpen` answers it. */
const registration = vi.hoisted(() => ({ open: true }))
vi.mock('../../convex/passkeys', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  isRegistrationOpen: () => registration.open,
}))

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const m = (await importOriginal()) as typeof import('@stellar/stellar-sdk')
  class Server {
    timeout: number | undefined
    constructor(
      public url: string,
      opts?: { timeout?: number }
    ) {
      node.timeouts.push(opts?.timeout)
      this.timeout = opts?.timeout
    }
    async getAccount(id: string) {
      const until = holdBeforeSign.armed
      if (until && holdBeforeSign.simulated) {
        holdBeforeSign.armed = null
        holdBeforeSign.simulated = false
        await until
      }
      return new m.Account(id, node.sequence)
    }
    async getAccountEntry() {
      if (node.rpcThrows) throw new Error(node.rpcThrows)
      const held = node.hold
      if (held) {
        node.hold = null
        await held.until
        if (held.then === 'throw') throw new Error('socket hang up')
        if (held.then === 'low') return { balance: '0' }
      }
      return { balance: node.balance }
    }
    async getHealth() {
      node.ledgerReads += 1
      return { status: 'healthy', latestLedger: 1000 }
    }
    async simulateTransaction(tx: { operations: { func?: unknown }[] }) {
      const func = tx.operations[0]?.func as Union | undefined
      const name =
        func?.type === 'hostFunctionTypeInvokeContract'
          ? String(
              (func.invokeContract as { functionName: unknown }).functionName
            )
          : 'other'
      node.simulated.push(name)
      if (name === 'is_granted_key') {
        const keyArgs = (
          func!.invokeContract as {
            args: import('@stellar/stellar-sdk').xdr.ScVal[]
          }
        ).args
        const keyId = Number(m.scValToNative(keyArgs[1]!))
        node.grantedKeyAsks.push(keyId)
        if (keyId !== 0) {
          return {
            id: '1',
            latestLedger: 1000,
            events: [],
            _parsed: true,
            result: { retval: m.nativeToScVal(false) },
          }
        }
        if (node.grantedKeyZero === 'throw') throw new Error('socket hang up')
        if (node.grantedKeyZero === 'nonbool') {
          return {
            id: '1',
            latestLedger: 1000,
            events: [],
            _parsed: true,
            result: { retval: m.nativeToScVal(1, { type: 'u32' }) },
          }
        }
        if (node.grantedKeyZero === 'error') {
          return {
            id: '1',
            latestLedger: 1000,
            events: [],
            _parsed: true,
            error: 'HostError: Error(WasmVm, MissingValue)',
          }
        }
        return {
          id: '1',
          latestLedger: 1000,
          events: [],
          _parsed: true,
          result: { retval: m.nativeToScVal(node.grantedKeyZero) },
        }
      }
      if (name === 'config' && node.configThrows) {
        throw new Error('socket hang up')
      }
      if (name === 'grant_limits' && node.grantLimitsFails === 'throw') {
        throw new Error('socket hang up')
      }
      if (name === 'grant_limits' && node.grantLimitsFails === 'error') {
        return {
          id: '1',
          latestLedger: 1000,
          events: [],
          _parsed: true,
          error: 'HostError: Error(WasmVm, MissingValue)',
        }
      }
      if (
        node.tabRefuses &&
        (name === 'grant_session' || name === 'grant_gift')
      ) {
        const args = (
          func!.invokeContract as {
            args: import('@stellar/stellar-sdk').xdr.ScVal[]
          }
        ).args
        const key = name === 'grant_gift' ? m.scValToNative(args[3]!) : null
        const raise = Array.isArray(key) && key[0] === 'Raise'
        if (!node.tabRefuses.raiseOnly || raise) {
          return {
            id: '1',
            latestLedger: 1000,
            events: [],
            _parsed: true,
            error: `HostError: Error(Contract, #${node.tabRefuses.code})`,
          }
        }
      }
      if (func?.type === 'hostFunctionTypeInvokeContract') {
        const args = (func.invokeContract as { args: unknown[] }).args
        node.calls.push({ name, args })
      }
      const retval =
        name === 'has_role'
          ? node.grantor
            ? m.nativeToScVal(0, { type: 'u32' })
            : m.xdr.ScVal.scvVoid()
          : name === 'grant_session' || name === 'grant_gift'
            ? m.nativeToScVal(0, { type: 'u32' })
            : name === 'grant_limits'
              ? node.grantLimits === null
                ? m.xdr.ScVal.scvVoid()
                : m.xdr.ScVal.scvMap(
                    ['daily_cap', 'key_cap', 'reader_cap'].map(
                      (k) =>
                        new m.xdr.ScMapEntry({
                          key: m.xdr.ScVal.scvSymbol(k),
                          val: m.nativeToScVal(
                            node.limitOf[k] ?? node.grantLimits,
                            { type: 'i128' }
                          ),
                        })
                    )
                  )
              : name === 'config'
                ? m.xdr.ScVal.scvMap([
                    new m.xdr.ScMapEntry({
                      key: m.xdr.ScVal.scvSymbol('min_deposit'),
                      val: m.nativeToScVal(node.minDeposit, { type: 'i128' }),
                    }),
                  ])
                : m.xdr.ScVal.scvVoid()
      const fee =
        name === 'grant_session' || name === 'grant_gift'
          ? node.grantSimFee
          : 1_300_000
      return {
        _parsed: true,
        id: '1',
        latestLedger: 1000,
        events: [],
        minResourceFee: String(fee),
        transactionData: new m.SorobanDataBuilder().setResourceFee(BigInt(fee)),
        result: { auth: [], retval },
      }
    }
    async sendTransaction(tx: { hash(): Uint8Array; sequence: string }) {
      const hash = Buffer.from(tx.hash()).toString('hex')
      node.sent.push(hash)
      node.sequences.push(tx.sequence)
      node.sendTimeouts.push(this.timeout)
      if (node.sendDelayMs > 0) {
        const late =
          this.timeout !== undefined && this.timeout < node.sendDelayMs
        const ms = late ? this.timeout! : node.sendDelayMs
        await new Promise((r) => setTimeout(r, ms))
        if (late) throw new Error(`timeout of ${ms}ms exceeded`)
      }
      if (node.send === 'throws') throw new Error('socket hang up')
      if (node.send === 'try_again') return { status: 'TRY_AGAIN_LATER', hash }
      if (node.send === 'bad_seq') {
        return {
          status: 'ERROR',
          hash,
          errorResult: { result: { type: 'txBadSeq' } },
        }
      }
      return { status: node.send === 'error' ? 'ERROR' : 'PENDING', hash }
    }
    async getTransaction() {
      if (node.get === 'not_found')
        return {
          status: 'NOT_FOUND',
          latestLedger: 900,
          latestLedgerCloseTime: String(node.closeTime),
          oldestLedgerCloseTime: String(node.oldestCloseTime),
        }
      return {
        status: node.get === 'success' ? 'SUCCESS' : 'FAILED',
        ledger: 1001,
        resultXdr: { feeCharged: 1_337_066 },
        returnValue: m.nativeToScVal(0, { type: 'u32' }),
        ...(node.confirmedEvents
          ? {
              applicationOrder: node.confirmedEvents.order,
              events: {
                contractEventsXdr: node.confirmedEvents.ops,
                transactionEventsXdr: [],
              },
            }
          : {}),
      }
    }
  }
  return { ...m, rpc: { ...m.rpc, Server } }
})

import {
  Keypair,
  StrKey,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import schema from '../../convex/schema'
import { api, internal } from '../../convex/_generated/api'
import { readChainEnv } from '../../convex/lib/chain/env'
import { HOLD_LIFE_MS } from '../../convex/lib/chain/firstTipHold'
import { renewalMessage } from '../../lib/balance/renewal'
import {
  GRANT_FEE_CAP,
  practiceConfig,
  type GrantResult,
} from '../../convex/practice'
import { GRANT_FEE_COMMIT } from '../../convex/lib/practiceConfig'
import { endOtherUses } from '../../convex/lib/passkey/stopOthers'
import { tokensFor } from '../../convex/lib/practiceTokens'
import { refillRoom } from '../../convex/practiceStore'
import { KEY_UNPROTECTED_MESSAGE } from '../../convex/lib/chain/keyProtection'
import { loadOnce } from './loadOnce'
import { gateFor } from '../../lib/passkey/routeGate'
import { pageOf } from './fixtures/pageCaller'
import { notTheCaller, wholeStore } from './fixtures/wholeStore'

const modules = loadOnce(import.meta.glob('../../convex/**/*.ts'))
const PASSPHRASE = 'Test SDF Network ; September 2015'
const TAB = StrKey.encodeContract(Buffer.alloc(32, 21))
const READER = StrKey.encodeContract(Buffer.alloc(32, 7))
const DEVICE = 'ab'.repeat(32)
type T = ReturnType<typeof convexTest>

/** A throwaway key made for the test; its secret only reaches the stubbed env. */
let treasury = Keypair.random()

function env(over: Record<string, string | undefined>) {
  const base: Record<string, string | undefined> = {
    STELLAR_NETWORK: 'TESTNET',
    STELLAR_RPC_URL: 'http://127.0.0.1:9',
    PRACTICE_GRANTS_ENABLED: 'true',
    TAB_CONTRACT_ID: TAB,
    PRACTICE_TREASURY_PUBLIC_KEY: treasury.publicKey(),
    PRACTICE_TREASURY_SECRET: treasury.secret(),
    SPONSOR_ENABLED: 'true',
    SETTLEMENT_ENABLED: 'true',
    // No index runs here: a grant does not wait for one.
    PRACTICE_INDEX_WAIT_MS: '0',
    ...over,
  }
  for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v ?? '')
}

async function setup(over: Record<string, string | undefined> = {}) {
  node.reset()
  treasury = Keypair.random()
  // One setup's overrides never leak into the next.
  vi.unstubAllEnvs()
  env(over)
  const t = convexTest(schema, modules)
  const now = Date.now()
  await t.run(async (ctx) => {
    await ctx.db.insert('xlmPriceCache', {
      priceUsd: 0.1273,
      source: 'test',
      fetchedAt: now,
    } as never)
  })
  const id = await t.run((ctx) =>
    ctx.db.insert('users', {
      username: 'reader1',
      email: 'reader1@example.test',
      stellarAddress: READER,
      stellarAddressVerifiedAt: now,
      stellarAddressVerifiedNetwork: PASSPHRASE,
      createdAt: now,
      updatedAt: now,
    })
  )
  // The session the reader's passkey has just made (registration).
  const sessionId = await t.run(async (ctx) => {
    const sid = await ctx.db.insert('authSessions', {
      userId: id,
      expirationTime: now + 86_400_000,
    })
    const made = (await ctx.db.get(sid))!._creationTime
    await ctx.db.insert('passkeyCredentials', {
      userId: id,
      credentialId: 'cred-reader1',
      publicKey: 'pk',
      publicKeyRaw: '04'.padEnd(130, '0'),
      userHandle: 'handle',
      rpId: 'localhost',
      counter: 0,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: READER,
        salt: '00'.repeat(32),
        deployer: 'G',
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        updatedAt: made,
      },
      createdAt: made,
      lastUsedAt: made,
    })
    // The account signs in with this passkey only.
    await ctx.db.insert('authAccounts', {
      userId: id,
      provider: 'passkey',
      providerAccountId: 'cred-reader1',
    })
    await bindFixtureSession(ctx, sid)
    return sid
  })
  return {
    t,
    id,
    sessionId,
    as: pageOf(t, `${id}|${sessionId}`),
  }
}

async function outcome(p: Promise<unknown>) {
  try {
    return { code: 'ALLOWED', message: '', value: await p }
  } catch (e) {
    const data = (e as { data?: { code?: string; message?: string } }).data
    return {
      code: data?.code ?? 'THROWN',
      message: data?.message ?? String((e as Error).message),
      value: null,
    }
  }
}

const first = (as: ReturnType<T['withIdentity']>) =>
  outcome(
    as.action(api.practice.grantFirst, {
      extractable: false,
      devicePublicKey: DEVICE,
    })
  )
const grants = (t: T) =>
  t.run(async (ctx) => ctx.db.query('practiceGrants').collect())
const given = (t: T) =>
  t.run(async (ctx) =>
    (await ctx.db.query('practiceDays').collect()).map((d) => d.givenStroops)
  )

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('no network in tests')))
  )
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

it('checks the connection before signing and lets a lost reply replay even without a proof', async () => {
  const secret = 'first gift action fixture'
  const { as, t } = await setup({
    PASSKEY_GATE_SECRET: secret,
    CONVEX_CLOUD_URL: 'https://example.convex.cloud',
    PRACTICE_DAILY_BUDGET_STROOPS: '2000000000',
  })
  const gate = (await gateFor(
    new Request('https://example.test/api/practice/first', {
      headers: { 'x-vercel-forwarded-for': '192.0.2.1' },
    }),
    'practice-first',
    { VERCEL: '1', PASSKEY_GATE_SECRET: secret }
  ))!
  const day = new Date(gate.at).toISOString().slice(0, 10)
  const counter = await t.run((ctx) =>
    ctx.db.insert('practiceFirstConnections', {
      caller: gate.caller,
      day,
      reservedStroops: '500000000',
    })
  )
  const args = { devicePublicKey: DEVICE, extractable: false, gate }
  expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
  await expect(as.action(api.practice.grantFirst, args)).rejects.toMatchObject({
    data: {
      code: 'PRACTICE_CONNECTION_LIMIT',
      resetAt: Date.parse(day + 'T00:00:00Z') + 86400000,
    },
  })
  expect(node.sent).toHaveLength(0)
  expect(await grants(t)).toHaveLength(0)
  expect(await given(t)).toEqual([])
  await t.run((ctx) => ctx.db.delete(counter))
  const saved = await as.action(api.practice.grantFirst, args)
  expect((await first(as)).value).toMatchObject({ txHash: saved.txHash })
  expect(node.sent).toEqual([saved.txHash])
  expect(await grants(t)).toHaveLength(1)
  expect(
    (await t.run((ctx) => ctx.db.query('practiceFirstConnections').unique()))
      ?.reservedStroops
  ).toBe(saved.amount)
})

it.each([
  ['paused', 'PRACTICE_PAUSED'],
  ['without a price', 'PRACTICE_PRICE_UNAVAILABLE'],
] as const)(
  'practice money %s: nothing is kept of that ask, and once it is back an ask that arrives late gets the one gift',
  async (what, code) => {
    const { as, t } = await setup()
    if (what === 'paused') vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    const price = await t.run(async (ctx) => {
      const row = (await ctx.db.query('xlmPriceCache').unique())!
      if (what === 'without a price') await ctx.db.delete(row._id)
      return { priceUsd: row.priceUsd, source: row.source }
    })
    expect((await first(as)).code).toBe(code)
    expect(node.sent).toHaveLength(0)
    expect(await grants(t)).toHaveLength(0)
    expect(await given(t)).toEqual([])
    // It is back: the reader's new press, then the old press's own ask, which
    // was on its way all this time.
    if (what === 'paused') vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    else
      await t.run((ctx) =>
        ctx.db.insert('xlmPriceCache', { ...price, fetchedAt: Date.now() })
      )
    const gift = (await first(as)).value as { txHash: string; amount: string }
    const kept = await given(t)
    expect((await first(as)).value).toMatchObject({ txHash: gift.txHash })
    // The same, had that press used another key.
    const other = await outcome(
      as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(other.code).toBe('PRACTICE_ALREADY_STARTED')
    expect(node.sent).toEqual([gift.txHash])
    expect(await grants(t)).toHaveLength(1)
    expect(kept).toEqual([gift.amount])
    expect(await given(t)).toEqual(kept)
  }
)

it.each([
  ['the network refuses it', 'SPONSOR_SEND_REFUSED'],
  ['it fails on the network', 'SPONSOR_TX_FAILED'],
] as const)(
  'the transaction of a first gift, and %s: the first tip is offered again, and the next asks get one gift',
  async (what, code) => {
    const { as, t } = await setup({ PASSKEY_REGISTRATION: 'open' })
    await t.action(internal.practice.checkReadiness, {})
    await t.run((ctx) =>
      ctx.db.insert('signerReadiness', {
        service: 'sponsor',
        ready: true,
        readyUntil: Date.now() + 600_000,
        failed: [],
        warnings: [],
        fingerprint: 'sponsor',
        checkedAt: Date.now(),
      })
    )
    const offered = async () =>
      (await as.query(api.balance.session))!.practice.first ?? null
    const statuses = async () => (await grants(t)).map((g) => g.status)
    if (what === 'it fails on the network') node.get = 'failed'
    else node.send = 'error'
    expect((await first(as)).code).toBe(code)
    expect(await statuses()).toEqual(['failed'])
    expect(await offered()).toBe('cred-reader1')
    node.get = 'success'
    node.send = 'pending'
    // The next press, and one that was on its way all this time.
    const gift = (await first(as)).value as { txHash: string; amount: string }
    expect(await offered()).toBeNull()
    expect((await first(as)).value).toMatchObject({ txHash: gift.txHash })
    // The same, had that press used another key.
    const other = await outcome(
      as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(other.code).toBe('PRACTICE_ALREADY_STARTED')
    expect((await statuses()).filter((s) => s !== 'failed')).toEqual(['sent'])
    // What the failed one had taken was given back.
    expect(await given(t)).toEqual([gift.amount])
  }
)

it('refuses an extractable or undeclared practice key before attempting a reservation', async () => {
  const { as } = await setup()
  const args = { devicePublicKey: DEVICE, extractable: true }
  const before = afterReserve.attempts
  for (const fn of [
    api.practice.grantFirst,
    api.practice.grantDaily,
    api.practice.grantKey,
  ]) {
    expect((await outcome(as.action(fn, args))).code).toBe(
      'TAB_KEY_UNPROTECTED'
    )
  }
  expect(
    (
      await outcome(
        as.action(api.practice.grantDaily, { devicePublicKey: DEVICE })
      )
    ).code
  ).toBe('TAB_KEY_UNPROTECTED')
  expect(afterReserve.attempts).toBe(before)
})

/** The reader's open Tab with an unspent practice gift. */
async function withGift(s: Awaited<ReturnType<typeof setup>>) {
  const chain = readChainEnv()
  await s.t.run(async (ctx) => {
    const user = (await ctx.db.query('users').first())!
    await ctx.db.insert('tabAccounts', {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      userId: user._id,
      readerAddress: READER,
      tabContractId: TAB,
      settledSinceBalance: [],
      confirmedBalance: '50000000',
      gift: '50000000',
      outstanding: '0',
      acceptedToday: '0',
      acceptedDay: '2026-11-27',
      status: 'OPEN',
      pendingKeys: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
  })
}

describe('a first or renewed key with no protection flag', () => {
  /** What a refused grant must not leave: rows, a given amount or a job. */
  const traces = (t: T) =>
    t.run(async (ctx) => ({
      grants: (await ctx.db.query('practiceGrants').collect()).length,
      given: (await ctx.db.query('practiceDays').collect()).map(
        (d) => d.givenStroops
      ),
      jobs: (await ctx.db.system.query('_scheduled_functions').collect())
        .length,
    }))
  const flags = [
    ['no flag', {}],
    ['extractable true', { extractable: true }],
  ] as const

  it.each(flags)(
    'a first grant with %s gets the coded refusal and leaves nothing; with false it is granted',
    async (_, flag) => {
      const { t, as } = await setup()
      const before = await traces(t)
      const reserves = afterReserve.attempts
      const sent = node.sent.length
      const refused = await outcome(
        as.action(api.practice.grantFirst, {
          devicePublicKey: DEVICE,
          ...flag,
        })
      )
      expect(refused).toMatchObject({
        code: 'TAB_KEY_UNPROTECTED',
        message: KEY_UNPROTECTED_MESSAGE,
      })
      expect(await traces(t)).toEqual(before)
      expect(afterReserve.attempts).toBe(reserves)
      expect(node.sent).toHaveLength(sent)
      expect((await first(as)).code).toBe('ALLOWED')
      expect(await grants(t)).toHaveLength(1)
    }
  )

  it.each(flags)(
    'a key for a new phone with %s gets the coded refusal and leaves nothing; with false it is granted',
    async (_, flag) => {
      const s = await setup()
      expect((await first(s.as)).code).toBe('ALLOWED')
      await withGift(s)
      const before = await traces(s.t)
      const reserves = afterReserve.attempts
      const sent = node.sent.length
      const refused = await outcome(
        s.as.action(api.practice.grantKey, {
          devicePublicKey: 'cd'.repeat(32),
          ...flag,
        })
      )
      expect(refused).toMatchObject({
        code: 'TAB_KEY_UNPROTECTED',
        message: KEY_UNPROTECTED_MESSAGE,
      })
      expect(await traces(s.t)).toEqual(before)
      expect(afterReserve.attempts).toBe(reserves)
      expect(node.sent).toHaveLength(sent)
      const key = await outcome(
        s.as.action(api.practice.grantKey, {
          extractable: false,
          devicePublicKey: 'cd'.repeat(32),
        })
      )
      expect(key.code).toBe('ALLOWED')
      expect((await grants(s.t)).filter((g) => g.kind === 'key')).toHaveLength(
        1
      )
    }
  )
})

describe('an ask for another account than the one signed in', () => {
  const KEY = 'cd'.repeat(32)
  /** Another reader of this browser. */
  const another = (t: T) =>
    t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'reader2',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
  const TIP = { requestId: 'press-1', articleId: 'a1', amountCents: 100 }

  // `unnamed`: the code of an ask with no name. An older page shows the
  // sentence it has for it, and the reader reads that nothing was sent.
  it.each([
    [
      'a first gift',
      api.practice.grantFirst,
      { tip: TIP },
      false,
      'ALLOWED',
      'WRONG_ACCOUNT',
    ],
    [
      'a key for another phone',
      api.practice.grantKey,
      {},
      true,
      'ALLOWED',
      'PRACTICE_PAUSED',
    ],
    [
      'a renewal only',
      api.practice.grantKey,
      { renewOnly: true },
      true,
      'PRACTICE_NOT_RENEWABLE',
      'PRACTICE_PAUSED',
    ],
    [
      'practice money again',
      api.practice.grantDaily,
      {},
      true,
      'PRACTICE_TODAY_USED',
      'WRONG_ACCOUNT',
    ],
  ] as const)(
    '%s: refused before any count, row, job or send, and with its own name it is answered',
    async (_what, fn, more, started, its, unnamed) => {
      const s = await setup()
      if (started) {
        expect((await first(s.as)).code).toBe('ALLOWED')
        await withGift(s)
      }
      const other = await another(s.t)
      const ask = (over: Record<string, unknown>) =>
        outcome(
          s.as.action(fn, {
            devicePublicKey: started ? KEY : DEVICE,
            extractable: false,
            ...more,
            ...over,
          } as never)
        )
      const store = await wholeStore(s.t)
      const chain = {
        sent: [...node.sent],
        simulated: [...node.simulated],
        calls: node.calls.length,
        ledgerReads: node.ledgerReads,
        signs: signs.n,
        reserves: afterReserve.attempts,
      }
      for (const [what, forAccount] of notTheCaller(other)) {
        const code = forAccount === undefined ? unnamed : 'WRONG_ACCOUNT'
        // The name is looked at first: nothing else of the ask is judged.
        for (const extractable of [false, true])
          expect(
            [what, extractable, (await ask({ forAccount, extractable })).code],
            what
          ).toEqual([what, extractable, code])
      }
      expect(await wholeStore(s.t)).toEqual(store)
      expect({
        sent: node.sent,
        simulated: node.simulated,
        calls: node.calls.length,
        ledgerReads: node.ledgerReads,
        signs: signs.n,
        reserves: afterReserve.attempts,
      }).toEqual(chain)
      // The same ask, with the name of the reader who is signed in: the
      // answer it has without this rule.
      expect((await ask({})).code).toBe(its)
    }
  )
})

describe('a grant before the passkey account is deployed', () => {
  beforeEach(() => {
    // Each test runs the checks itself. The test backend would otherwise run
    // the first one too, at once, beside the test's own.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      run: () => void,
      ms?: number
    ) =>
      String(run).includes('scheduler.timerFired()')
        ? undefined
        : nodeSetTimeout(run, ms)) as never)
  })
  afterEach(() => {
    vi.mocked(globalThis.setTimeout).mockRestore()
  })
  /** The sponsor's own record of this address's deploy. */
  async function deployCall(
    t: T,
    status: 'submitting' | 'pending' | 'sent' | 'failed' = 'pending',
    over: {
      reader?: string
      call?: 'deploy' | 'open_session'
      /** Unix seconds: the send's time bound. */
      maxTime?: number
    } = {}
  ) {
    await t.run((ctx) =>
      ctx.db.insert('sponsoredCalls', {
        requestId: `r-${Math.random()}`,
        reader: over.reader ?? READER,
        call: over.call ?? 'deploy',
        amount: '0',
        key: null,
        keyId: null,
        status,
        entries: [],
        maxExpiration: 0,
        feeStroops: '0',
        // `submitting`: claimed, nothing signed yet, so no hash.
        ...(status === 'submitting' ? {} : { txHash: 'd'.repeat(64) }),
        ...(over.maxTime ? { maxTime: over.maxTime } : {}),
        day: new Date().toISOString().slice(0, 10),
        expiresAt: Date.now() + 60_000,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
  }
  /** The user has a passkey account row at READER, not yet deployed. */
  async function notDeployed(
    t: T,
    stage: 'pending' | 'deploying' | 'failed' = 'pending',
    createdAt = Date.now()
  ) {
    // The first check's own wait for the deploy's send: none, unless the
    // test says so (`duringTheWait`).
    vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '0')
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.patch(user._id, {
        stellarAddress: null,
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      })
      // The reader's own passkey row (`setup`), now not deployed.
      const row = (await ctx.db
        .query('passkeyCredentials')
        .filter((q) => q.eq(q.field('userId'), user._id))
        .first())!
      await ctx.db.patch(row._id, {
        account: {
          ...row.account!,
          contractId: READER,
          stage,
          attempts: 1,
          updatedAt: Date.now(),
        },
        createdAt,
      })
    })
  }
  /** The deploy is recorded: the account is the user's verified address. */
  async function deployed(t: T) {
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'deployed' },
      })
      await ctx.db.patch(user._id, {
        stellarAddress: READER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    })
  }
  const continuations = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query('_scheduled_functions').collect()).filter(
        (f) => f.name.includes('sendWhenDeployed')
      )
    )

  it('reserves at once, sends nothing, answers pending, and schedules the send', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_PENDING')
    const rows = await grants(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ status: 'pending', reader: READER })
    expect(rows[0]!.txHash).toBeUndefined()
    expect(node.sent).toEqual([])
    expect(node.simulated).toEqual([])
    expect(await continuations(t)).toHaveLength(1)
    // Asking again: still pending, no second reservation, and still one
    // continuation (the forced close depends on it).
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    expect(await grants(t)).toHaveLength(1)
    expect(await continuations(t)).toHaveLength(1)
  })

  it('the session gone while the send waits: SIGN_IN_AGAIN on the row, its amount given back, nothing sent', async () => {
    const { t, as, sessionId } = await setup()
    await notDeployed(t)
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    const grantId = (await grants(t))[0]!._id
    // The reader signs out: Convex Auth deletes the session.
    await t.run((ctx) => ctx.db.delete(sessionId))
    await deployed(t)
    await t.action(internal.practice.sendWhenDeployed, {
      grantId,
      attempt: 2,
    })
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'SIGN_IN_AGAIN',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
  })

  it("another device's stop while the send waits: SIGN_IN_AGAIN on the row, its amount given back once, nothing signed or sent", async () => {
    const { t, id, as, sessionId } = await setup()
    await notDeployed(t)
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    const grantId = (await grants(t))[0]!._id
    const held = (await grants(t))[0]!.amount
    expect(await given(t)).toEqual([held])
    // The reader's other browser, signed in earlier, asks for the stop.
    await t.run((ctx) => endOtherUses(ctx, { userId: id, sessionId: null }))
    expect(await t.run((ctx) => ctx.db.get(sessionId))).not.toBeNull()
    await deployed(t)
    signs.n = 0
    for (const attempt of [2, 3]) {
      await t.action(internal.practice.sendWhenDeployed, { grantId, attempt })
      expect((await grants(t))[0]).toMatchObject({
        status: 'failed',
        error: 'SIGN_IN_AGAIN',
      })
      expect(await given(t)).toEqual(['0'])
    }
    expect(signs.n).toBe(0)
    expect(node.sent).toEqual([])
    // A sign-in after the stop gets the gift.
    const again = await t.run(async (ctx) => {
      const now = Date.now() + 1_000
      const credential = await ctx.db.query('passkeyCredentials').unique()
      await ctx.db.patch(credential!._id, { lastUsedAt: now })
      const sid = await ctx.db.insert('authSessions', {
        userId: id,
        expirationTime: now + 86_400_000,
      })
      await bindFixtureSession(ctx, sid)
      return sid
    })
    expect((await first(as)).code).toBe('SIGN_IN_AGAIN')
    const g = await first(pageOf(t, `${id}|${again}`))
    expect(g.code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
    expect(await given(t)).toEqual([held])
  })

  /** Each continuation's delay and attempt, in the order scheduled. */
  const schedule = async (t: T) =>
    (await continuations(t))
      .sort((a, b) => a._creationTime - b._creationTime)
      .map((f) => ({
        delay:
          (f as unknown as { scheduledTime: number }).scheduledTime -
          f._creationTime,
        attempt: (f.args[0] as { attempt: number }).attempt,
      }))
  const near = (ms: number, want: number) =>
    expect(Math.abs(ms - want)).toBeLessThan(500)

  it('the first check comes at once, the next 5 are 2 s apart, and every later one 15 s apart', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    await first(as)
    const grantId = (await grants(t))[0]!._id
    let s = await schedule(t)
    expect(s).toHaveLength(1)
    expect(s[0]!.attempt).toBe(1)
    near(s[0]!.delay, 0)
    for (let attempt = 1; attempt <= 7; attempt++) {
      await t.action(internal.practice.sendWhenDeployed, { grantId, attempt })
    }
    s = await schedule(t)
    expect(s.map((x) => x.attempt)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    for (const x of s.slice(1, 6)) near(x.delay, 2_000)
    for (const x of s.slice(6)) near(x.delay, 15_000)
    expect(node.sent).toEqual([])
  })

  it('a deploy recorded 7 s after the reservation: the grant is sent at the next check, within one short step', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    await first(as)
    const grantId = (await grants(t))[0]!._id
    // Follow the schedule as the scheduler would, on its own clock.
    const DEPLOYED_AT = 7_000
    let clock = 0
    let attempt = 1
    let deployedNow = false
    for (;;) {
      const next = (await schedule(t)).find((x) => x.attempt === attempt)!
      clock += next.delay
      if (!deployedNow && clock >= DEPLOYED_AT) {
        await deployed(t)
        deployedNow = true
      }
      await t.action(internal.practice.sendWhenDeployed, { grantId, attempt })
      if (node.sent.length > 0) break
      attempt++
      expect(attempt).toBeLessThan(10)
    }
    expect(node.sent).toHaveLength(1)
    expect((await grants(t))[0]!.status).toBe('sent')
    expect(attempt).toBe(5)
    expect(clock - DEPLOYED_AT).toBeLessThanOrEqual(2_000)
  })

  it('a deploy never recorded: one continuation at a time, 41 checks in 535 s, then closed as before', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    const grantId = (await grants(t))[0]!._id
    let checks = 0
    let waited = 0
    for (;;) {
      const s = await schedule(t)
      // Each check schedules at most the next one: never two continuations
      // for the same attempt, and only the newest one is still to run.
      expect(new Set(s.map((x) => x.attempt)).size).toBe(s.length)
      expect(s.map((x) => x.attempt)).toEqual(
        Array.from({ length: s.length }, (_, i) => i + 1)
      )
      if (s.length === checks) break
      const next = s[s.length - 1]!
      waited += next.delay
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: next.attempt,
      })
      checks++
      expect(checks).toBeLessThanOrEqual(41)
    }
    expect(checks).toBe(41)
    expect(Math.abs(waited - 535_000)).toBeLessThan(41 * 500)
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_DEPLOY_WAIT',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
  })

  it('the continuation sends only once the deploy is recorded, then the grant answers again', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    await first(as)
    const grantId = (await grants(t))[0]!._id
    // Not deployed yet: it waits and checks again.
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 1 })
    expect(node.sent).toEqual([])
    expect((await continuations(t)).length).toBeGreaterThanOrEqual(2)
    await deployed(t)
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 2 })
    expect(node.sent).toHaveLength(1)
    expect(node.calls.find((c) => c.name === 'grant_session')).toBeDefined()
    const row = (await grants(t))[0]!
    expect(row.status).toBe('sent')
    // The same browser asking again gets that grant.
    const again = await first(as)
    expect(again.code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
  })

  it('a deploy signed for its send: the grant is sent before the deploy is recorded, and no tip can use it until then', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    const grantId = (await grants(t))[0]!._id
    await deployCall(t)
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 1 })
    expect(node.sent).toHaveLength(1)
    expect((await grants(t))[0]).toMatchObject({
      status: 'sent',
      reader: READER,
    })
    // Sent once, with no check left to run after this one.
    expect(await continuations(t)).toHaveLength(1)
    // The account is still opening: the same browser waits, it is not told
    // that its practice money is ready.
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    await deployed(t)
    expect((await first(as)).code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
    expect(await grants(t)).toHaveLength(1)
  })

  it.each([
    ['claimed and not signed', 'submitting', {}],
    ['failed', 'failed', {}],
    ['of another address', 'pending', { reader: TAB }],
    ['another call of this account', 'pending', { call: 'open_session' }],
  ] as const)(
    'a deploy record %s does not let the grant go',
    async (_name, status, over) => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await first(as)
      const grantId = (await grants(t))[0]!._id
      await deployCall(t, status, over)
      for (const attempt of [1, 2]) {
        await t.action(internal.practice.sendWhenDeployed, { grantId, attempt })
      }
      expect(node.sent).toEqual([])
      expect((await grants(t))[0]!.status).toBe('pending')
    }
  )

  /** Runs the first check with a wait, and `then` once the grant is simulated. */
  async function duringTheWait(
    t: T,
    waitMs: number,
    then: () => Promise<unknown>
  ) {
    vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', String(waitMs))
    const grantId = (await grants(t))[0]!._id
    const run = t.action(internal.practice.sendWhenDeployed, {
      grantId,
      attempt: 1,
    })
    await vi.waitFor(() => expect(node.simulated).toContain('grant_session'), {
      timeout: 3_000,
    })
    // Prepared, and neither signed nor sent.
    expect(node.sent).toEqual([])
    expect((await grants(t))[0]!.txHash).toBeUndefined()
    await then()
    await run
  }

  it('the first check prepares the grant during the deploy and signs it when the deploy is signed', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    await duringTheWait(t, 4_000, () => deployCall(t))
    expect(node.sent).toHaveLength(1)
    expect(
      node.simulated.filter((name) => name === 'grant_session')
    ).toHaveLength(2) // the readiness check's probe, and the grant itself
    expect((await grants(t))[0]!.status).toBe('sent')
    expect(await continuations(t)).toHaveLength(1)
  })

  it('another gift lands during the wait: this one is signed with the next sequence number', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    await duringTheWait(t, 4_000, async () => {
      node.sequence = '2'
      await deployCall(t)
    })
    expect(node.sequences).toEqual(['3'])
    expect((await grants(t))[0]!.status).toBe('sent')
  })

  it('a deploy not signed within the first check: nothing is signed, the reservation stays, one next check', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    await duringTheWait(t, 300, async () => {})
    expect(node.sent).toEqual([])
    const row = (await grants(t))[0]!
    expect(row.status).toBe('pending')
    expect(row.txHash).toBeUndefined()
    const s = await schedule(t)
    expect(s.map((x) => x.attempt)).toEqual([1, 2])
    near(s[1]!.delay, 2_000)
  })

  describe('with a first wait, the ask itself runs the first check', () => {
    /** Asks for the first grant with a first wait, and `then` once it is
     * prepared; answers what the ask answered. */
    async function askDuringTheWait(
      as: ReturnType<T['withIdentity']>,
      waitMs: number,
      then: () => Promise<unknown>
    ) {
      vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', String(waitMs))
      const asked = first(as)
      await vi.waitFor(
        () => expect(node.simulated).toContain('grant_session'),
        { timeout: 3_000 }
      )
      // Prepared, and neither signed nor sent.
      expect(node.sent).toEqual([])
      await then()
      return asked
    }

    it('signed once the deploy is signed: one send from the ask, and the second check is scheduled after the wait', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      const g = await askDuringTheWait(as, 4_000, () => deployCall(t))
      // Sent, and the account is still opening: no tip can be accepted
      // from it yet, so the reader waits, as when asking again.
      expect(g.code).toBe('PRACTICE_PENDING')
      expect(node.sent).toHaveLength(1)
      const row = (await grants(t))[0]!
      expect(row.status).toBe('sent')
      // No first check scheduled: only the second, after the wait.
      const s = await schedule(t)
      expect(s.map((x) => x.attempt)).toEqual([2])
      near(s[0]!.delay, 4_000 + 2_000)
      // The second check finds it sent, and sends nothing.
      await t.action(internal.practice.sendWhenDeployed, {
        grantId: row._id,
        attempt: 2,
      })
      expect(node.sent).toHaveLength(1)
      await deployed(t)
      expect((await first(as)).code).toBe('ALLOWED')
      expect(node.sent).toHaveLength(1)
      expect(await grants(t)).toHaveLength(1)
    })

    it('the deploy recorded by the time the grant is confirmed: the ask answers the grant', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      const g = await askDuringTheWait(as, 4_000, async () => {
        await deployCall(t)
        await deployed(t)
      })
      expect(g.code).toBe('ALLOWED')
      expect(g.value).toMatchObject({ txHash: node.sent[0], keyId: 0 })
      expect(node.sent).toHaveLength(1)
    })

    it('the deploy not signed within the wait: nothing signed, the ask answers pending, and the second check sends it', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      const g = await askDuringTheWait(as, 300, async () => {})
      expect(g.code).toBe('PRACTICE_PENDING')
      expect(node.sent).toEqual([])
      const row = (await grants(t))[0]!
      expect(row.status).toBe('pending')
      expect(row.txHash).toBeUndefined()
      const s = await schedule(t)
      expect(s.map((x) => x.attempt)).toEqual([2])
      near(s[0]!.delay, 300 + 2_000)
      await deployCall(t)
      await t.action(internal.practice.sendWhenDeployed, {
        grantId: row._id,
        attempt: 2,
      })
      expect(node.sent).toHaveLength(1)
      expect((await grants(t))[0]!.status).toBe('sent')
    })

    it('the second check runs while the ask still waits: one of them signs, the other leaves it, one send', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      const g = await askDuringTheWait(as, 4_000, async () => {
        await deployCall(t)
        const grantId = (await grants(t))[0]!._id
        await t.action(internal.practice.sendWhenDeployed, {
          grantId,
          attempt: 2,
        })
      })
      // The account is still opening: the reader waits, whichever sent it.
      expect(g.code).toBe('PRACTICE_PENDING')
      expect(node.sent).toHaveLength(1)
      const row = (await grants(t))[0]!
      expect(row).toMatchObject({ status: 'sent', txHash: node.sent[0] })
      expect(await grants(t)).toHaveLength(1)
      // Its amount counted once.
      expect(await given(t)).toEqual([row.amount])
    })

    it('a run that signed nothing never closes the grant another run signed', async () => {
      const { t, as } = await setup()
      await notDeployed(t)
      await first(as)
      const grantId = (await grants(t))[0]!._id
      await t.run((ctx) => ctx.db.patch(grantId, { txHash: 'a'.repeat(64) }))
      // Not forced, or forced with another hash: left open.
      for (const over of [{}, { force: true, txHash: 'b'.repeat(64) }]) {
        await t.mutation(internal.practiceStore.fail, {
          grantId,
          error: 'PRACTICE_FAILED',
          ...over,
          now: Date.now(),
        })
        expect((await grants(t))[0]).toMatchObject({
          status: 'pending',
          txHash: 'a'.repeat(64),
        })
      }
      // Forced with its own hash: closed.
      await t.mutation(internal.practiceStore.fail, {
        grantId,
        error: 'SPONSOR_TX_FAILED',
        force: true,
        txHash: 'a'.repeat(64),
        now: Date.now(),
      })
      expect((await grants(t))[0]!.status).toBe('failed')
    })

    it('a read that fails before anything is signed: the ask answers pending, the grant stays open, and the second check sends the one gift', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '4000')
      node.hold = { until: Promise.resolve(), then: 'throw' }
      const g = await first(as)
      // Not "Nothing was sent", which the page takes as final.
      expect(g.code).toBe('PRACTICE_PENDING')
      expect(node.sent).toEqual([])
      const row = (await grants(t))[0]!
      expect(row.status).toBe('pending')
      expect(row.txHash).toBeUndefined()
      expect(row.signClaim).toBeUndefined()
      // The second check carries on.
      await deployCall(t)
      await t.action(internal.practice.sendWhenDeployed, {
        grantId: row._id,
        attempt: 2,
      })
      expect(node.sent).toHaveLength(1)
      expect((await grants(t))[0]!.status).toBe('sent')
      await deployed(t)
      expect((await first(as)).code).toBe('ALLOWED')
      expect(node.sent).toHaveLength(1)
      expect(await grants(t)).toHaveLength(1)
    })

    it.each([
      ['fails', 'throw'],
      ['answers an empty treasury', 'low'],
    ] as const)(
      'the ask hangs on a read, the second check sends the gift, then the read %s: the ask answers pending, and the gift stays sent',
      async (_name, then) => {
        const { t, as } = await setup()
        await notDeployed(t, 'deploying')
        vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '4000')
        let release = () => {}
        node.hold = { until: new Promise((r) => (release = r)), then }
        const asked = first(as)
        await vi.waitFor(() => expect(node.hold).toBeNull(), {
          timeout: 3_000,
        })
        await deployCall(t)
        const grantId = (await grants(t))[0]!._id
        await t.action(internal.practice.sendWhenDeployed, {
          grantId,
          attempt: 2,
        })
        expect(node.sent).toHaveLength(1)
        release()
        expect((await asked).code).toBe('PRACTICE_PENDING')
        const row = (await grants(t))[0]!
        expect(row).toMatchObject({ status: 'sent', txHash: node.sent[0] })
        expect(await given(t)).toEqual([row.amount])
      }
    )

    it('the deploy on its way, but the ask past its wait: the ask signs nothing, and the second check sends it', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '300')
      signs.n = 0
      let release = () => {}
      node.hold = { until: new Promise((r) => (release = r)), then: 'pass' }
      const asked = first(as)
      await vi.waitFor(() => expect(node.hold).toBeNull(), { timeout: 3_000 })
      await deployCall(t)
      await new Promise((r) => nodeSetTimeout(r, 600))
      release()
      expect((await asked).code).toBe('PRACTICE_PENDING')
      expect(signs.n).toBe(0)
      expect(node.sent).toEqual([])
      const row = (await grants(t))[0]!
      expect(row).toMatchObject({ status: 'pending' })
      expect(row.txHash).toBeUndefined()
      expect(row.signClaim).toBeUndefined()
      await t.action(internal.practice.sendWhenDeployed, {
        grantId: row._id,
        attempt: 2,
      })
      expect(node.sent).toHaveLength(1)
    })

    it('two checks at once, both past the wait for the deploy: the one that claims first signs, the other signs nothing', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await first(as)
      const grantId = (await grants(t))[0]!._id
      await deployCall(t)
      // Ready already, so the read held below is the send's own.
      await t.action(internal.practice.checkReadiness, {})
      signs.n = 0
      // The first check is held just before it signs, while the second
      // runs through.
      let release = () => {}
      holdBeforeSign.armed = new Promise((r) => (release = r))
      const held = t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 2,
      })
      await vi.waitFor(() => expect(holdBeforeSign.armed).toBeNull(), {
        timeout: 3_000,
      })
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 3,
      })
      release()
      await held
      expect(signs.n).toBe(1)
      expect(node.sent).toHaveLength(1)
      expect((await grants(t))[0]).toMatchObject({
        status: 'sent',
        txHash: node.sent[0],
      })
    })

    it('a live claim of another run: this check signs nothing and looks again; a claim left by a run that stopped is taken over', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await first(as)
      const grantId = (await grants(t))[0]!._id
      await deployCall(t)
      await t.run((ctx) =>
        ctx.db.patch(grantId, {
          signClaim: 'another-run',
          signClaimAt: Date.now(),
        })
      )
      signs.n = 0
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 2,
      })
      expect(signs.n).toBe(0)
      expect(node.sent).toEqual([])
      expect((await grants(t))[0]!.status).toBe('pending')
      expect((await schedule(t)).map((x) => x.attempt)).toContain(3)
      // That run stopped: its claim is older than the claim's life.
      await t.run((ctx) =>
        ctx.db.patch(grantId, { signClaimAt: Date.now() - 16_000 })
      )
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 3,
      })
      expect(signs.n).toBe(1)
      expect(node.sent).toHaveLength(1)
      expect((await grants(t))[0]!.status).toBe('sent')
    })

    it('the claim: one run at a time, given back by its holder only, and only the claiming run records a signature', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await first(as)
      const grantId = (await grants(t))[0]!._id
      const now = Date.now()
      const claim = (c: string, at = now) =>
        t.mutation(internal.practiceStore.claimToSign, {
          grantId,
          claim: c,
          now: at,
        })
      const release = (c: string) =>
        t.mutation(internal.practiceStore.releaseClaim, { grantId, claim: c })
      expect(await claim('a', now - 16_000)).toEqual({ ok: true })
      expect((await grants(t))[0]!.signClaimAt).toBeGreaterThanOrEqual(now)
      expect(await claim('b')).toEqual({ ok: false, why: 'busy' })
      expect(await claim('a')).toEqual({ ok: true })
      await release('b')
      expect(await claim('b')).toEqual({ ok: false, why: 'busy' })
      await release('a')
      expect(await claim('b')).toEqual({ ok: true })
      // Clock skew in either action cannot age a live claim.
      expect(await claim('c', now + 60_000)).toEqual({
        ok: false,
        why: 'busy',
      })
      await t.run((ctx) =>
        ctx.db.patch(grantId, { signClaimAt: Date.now() - 16_000 })
      )
      expect(await claim('c')).toEqual({ ok: true })
      // The late holder cannot fail the reservation of its successor.
      expect(
        (
          await outcome(
            t.mutation(internal.practiceStore.markSigned, {
              grantId,
              txHash: 'd'.repeat(64),
              maxTime: Math.floor(now / 1000) + 60,
              claim: 'b',
              beforeSign: true,
              now,
            })
          )
        ).code
      ).toBe('PRACTICE_BAD_STATE')
      expect((await grants(t))[0]).toMatchObject({
        signClaim: 'c',
        status: 'pending',
      })
      const sign = (c?: string) =>
        outcome(
          t.mutation(internal.practiceStore.markSigned, {
            grantId,
            txHash: 'e'.repeat(64),
            maxTime: Math.floor(now / 1000) + 60,
            ...(c ? { claim: c } : {}),
            now,
          })
        )
      expect((await sign()).code).toBe('PRACTICE_BAD_STATE')
      expect((await sign('b')).code).toBe('PRACTICE_BAD_STATE')
      expect((await sign('c')).code).toBe('ALLOWED')
      expect((await grants(t))[0]!.txHash).toBe('e'.repeat(64))
      // Signed: nothing more to claim, and the claim stays with the hash.
      expect(await claim('d', now + 60_000)).toEqual({
        ok: false,
        why: 'closed',
      })
      await release('c')
      expect((await grants(t))[0]!.signClaim).toBe('c')
    })

    it('the node takes the gift but answers its send after 2 s: the ask follows it to its result, with no wait for the reconciler', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      node.sendDelayMs = 2_000
      const g = await askDuringTheWait(as, 4_000, () => deployCall(t))
      // The account is still opening: the reader waits, as when asking again.
      expect(g.code).toBe('PRACTICE_PENDING')
      // The send is bounded as a check's reads are, not as the ask's.
      expect(node.sendTimeouts).toEqual([10_000])
      expect(node.sent).toHaveLength(1)
      expect((await grants(t))[0]).toMatchObject({
        status: 'sent',
        txHash: node.sent[0],
      })
      await deployed(t)
      expect((await first(as)).code).toBe('ALLOWED')
      expect(node.sent).toHaveLength(1)
    })

    describe.each([
      ['on its way', 'pending'],
      ['landed', 'sent'],
    ] as const)(
      'the deploy beside the gift, %s, recorded a moment after it',
      (_state, status) => {
        const inBound = () => Math.floor(Date.now() / 1000) + 60
        /** The ask's answer, and how long after the deploy was signed (the
         * gift goes at once) it came. */
        async function answerAfterGift(
          as: ReturnType<T['withIdentity']>,
          t: T,
          maxTime: number | undefined,
          recordAfterMs: number | null
        ) {
          let signedAt = 0
          const g = await askDuringTheWait(as, 4_000, async () => {
            await deployCall(t, status, maxTime ? { maxTime } : {})
            signedAt = Date.now()
            if (recordAfterMs === null) return
            void vi
              .waitFor(() => expect(node.sent).toHaveLength(1), {
                timeout: 3_000,
              })
              .then(async () => {
                await new Promise((r) => nodeSetTimeout(r, recordAfterMs))
                await deployed(t)
              })
          })
          return { g, afterSignMs: Date.now() - signedAt }
        }

        it('inside its time bound: the answer waits for its record, and allows', async () => {
          const { t, as } = await setup()
          await notDeployed(t, 'deploying')
          const { g } = await answerAfterGift(as, t, inBound(), 400)
          expect(g.code).toBe('ALLOWED')
          expect(node.sent).toHaveLength(1)
        })

        it('not recorded within the wait: answers pending once the wait is over, never later', async () => {
          const { t, as } = await setup()
          await notDeployed(t, 'deploying')
          // The clock stands still once the gift is sent, and only the wait
          // moves it: by each sleep it asks for, and 20 ms for each read.
          const reads: number[] = []
          const realNow = Date.now.bind(Date)
          let clock: number | null = null
          const now = vi.spyOn(Date, 'now').mockImplementation(() => {
            if (node.sent.length > 0) clock ??= realNow()
            return clock ?? realNow()
          })
          const timers = vi.mocked(globalThis.setTimeout)
          const usual = timers.getMockImplementation()!
          timers.mockImplementation(((run: () => void, ms?: number) => {
            const asleep = reads.length > 0
            if (!asleep || !ms || ms > 150) return usual(run, ms)
            return nodeSetTimeout(() => {
              clock! += ms
              run()
            }, 0)
          }) as never)
          onReplayRead.run = () => {
            reads.push(clock!)
            clock! += 20
          }
          onTestFinished(() => {
            onReplayRead.run = null
            now.mockRestore()
          })
          const { g } = await answerAfterGift(as, t, inBound(), null)
          const answeredAt = Date.now()
          expect(g.code).toBe('PRACTICE_PENDING')
          expect(node.sent).toHaveLength(1)
          // A read at once, then one 150 ms after each: the last sleep is cut,
          // so the last read starts at the bound, and nothing comes after it.
          const start = reads[0]!
          expect(reads.map((at) => at - start)).toEqual([
            0, 170, 340, 510, 680, 850, 1_020, 1_190, 1_360, 1_500,
          ])
          expect(answeredAt - start).toBe(1_520)
        })

        it.each([
          ['no time bound', undefined],
          ['past its time bound', Math.floor(Date.now() / 1000) - 1],
        ])(
          'a deploy with %s cannot land soon: no wait, the answer is pending at once',
          async (_name, maxTime) => {
            const { t, as } = await setup()
            await notDeployed(t, 'deploying')
            const { g, afterSignMs } = await answerAfterGift(
              as,
              t,
              maxTime,
              null
            )
            expect(g.code).toBe('PRACTICE_PENDING')
            expect(node.sent).toHaveLength(1)
            expect(afterSignMs).toBeLessThan(1_000)
          }
        )
      }
    )

    it('a send whose answer is lost: the ask follows its hash to the result, with no wait for the reconciler', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      node.send = 'throws'
      const g = await askDuringTheWait(as, 4_000, () => deployCall(t))
      expect(g.code).toBe('PRACTICE_PENDING')
      expect(node.sent).toHaveLength(1)
      expect((await grants(t))[0]).toMatchObject({
        status: 'sent',
        txHash: node.sent[0],
      })
      expect(await given(t)).toEqual([(await grants(t))[0]!.amount])
    })

    it('each read is bounded: the ask tighter than its second check', async () => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await askDuringTheWait(as, 300, async () => {})
      expect(node.timeouts).toContain(1_500)
      const grantId = (await grants(t))[0]!._id
      await deployCall(t)
      node.timeouts = []
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 2,
      })
      expect(node.timeouts).toContain(10_000)
      expect(node.sent).toHaveLength(1)
    })

    describe("the account's first deploy, run by the ask beside the gift", () => {
      beforeEach(() => {
        deployBeside.calls = []
        deployBeside.ran = []
        deployBeside.until = Promise.resolve()
      })
      /** The passkey row, its first deploy not claimed yet. */
      async function firstAttempt(
        t: T,
        over: Record<string, unknown> = {}
      ): Promise<Id<'passkeyCredentials'>> {
        await notDeployed(t, 'pending')
        return t.run(async (ctx) => {
          const row = (await ctx.db.query('passkeyCredentials').first())!
          await ctx.db.patch(row._id, {
            account: { ...row.account!, attempts: 0, ...over },
          })
          return row._id
        })
      }

      it('not claimed yet: the ask claims it and runs it beside the gift, and answers only once the deploy is done', async () => {
        const { t, as } = await setup()
        const rowId = await firstAttempt(t)
        vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '4000')
        let release = () => {}
        deployBeside.until = new Promise((r) => (release = r))
        let answered = false
        const asked = first(as).then((g) => {
          answered = true
          return g
        })
        await vi.waitFor(() => expect(deployBeside.ran).toEqual([rowId]), {
          timeout: 3_000,
        })
        // Claimed by the ask: the scheduled run finds it held.
        const row = await t.run((ctx) => ctx.db.get(rowId))
        expect(row!.account).toMatchObject({ stage: 'deploying', attempts: 1 })
        expect(
          await t.mutation(internal.passkeyAccountStore.claimDeploy, { rowId })
        ).toBeNull()
        // The deploy is signed for its send; the gift goes beside it.
        await deployCall(t)
        await vi.waitFor(() => expect(node.sent).toHaveLength(1), {
          timeout: 3_000,
        })
        await deployed(t)
        await new Promise((r) => nodeSetTimeout(r, 200))
        // The gift is in: the ask has told its deploy to stop waiting
        // (bounded by the ask: reads, signature deadline), and waits for
        // that run to end before it answers.
        const ask = deployBeside.calls[0]!.ask!
        expect(ask.stop.aborted).toBe(true)
        expect(ask.signBy).toBeGreaterThan(0)
        expect(answered).toBe(false)
        release()
        expect((await asked).code).toBe('ALLOWED')
        expect(node.sent).toHaveLength(1)
        expect(deployBeside.ran).toHaveLength(1)
      })

      it.each([
        [
          'already claimed by the scheduled run',
          { stage: 'deploying', attempts: 1 },
        ],
        ['a retry, not the first attempt', { attempts: 1 }],
        ['failed', { stage: 'failed' }],
      ])('%s: the ask leaves the deploy alone', async (_name, over) => {
        const { t, as } = await setup()
        await firstAttempt(t, over)
        vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '300')
        await first(as)
        expect(deployBeside.calls).toEqual([])
        expect(deployBeside.ran).toEqual([])
      })

      it('the claim for the first attempt only: an attempt already made, or a failed one, is not claimed', async () => {
        const { t } = await setup()
        const rowId = await firstAttempt(t, { attempts: 1 })
        const claim = () =>
          t.mutation(internal.passkeyAccountStore.claimDeploy, {
            rowId,
            firstOnly: true,
          })
        expect(await claim()).toBeNull()
        await t.run(async (ctx) => {
          const row = (await ctx.db.get(rowId))!
          await ctx.db.patch(rowId, {
            account: { ...row.account!, stage: 'failed', attempts: 0 },
          })
        })
        expect(await claim()).toBeNull()
        await t.run(async (ctx) => {
          const row = (await ctx.db.get(rowId))!
          await ctx.db.patch(rowId, {
            account: { ...row.account!, stage: 'pending', attempts: 0 },
          })
        })
        expect(await claim()).toMatchObject({ attempts: 1 })
        expect(await claim()).toBeNull()
      })

      it.each(['SPONSOR_SECRET', 'SPONSOR_PUBLIC_KEY'])(
        'a treasury key equal to %s: the ask runs no deploy and reserves nothing, so the deploy and the gift never share a source account',
        async (name) => {
          const { t, as } = await setup()
          await firstAttempt(t)
          vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '4000')
          vi.stubEnv(
            name,
            name === 'SPONSOR_PUBLIC_KEY'
              ? treasury.publicKey()
              : treasury.secret()
          )
          expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
          expect(deployBeside.calls).toEqual([])
          expect(await grants(t)).toEqual([])
          expect(node.sent).toEqual([])
        }
      )
    })

    it.each([
      ['another treasury transaction took its sequence number', 'bad_seq'],
      ['the node takes no more from the treasury now', 'try_again'],
    ] as const)(
      '%s: nothing queued, the ask answers pending, and the next ask sends the one gift',
      async (_name, send) => {
        const { t, as } = await setup()
        await notDeployed(t, 'deploying')
        node.send = send
        const g = await askDuringTheWait(as, 4_000, () => deployCall(t))
        // Not a refusal: the page asks again, as for any pending answer.
        expect(g.code).toBe('PRACTICE_PENDING')
        expect(node.sent).toHaveLength(1)
        const closed = (await grants(t))[0]!
        expect(closed).toMatchObject({
          status: 'failed',
          error: 'SPONSOR_SEND_REFUSED',
          txHash: node.sent[0],
        })
        // Its amount and fee given back: the node charged nothing.
        expect(closed.feeStroops ?? '0').toBe('0')
        expect(await given(t)).toEqual(['0'])
        // The second check finds it closed, and sends nothing.
        await t.action(internal.practice.sendWhenDeployed, {
          grantId: closed._id,
          attempt: 2,
        })
        expect(node.sent).toHaveLength(1)
        // The page's next ask: a new reservation, sent at once beside the
        // signed deploy, with the treasury's next sequence number.
        node.send = 'pending'
        expect((await first(as)).code).toBe('PRACTICE_PENDING')
        expect(node.sent).toHaveLength(2)
        const rows = await grants(t)
        expect(rows.map((r) => r.status)).toEqual(['failed', 'sent'])
        await deployed(t)
        expect((await first(as)).code).toBe('ALLOWED')
        // One gift in all: the first transaction was never queued.
        expect(node.sent).toHaveLength(2)
        expect(await given(t)).toEqual([rows[1]!.amount])
      }
    )
  })

  it.each([
    [
      'the deploy fails for good',
      'PRACTICE_ACCOUNT_FAILED',
      (t: T) => notDeployed(t, 'failed'),
    ],
    [
      'the account moves to another address',
      'PRACTICE_NOT_PASSKEY',
      (t: T) =>
        t.run(async (ctx) => {
          const row = (await ctx.db.query('passkeyCredentials').first())!
          await ctx.db.patch(row._id, {
            account: { ...row.account!, stage: 'conflict' },
          })
        }),
    ],
    [
      'the reader signs out, then the deploy is signed',
      'SIGN_IN_AGAIN',
      async (t: T) => {
        await t.run(async (ctx) => {
          const row = (await ctx.db.query('practiceGrants').first())!
          await ctx.db.delete(row.sessionId!)
        })
        await deployCall(t)
      },
    ],
    [
      'an alert opens, then the deploy is signed',
      'PRACTICE_NOT_READY',
      async (t: T) => {
        // A real alert row: the claim before signing reads the alerts
        // itself, in the same step that claims the grant.
        await t.run((ctx) =>
          ctx.db.insert('practiceUnexplained', {
            eventId: 'e1',
            txHash: 'f'.repeat(64),
            event: 'gift_granted',
            funder: treasury.publicKey(),
            reader: READER,
            amount: '1',
            ledger: 1,
            reason: 'no_record',
            seenAt: Date.now(),
          })
        )
        await deployCall(t)
      },
    ],
  ])(
    '%s during the wait: nothing is signed and the reservation closes with %s',
    async (_name, code, change) => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await first(as)
      try {
        await duringTheWait(t, 4_000, () => change(t))
      } finally {
        alertAtSend.on = false
      }
      expect(node.sent).toEqual([])
      expect((await grants(t))[0]).toMatchObject({
        status: 'failed',
        error: code,
      })
      expect(await given(t)).toEqual(['0'])
    }
  )

  it.each([
    ['for good', {}, 'PRACTICE_ACCOUNT_FAILED'],
    [
      'because its fee is over the cap',
      { error: 'SPONSOR_FEE_OVER_CAP', retrying: true },
      'PRACTICE_ACCOUNT_FEE',
    ],
    ['with a retry to come', { retrying: true }, 'PRACTICE_PENDING'],
  ])(
    'the gift lands and the deploy fails %s: the reader is told so, and the retry opens the same address',
    async (_name, over, code) => {
      const { t, as } = await setup()
      await notDeployed(t, 'deploying')
      await first(as)
      const grantId = (await grants(t))[0]!._id
      await deployCall(t)
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 1,
      })
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('passkeyCredentials').first())!
        await ctx.db.patch(row._id, {
          account: { ...row.account!, stage: 'failed', ...over },
        })
      })
      expect((await first(as)).code).toBe(code)
      await deployed(t)
      expect((await first(as)).code).toBe('ALLOWED')
      // One gift in all.
      expect(node.sent).toHaveLength(1)
      expect(await grants(t)).toHaveLength(1)
    }
  )

  it('a deploy that is not recorded by the 41st check closes the reservation and gives its amount back', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    const grantId = (await grants(t))[0]!._id
    // The check before the last still waits.
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 40 })
    expect((await grants(t))[0]!.status).toBe('pending')
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 41 })
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_DEPLOY_WAIT',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
  })

  it('a hash written after the reconciler read the unsigned grant: the reconciler leaves it open', async () => {
    const { t, as } = await setup()
    await notDeployed(t, 'deploying')
    await first(as)
    const grantId = (await grants(t))[0]!._id
    // Unsigned for longer than the reconciler allows.
    await t.run((ctx) =>
      ctx.db.patch(grantId, { updatedAt: Date.now() - 601_000 })
    )
    // The send signs it between the reconciler's read and its close.
    beforeFail.run = async (ctx) => {
      const db = ctx.db as {
        patch: (id: unknown, v: Record<string, unknown>) => Promise<void>
      }
      await db.patch(grantId, { txHash: 'signed-after-the-read' })
    }
    try {
      await t.action(internal.practice.reconcile, {})
    } finally {
      beforeFail.run = null
    }
    expect((await grants(t))[0]).toMatchObject({
      status: 'pending',
      txHash: 'signed-after-the-read',
    })
  })

  it('an account row that no longer names the reserved address closes it', async () => {
    const { t, as } = await setup()
    await notDeployed(t)
    await first(as)
    const grantId = (await grants(t))[0]!._id
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'conflict' },
      })
    })
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 1 })
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_NOT_PASSKEY',
    })
    expect(node.sent).toEqual([])
  })

  it.each([
    ['still being deployed', false],
    ['deployed there, and verified', true],
  ])(
    'the account row moves to a new address while the send waits (%s): closed, nothing sent to either address',
    async (_name, deployedThere) => {
      const { t, as } = await setup()
      await notDeployed(t)
      await first(as)
      const grantId = (await grants(t))[0]!._id
      const moved = StrKey.encodeContract(Buffer.alloc(32, 8))
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('passkeyCredentials').first())!
        await ctx.db.patch(row._id, {
          account: {
            ...row.account!,
            contractId: moved,
            stage: deployedThere ? 'deployed' : 'pending',
          },
        })
        if (deployedThere) {
          const user = (await ctx.db.query('users').first())!
          await ctx.db.patch(user._id, {
            stellarAddress: moved,
            stellarAddressVerifiedAt: Date.now(),
            stellarAddressVerifiedNetwork: PASSPHRASE,
          })
        }
      })
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 2,
      })
      expect(await t.run((ctx) => ctx.db.get(grantId))).toMatchObject({
        status: 'failed',
        error: 'PRACTICE_NOT_PASSKEY',
      })
      expect(node.sent).toEqual([])
      expect(node.calls.filter((c) => c.name === 'grant_session')).toEqual([])
      expect(await given(t)).toEqual(['0'])
    }
  )

  it.each([
    ['the old Tab setting', 'TAB_PRE_GRANT_WASM', () => 'a'.repeat(64)],
    [
      'a treasury key shared with the settler',
      'TAB_SETTLER_SECRET',
      () => treasury.secret(),
    ],
  ])(
    '%s set while the send waits for the deploy: the send is refused and the reservation closes',
    async (_name, setting, value) => {
      const { t, as } = await setup()
      await notDeployed(t)
      await first(as)
      const grantId = (await grants(t))[0]!._id
      await deployed(t)
      vi.stubEnv(setting, value())
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 2,
      })
      expect(node.sent).toEqual([])
      expect(node.simulated).toEqual([])
      expect((await grants(t))[0]).toMatchObject({
        status: 'failed',
        error: 'PRACTICE_NOT_READY',
      })
      expect(await given(t)).toEqual(['0'])
    }
  )

  it.each([
    [
      'an unexplained grant on chain',
      async (t: T) => {
        await t.run((ctx) =>
          ctx.db.insert('practiceUnexplained', {
            eventId: 'e1',
            txHash: 'f'.repeat(64),
            event: 'gift_granted',
            funder: treasury.publicKey(),
            reader: READER,
            amount: '1',
            ledger: 1,
            reason: 'no_record',
            seenAt: Date.now(),
          })
        )
      },
    ],
    [
      'a sent grant never indexed past the wait',
      async (t: T) => {
        await t.run(async (ctx) => {
          const user = (await ctx.db.query('users').first())!
          const old = Date.now() - 31 * 60_000
          await ctx.db.insert('practiceGrants', {
            userId: user._id,
            reader: READER,
            kind: 'gift',
            amount: '1',
            day: new Date(old).toISOString().slice(0, 10),
            status: 'sent',
            txHash: 'e'.repeat(64),
            createdAt: old,
            updatedAt: old,
          })
        })
      },
    ],
  ])(
    '%s opened while the send waits, after a passing readiness check: the send is refused and the reservation closes',
    async (_name, open) => {
      const { t, as } = await setup()
      expect(
        (await t.action(internal.practice.checkReadiness, {}))?.ready
      ).toBe(true)
      await notDeployed(t)
      expect((await first(as)).code).toBe('PRACTICE_PENDING')
      const grantId = (await grants(t))[0]!._id
      await open(t)
      await deployed(t)
      signs.n = 0
      await t.action(internal.practice.sendWhenDeployed, {
        grantId,
        attempt: 2,
      })
      expect(node.sent).toEqual([])
      expect(signs.n).toBe(0)
      expect(await t.run((ctx) => ctx.db.get(grantId))).toMatchObject({
        status: 'failed',
        error: 'PRACTICE_NOT_READY',
      })
    }
  )
})

describe('the grant fee cap', () => {
  it('is the highest fee measured on testnet plus a margin', () => {
    // 5,262,947: the simulated `grant_session` fee on 15 December 2026, at a
    // rent rate of about 3,890 a KB. The cap holds at 10,000 a KB.
    expect(GRANT_FEE_CAP).toBe(BigInt(15_000_000))
    expect(Number(GRANT_FEE_CAP) / 5_262_947).toBeGreaterThan(10_000 / 3_890)
  })

  it('the default fee budget fits 50 first grants a day at the cap', () => {
    const { dailyFeeBudgetStroops } = practiceConfig({
      STELLAR_NETWORK: 'TESTNET',
      PRACTICE_GRANTS_ENABLED: 'true',
      TAB_CONTRACT_ID: TAB,
      PRACTICE_TREASURY_PUBLIC_KEY: Keypair.random().publicKey(),
    })
    expect(dailyFeeBudgetStroops).toBe(BigInt(50) * GRANT_FEE_COMMIT)
  })

  it('a first grant at the highest measured fee is sent', async () => {
    const { t, as } = await setup()
    node.grantSimFee = 5_262_947
    expect((await first(as)).code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
    expect((await grants(t))[0]).toMatchObject({ status: 'sent' })
  })

  it('a first grant at the cap is sent; one stroop over is refused, nothing sent, its amount given back', async () => {
    const at = await setup()
    node.grantSimFee = Number(GRANT_FEE_CAP)
    expect((await first(at.as)).code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)

    const { t, as } = await setup()
    node.grantSimFee = Number(GRANT_FEE_CAP) + 1
    expect((await first(as)).code).not.toBe('ALLOWED')
    expect(node.sent).toEqual([])
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'SPONSOR_FEE_OVER_CAP',
    })
    expect(await given(t)).toEqual(['0'])
  })
})

describe('the send checks again, and closes the reservation when it refuses', () => {
  it('on the immediate path an alert seen at the send: PRACTICE_NOT_READY, the reservation closed at once and its amount given back', async () => {
    const { t, as } = await setup()
    alertAtSend.on = true
    try {
      const g = await first(as)
      expect(g.code).toBe('PRACTICE_NOT_READY')
    } finally {
      alertAtSend.on = false
    }
    expect(await grants(t)).toHaveLength(1)
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_NOT_READY',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
  })

  it.each([
    ['the old Tab setting', 'TAB_PRE_GRANT_WASM', () => 'a'.repeat(64)],
    [
      'a treasury key shared with the settler',
      'TAB_SETTLER_SECRET',
      () => treasury.secret(),
    ],
  ])(
    'on the immediate path %s set after the reservation: PRACTICE_NOT_READY, the reservation closed at once',
    async (_name, setting, value) => {
      const { t, as } = await setup()
      afterReserve.run = () => vi.stubEnv(setting, value())
      try {
        expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
      } finally {
        afterReserve.run = null
      }
      expect((await grants(t))[0]).toMatchObject({
        status: 'failed',
        error: 'PRACTICE_NOT_READY',
      })
      expect(await given(t)).toEqual(['0'])
      expect(node.sent).toEqual([])
    }
  )

  it('the grant records the session it was asked from', async () => {
    const { t, as, sessionId } = await setup()
    expect((await first(as)).code).toBe('ALLOWED')
    expect((await grants(t))[0]!.sessionId).toBe(sessionId)
  })

  it('on the immediate path the session gone before the send: SIGN_IN_AGAIN, the reservation closed, its amount given back, nothing sent', async () => {
    const { t, as, sessionId } = await setup()
    afterReserve.run = (ctx) => ctx.db.delete(sessionId as never)
    try {
      expect((await first(as)).code).toBe('SIGN_IN_AGAIN')
    } finally {
      afterReserve.run = null
    }
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'SIGN_IN_AGAIN',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
  })

  it('a reader who meets an old check runs a new one, and the gift goes on', async () => {
    const { t, as } = await setup()
    await t.action(internal.practice.checkReadiness, {})
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query('signerReadiness')
        .withIndex('by_service', (q) => q.eq('service', 'practice'))
        .unique()
      await ctx.db.patch(row!._id, { checkedAt: Date.now() - 16 * 60_000 })
    })
    const checks = () => node.simulated.filter((f) => f === 'has_role').length
    const before = checks()
    expect((await first(as)).code).toBe('ALLOWED')
    expect(checks()).toBe(before + 1)
  })

  it.each([
    ['the alerts', 5, 'PRACTICE_NOT_READY', 'PRACTICE_NOT_READY'],
    ['the session', 4, 'SIGN_IN_AGAIN', 'SIGN_IN_AGAIN'],
    ['readiness', 3, 'PRACTICE_NOT_READY', 'PRACTICE_NOT_READY'],
    ['the balance floor', 2, 'PRACTICE_EMPTY', 'PRACTICE_EMPTY'],
    ['the simulation', 1, 'PRACTICE_CAP_REACHED', 'SPONSOR_SIMULATION_FAILED'],
  ])(
    'the refusals of one send keep their order: %s, with every later step refusing too',
    async (_name, failing, answer, recorded) => {
      const { t, as, sessionId } = await setup()
      // Ready when last checked, unless readiness itself refuses here.
      if (failing !== 3)
        expect(
          (await t.action(internal.practice.checkReadiness, {}))?.ready
        ).toBe(true)
      signs.n = 0
      alertAtSend.on = failing === 5
      if (failing === 3) node.grantor = false
      if (failing >= 2) node.balance = '1'
      node.tabRefuses = { code: 55 }
      if (failing >= 4)
        afterReserve.run = (ctx) => ctx.db.delete(sessionId as never)
      let got
      try {
        got = await first(as)
      } finally {
        alertAtSend.on = false
        afterReserve.run = null
      }
      const row = (await grants(t))[0]!
      expect({ answer: got.code, recorded: row.error }).toEqual({
        answer,
        recorded,
      })
      expect(row.status).toBe('failed')
      expect(row.txHash).toBeUndefined()
      expect(row.validUntil).toBeUndefined()
      expect(signs.n).toBe(0)
      expect(node.sent).toEqual([])
      expect(await given(t)).toEqual(['0'])
    }
  )

  it('a signed grant with no upper time bound is refused before the send: nothing sent, the reservation closed', async () => {
    const { t, as } = await setup()
    noTimeBound.on = true
    try {
      const g = await first(as)
      expect(g.code).not.toBe('ALLOWED')
    } finally {
      noTimeBound.on = false
    }
    expect(node.sent).toEqual([])
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_NO_TIME_BOUND',
    })
    expect((await grants(t))[0]!.txHash).toBeUndefined()
    expect(await given(t)).toEqual(['0'])
  })

  it('the wait is pinned: a check at once, 5 checks 2 s apart, then 15 s apart, 41 checks, 541 s with the wait of the first check, inside the 10 minutes after which an unsigned grant is failed', async () => {
    const p = await import('../../convex/practice')
    expect(p.DEPLOY_WAIT_SHORT_STEP_MS).toBe(2_000)
    expect(p.DEPLOY_WAIT_SHORT_CHECKS).toBe(6)
    expect(p.DEPLOY_WAIT_STEP_MS).toBe(15_000)
    expect(p.DEPLOY_WAIT_CHECKS).toBe(41)
    let total = 0
    for (let a = 1; a <= p.DEPLOY_WAIT_CHECKS; a++) total += p.deployWaitStep(a)
    expect(p.DEPLOY_SEND_WAIT_MS).toBe(6_000)
    total += p.DEPLOY_SEND_WAIT_MS
    expect(total).toBe(541_000)
    // No shorter than the 36 checks of 15 s (540 s) by more than one step.
    expect(total).toBeGreaterThan(540_000 - p.DEPLOY_WAIT_STEP_MS)
    expect(total).toBeLessThan(p.NO_HASH_AFTER_MS)
  })
})

describe('only a deploy under way, written minutes ago, holds a grant before the deploy', () => {
  const MIN = 60_000
  async function account(
    t: T,
    stage: 'pending' | 'deploying' | 'failed',
    createdAt = Date.now(),
    retrying?: boolean
  ) {
    // The ask's first check does not wait for the deploy here: these tests
    // are about what is reserved and held, and run the checks themselves.
    vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '0')
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.patch(user._id, {
        stellarAddress: null,
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      })
      // The reader's own passkey row (`setup`), now not deployed.
      const row = (await ctx.db
        .query('passkeyCredentials')
        .filter((q) => q.eq(q.field('userId'), user._id))
        .first())!
      await ctx.db.patch(row._id, {
        account: {
          ...row.account!,
          contractId: READER,
          stage,
          attempts: 1,
          ...(retrying !== undefined ? { retrying } : {}),
          updatedAt: createdAt,
        },
        createdAt,
      })
    })
  }
  /** `n` grants already held for other accounts that are not deployed. */
  async function heldBeforeDeploy(t: T, n: number) {
    await t.run(async (ctx) => {
      for (let i = 0; i < n; i++) {
        const other = await ctx.db.insert('users', {
          username: `waiting${i}`,
          email: `waiting${i}@example.test`,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        await ctx.db.insert('practiceGrants', {
          userId: other,
          reader: StrKey.encodeContract(Buffer.alloc(32, 20 + i)),
          kind: 'session',
          amount: '471327572',
          day: new Date().toISOString().slice(0, 10),
          status: 'pending',
          beforeDeploy: true,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      }
    })
  }
  const mine = (t: T) =>
    t.run(async (ctx) =>
      (await ctx.db.query('practiceGrants').collect()).filter(
        (g) => g.reader === READER
      )
    )

  it('the settings are pinned: ten minutes, three held', async () => {
    const store = await import('../../convex/practiceStore')
    expect(store.UNDEPLOYED_ACCOUNT_MS).toBe(10 * 60_000)
    expect(store.UNDEPLOYED_RESERVATIONS).toBe(3)
  })

  it('a deploy that failed: PRACTICE_ACCOUNT_FAILED, nothing reserved or held', async () => {
    const { t, as } = await setup()
    await account(t, 'failed')
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_ACCOUNT_FAILED')
    expect(g.message).toBe('Your account did not open. Try again.')
    expect(await grants(t)).toEqual([])
    expect(await given(t)).toEqual([])
  })

  it('an account written more than ten minutes ago and still not deployed: told to wait, nothing held; just under: reserved', async () => {
    const { t, as } = await setup()
    await account(t, 'pending', Date.now() - 10 * MIN - 5_000)
    const g = await first(as)
    expect(g).toMatchObject({
      code: 'PRACTICE_ACCOUNT_WAITING',
      message: 'Your account is still being set up.',
    })
    expect(await grants(t)).toEqual([])
    const s2 = await setup()
    await account(s2.t, 'deploying', Date.now() - 10 * MIN + 5_000)
    expect((await first(s2.as)).code).toBe('PRACTICE_PENDING')
    expect(await grants(s2.t)).toHaveLength(1)
    expect((await grants(s2.t))[0]!.beforeDeploy).toBe(true)
  })

  it('three grants held before their deploys: a fourth is told to wait and holds nothing; two: it is reserved', async () => {
    const { t, as } = await setup()
    await account(t, 'pending')
    await heldBeforeDeploy(t, 3)
    expect((await first(as)).code).toBe('PRACTICE_ACCOUNT_WAITING')
    expect(await mine(t)).toEqual([])
    const s2 = await setup()
    await account(s2.t, 'pending')
    await heldBeforeDeploy(s2.t, 2)
    expect((await first(s2.as)).code).toBe('PRACTICE_PENDING')
    expect(await mine(s2.t)).toHaveLength(1)
  })

  it('three pending grants of deployed readers do not count toward the cap: an account not deployed is still reserved', async () => {
    const { t, as } = await setup()
    await account(t, 'pending')
    await t.run(async (ctx) => {
      for (let i = 0; i < 3; i++) {
        const other = await ctx.db.insert('users', {
          username: `deployed${i}`,
          email: `deployed${i}@example.test`,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        await ctx.db.insert('practiceGrants', {
          userId: other,
          reader: StrKey.encodeContract(Buffer.alloc(32, 40 + i)),
          kind: 'session',
          amount: '471327572',
          day: new Date().toISOString().slice(0, 10),
          status: 'pending',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      }
    })
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    expect(await mine(t)).toHaveLength(1)
  })

  it('with three held before their deploys, a deployed newcomer still gets the first grant within the budget', async () => {
    // The budget is four gifts: three held, one left.
    const { t, as } = await setup({
      PRACTICE_DAILY_BUDGET_STROOPS: (471_327_572 * 4).toString(),
    })
    await heldBeforeDeploy(t, 3)
    await t.run(async (ctx) => {
      await ctx.db.insert('practiceDays', {
        day: new Date().toISOString().slice(0, 10),
        givenStroops: (471_327_572 * 3).toString(),
      })
    })
    expect((await first(as)).code).toBe('ALLOWED')
  })

  it("before the deploy too, the first grant takes the key only from the passkey's own session", async () => {
    const { t, as, id } = await setup()
    await account(t, 'pending')
    await t.run(async (ctx) => {
      const row = (await ctx.db
        .query('passkeyCredentials')
        .filter((q) => q.eq(q.field('userId'), id))
        .first())!
      await ctx.db.patch(row._id, { lastUsedAt: row.lastUsedAt + 1 })
    })
    expect((await first(as)).code).toBe('SIGN_IN_AGAIN')
    expect(await grants(t)).toEqual([])
    const bare = await first(pageOf(t, `${id}`))
    expect(bare.code).toBe('SIGN_IN_AGAIN')
  })

  it('before the deploy, a reservation records the passkey that made the session', async () => {
    const { t, as } = await setup()
    await account(t, 'pending')
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    expect((await grants(t))[0]).toMatchObject({
      beforeDeploy: true,
      credentialId: 'cred-reader1',
    })
  })

  it('a failed deploy with a retry to come: PRACTICE_ACCOUNT_WAITING, nothing held; with none left: PRACTICE_ACCOUNT_FAILED', async () => {
    const { t, as } = await setup()
    await account(t, 'failed', Date.now(), true)
    const g = await first(as)
    expect(g).toMatchObject({
      code: 'PRACTICE_ACCOUNT_WAITING',
      message: 'Your account is still being set up.',
    })
    expect(await grants(t)).toEqual([])
    expect(await given(t)).toEqual([])
    const s2 = await setup()
    await account(s2.t, 'failed', Date.now(), false)
    expect((await first(s2.as)).code).toBe('PRACTICE_ACCOUNT_FAILED')
  })

  it('a deploy over its fee cap: PRACTICE_ACCOUNT_FEE at once, though a retry is to come, and a waiting send closes with it', async () => {
    const { t, as } = await setup()
    await account(t, 'pending')
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    const grantId = (await grants(t))[0]!._id
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: {
          ...row.account!,
          stage: 'failed',
          retrying: true,
          error: 'SPONSOR_FEE_OVER_CAP',
        },
      })
    })
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 2 })
    expect(await t.run((ctx) => ctx.db.get(grantId))).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_ACCOUNT_FEE',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
    expect(await first(as)).toMatchObject({
      code: 'PRACTICE_ACCOUNT_FEE',
      message:
        'Stellar testnet fees are higher than Quilltip can pay right now, so your account did not open.',
    })
  })

  it('a waiting send whose deploy fails with a retry to come keeps waiting, and sends once the retry opens the account', async () => {
    const { t, as } = await setup()
    await account(t, 'pending')
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    const grantId = (await grants(t))[0]!._id
    const setAccount = (patch: Record<string, unknown>) =>
      t.run(async (ctx) => {
        const row = (await ctx.db.query('passkeyCredentials').first())!
        await ctx.db.patch(row._id, { account: { ...row.account!, ...patch } })
      })
    await setAccount({ stage: 'failed', retrying: true })
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 2 })
    expect((await grants(t))[0]!.status).toBe('pending')
    expect(node.sent).toEqual([])
    await setAccount({ stage: 'deployed', retrying: false })
    await t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.patch(user._id, {
        stellarAddress: READER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    })
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 3 })
    expect(node.sent).toHaveLength(1)
    expect((await grants(t))[0]!.status).toBe('sent')
  })

  it('a deploy that fails while the send waits: closed at the next check, its amount given back, and asked again: PRACTICE_ACCOUNT_FAILED', async () => {
    const { t, as } = await setup()
    await account(t, 'pending')
    expect((await first(as)).code).toBe('PRACTICE_PENDING')
    const grantId = (await grants(t))[0]!._id
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'failed' },
      })
    })
    await t.action(internal.practice.sendWhenDeployed, { grantId, attempt: 2 })
    expect(await t.run((ctx) => ctx.db.get(grantId))).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_ACCOUNT_FAILED',
    })
    expect(await given(t)).toEqual(['0'])
    expect(node.sent).toEqual([])
    expect((await first(as)).code).toBe('PRACTICE_ACCOUNT_FAILED')
  })
})

describe('the treasury key is its own, and open alerts stop grants', () => {
  for (const name of [
    'TAB_SETTLER_SECRET',
    'TAB_ACCEPTOR_SECRET',
    'SPONSOR_SECRET',
    'SPONSOR_PUBLIC_KEY',
  ]) {
    it(`a treasury key equal to ${name}: not ready, and no grant is reserved or signed`, async () => {
      const { t, as } = await setup()
      vi.stubEnv(
        name,
        name === 'SPONSOR_PUBLIC_KEY' ? treasury.publicKey() : treasury.secret()
      )
      const r = await t.action(internal.practice.checkReadiness, {})
      expect(r?.failed).toContain('key_shared')
      const g = await first(as)
      expect(g.code).toBe('PRACTICE_NOT_READY')
      expect(await grants(t)).toEqual([])
      expect(node.sent).toEqual([])
    })
  }

  it('an unexplained grant on chain: readiness fails with its cause, and a grant is refused', async () => {
    const { t, as } = await setup()
    await t.run((ctx) =>
      ctx.db.insert('practiceUnexplained', {
        eventId: 'e1',
        txHash: 'f'.repeat(64),
        event: 'gift_granted',
        funder: treasury.publicKey(),
        reader: READER,
        amount: '1',
        ledger: 1,
        reason: 'no_record',
        seenAt: Date.now(),
      })
    )
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).toContain('unexplained_grant')
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_NOT_READY')
    expect(node.sent).toEqual([])
  })

  it.each([
    ['a ceiling at the floor', { PRACTICE_MAX_TREASURY_STROOPS: '100000000' }],
    [
      "a reader's daily cap above the reader's total",
      { PRACTICE_READER_DAILY_STROOPS: '4000000000' },
    ],
    [
      'a daily budget above the total budget',
      { PRACTICE_DAILY_BUDGET_STROOPS: '30000000000' },
    ],
    ['a value in exponent form', { PRACTICE_GIFT_CENTS: '5e2' }],
    ['a hex value', { PRACTICE_MAX_TREASURY_STROOPS: '0x3B9ACA00' }],
  ])('settings that cannot hold: %s is refused', async (_name, over) => {
    const { as } = await setup(over)
    expect((await first(as)).code).toBe('PRACTICE_CONFIG_INVALID')
  })
})

describe('the action passes each cap to the reservation', () => {
  // The first grant is 500 cents plus the 20% margin at 0.1273 USD:
  // 471,327,572 stroops.
  const GIFT = 471_327_572
  /** One stroop already given: to the reader on an earlier day, and in all. */
  async function oneStroopGiven(t: T) {
    await t.run(async (ctx) => {
      const userId = (await ctx.db.query('users').first())!._id
      await ctx.db.insert('practiceGrants', {
        userId,
        reader: READER,
        kind: 'gift',
        amount: '1',
        day: '2026-01-01',
        status: 'sent',
        txHash: 'b'.repeat(64),
        indexedAt: 0,
        createdAt: 0,
        updatedAt: 0,
      })
      await ctx.db.insert('practiceTotals', { scope: 'all', givenStroops: '1' })
    })
  }
  const cases: [string, Record<string, string>, string][] = [
    [
      "the reader's daily cap",
      { PRACTICE_READER_DAILY_STROOPS: String(GIFT - 1) },
      'PRACTICE_CAP_REACHED',
    ],
    [
      "the reader's total",
      {
        PRACTICE_READER_DAILY_STROOPS: String(GIFT),
        PRACTICE_READER_TOTAL_STROOPS: String(GIFT),
      },
      'PRACTICE_CAP_REACHED',
    ],
    [
      'the daily budget',
      { PRACTICE_DAILY_BUDGET_STROOPS: String(GIFT - 1) },
      'PRACTICE_BUSY',
    ],
    [
      'the total budget',
      {
        PRACTICE_DAILY_BUDGET_STROOPS: String(GIFT),
        PRACTICE_TOTAL_BUDGET_STROOPS: String(GIFT),
      },
      'PRACTICE_BUSY',
    ],
  ]
  it.each(cases)(
    '%s one stroop short refuses the grant before anything is sent',
    async (_name, over, code) => {
      const { t, as } = await setup(over)
      await oneStroopGiven(t)
      const g = await first(as)
      expect(g.code).toBe(code)
      expect(node.sent).toEqual([])
    }
  )

  it("the reader's total and the total budget at exactly what is given let it through", async () => {
    const { t, as } = await setup({
      PRACTICE_READER_DAILY_STROOPS: String(GIFT),
      PRACTICE_READER_TOTAL_STROOPS: String(GIFT + 1),
      PRACTICE_DAILY_BUDGET_STROOPS: String(GIFT),
      PRACTICE_TOTAL_BUDGET_STROOPS: String(GIFT + 1),
    })
    await oneStroopGiven(t)
    expect((await first(as)).code).not.toMatch(/CAP_REACHED|BUSY/)
  })
})

describe('the ceiling and the never-indexed alert in readiness', () => {
  it('a balance at the ceiling is ready; above it, ready with a warning and an operator line', async () => {
    const { t } = await setup()
    node.balance = '5000000000'
    expect(await t.action(internal.practice.checkReadiness, {})).toMatchObject({
      ready: true,
      failed: [],
    })
    node.balance = '5000000001'
    const lines: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      lines.push(a.map(String).join(' '))
    })
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toContain('above_ceiling')
    expect(
      lines.some((l) => l.includes('PRACTICE_TREASURY_ABOVE_CEILING'))
    ).toBe(true)
    vi.restoreAllMocks()
  })

  it('a sent grant never indexed fails readiness with grant_not_indexed', async () => {
    const { t } = await setup()
    await t.run(async (ctx) => {
      const userId = (await ctx.db.query('users').first())!._id
      await ctx.db.insert('practiceGrants', {
        userId,
        reader: READER,
        kind: 'session',
        amount: '1',
        day: '2026-01-01',
        status: 'sent',
        txHash: 'a'.repeat(64),
        createdAt: 0,
        updatedAt: 0,
      })
    })
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).toContain('grant_not_indexed')
  })
})

describe("a gift just above the Tab's min_deposit", () => {
  it('is ready with the warning gift_near_min_deposit', async () => {
    // 13 cents plus the 20% margin at 0.1273 USD is about 1.23 XLM: above
    // 1 XLM, under 1.25.
    const { t } = await setup({ PRACTICE_GIFT_CENTS: '13' })
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toContain('gift_near_min_deposit')
  })
})

describe("the gift against the Tab's min_deposit", () => {
  // The first grant is 500 cents plus the 20% margin at 0.1273 USD:
  // 471,327,572 stroops.
  const GIFT = BigInt(471_327_572)

  // A minimum grant below the Tab's minimum deposit fails readiness on its
  // own, so these tests raise it with the deposit.
  const high = { PRACTICE_MIN_GRANT_STROOPS: '1000000000000' }

  it('the treasury floor is checked against the floor plus the first grant with its margin', async () => {
    // Floor 100,000,000 plus 471,327,572 stroops of the first grant.
    const { t } = await setup()
    node.balance = '571327572'
    let r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).not.toContain('below_floor_plus_gift')
    node.balance = '571327571'
    r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).toContain('below_floor_plus_gift')
  })

  it('the margin is a whole number from 0 to 100', async () => {
    for (const [value, ok] of [
      ['0', true],
      ['100', true],
      ['101', false],
      ['-1', false],
      ['2.5', false],
    ] as const) {
      const { as } = await setup({ PRACTICE_PRICE_MARGIN_PCT: value })
      const g = await first(as)
      if (ok) expect(g.code).toBe('ALLOWED')
      else expect(g.code).toBe('PRACTICE_CONFIG_INVALID')
    }
  })

  it("a minimum grant below the Tab's minimum deposit fails readiness: a top-up between the two would be refused", async () => {
    const { t } = await setup({ PRACTICE_MIN_GRANT_STROOPS: '9999999' })
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).toContain('min_grant_below_min_deposit')
    const { t: t2 } = await setup({ PRACTICE_MIN_GRANT_STROOPS: '10000000' })
    expect(
      (await t2.action(internal.practice.checkReadiness, {}))?.failed
    ).not.toContain('min_grant_below_min_deposit')
  })

  it('a gift exactly at min_deposit is not below it; one stroop more is', async () => {
    const { t } = await setup(high)
    node.minDeposit = GIFT
    let r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.warnings).not.toContain('gift_below_min_deposit')
    expect(r?.warnings).toContain('gift_near_min_deposit')
    node.minDeposit = GIFT + BigInt(1)
    r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.warnings).toContain('gift_below_min_deposit')
  })

  it('the near warning starts below 125% of min_deposit', async () => {
    const { t } = await setup(high)
    // 4 × gift = 1,885,310,288; 5 × min crosses it between these two.
    node.minDeposit = BigInt(377_062_057)
    let r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.warnings).not.toContain('gift_near_min_deposit')
    node.minDeposit = BigInt(377_062_058)
    r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.warnings).toContain('gift_near_min_deposit')
  })

  it('below it, readiness is ready with the warning and a gift is refused', async () => {
    const { t, as } = await setup(high)
    node.minDeposit = GIFT + BigInt(1)
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toContain('gift_below_min_deposit')
    expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
    expect(node.sent).toEqual([])
  })

  it('below it, a new key for an unspent gift is not refused', async () => {
    const s = await setup(high)
    expect((await first(s.as)).code).toBe('ALLOWED')
    await s.t.run(async (ctx) => {
      const chain = readChainEnv()
      const user = (await ctx.db.query('users').first())!
      await ctx.db.insert('tabAccounts', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        userId: user._id,
        readerAddress: READER,
        tabContractId: TAB,
        settledSinceBalance: [],
        confirmedBalance: '50000000',
        gift: '50000000',
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: '2026-11-27',
        status: 'OPEN',
        pendingKeys: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      // The first grant's event was seen.
      for (const g of await ctx.db.query('practiceGrants').collect()) {
        await ctx.db.patch(g._id, { indexedAt: Date.now() })
      }
    })
    node.minDeposit = BigInt(1_000_000_000_000)
    // A setting change makes readiness run again.
    vi.stubEnv('PRACTICE_GIFT_CENTS', '499')
    const r = await s.t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true })
    expect(r?.warnings).toContain('gift_below_min_deposit')
    const key = await outcome(
      s.as.action(api.practice.grantKey, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(key.code).toBe('ALLOWED')
  })
})

describe('practice money while the old Tab setting is set', () => {
  it('with both the old Tab setting and a shared treasury key, readiness names both and a grant is refused', async () => {
    const { t, as } = await setup({
      TAB_PRE_GRANT_WASM:
        '2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f',
    })
    vi.stubEnv('TAB_SETTLER_SECRET', treasury.secret())
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).toEqual(
      expect.arrayContaining(['pre_grant_wasm_set', 'key_shared'])
    )
    expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
    // Each one alone still refuses: unset one, the other stays.
    vi.stubEnv('TAB_PRE_GRANT_WASM', '')
    expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
    vi.stubEnv('TAB_SETTLER_SECRET', '')
    vi.stubEnv('TAB_PRE_GRANT_WASM', 'x')
    expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
    expect(await grants(t)).toEqual([])
    expect(node.sent).toEqual([])
  })

  it.each(['x', '0', 'on'])(
    'any value that is not blank (%s) refuses grants',
    async (value) => {
      const { as } = await setup({ TAB_PRE_GRANT_WASM: value })
      expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
    }
  )

  it('readiness fails with its cause, and a grant is refused before anything is reserved', async () => {
    const { t, as } = await setup({
      TAB_PRE_GRANT_WASM:
        '2773ff1ef9c979a69f3977056da0a7339b600c620c9e1b44cdfd1ecc96cc207f',
    })
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.failed).toContain('pre_grant_wasm_set')
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_NOT_READY')
    expect(await grants(t)).toEqual([])
    expect(node.sent).toEqual([])
  })
})

describe("readiness reads the Tab's grant limits", () => {
  // The first grant is 500 cents plus the 20% margin at 0.1273 USD:
  // 471,327,572 stroops.
  const GIFT = BigInt(471_327_572)

  it('keeps the limits it read with the check, and none past a check that could not read them', async () => {
    const { t } = await setup()
    const stored = () =>
      t.run(async (ctx) => (await ctx.db.query('signerReadiness').unique())!)
    node.limitOf = {
      daily_cap: BigInt(3_000_000_000),
      reader_cap: BigInt(2_000_000_000),
      key_cap: BigInt(1_000_000_000),
    }
    await t.action(internal.practice.checkReadiness, {})
    const limits = {
      dailyCap: '3000000000',
      readerCap: '2000000000',
      keyCap: '1000000000',
    }
    expect((await stored()).grantLimits).toEqual(limits)
    for (const how of ['error', 'throw'] as const) {
      node.grantLimitsFails = how
      await t.action(internal.practice.checkReadiness, {})
      expect((await stored()).grantLimits).toBeUndefined()
      node.grantLimitsFails = null
      await t.action(internal.practice.checkReadiness, {})
      expect((await stored()).grantLimits).toEqual(limits)
    }
    node.grantLimits = null
    node.limitOf = {}
    await t.action(internal.practice.checkReadiness, {})
    expect((await stored()).grantLimits).toBeUndefined()
  })

  it.each([
    ['a read the RPC refuses (the Tab before its upgrade)', 'error' as const],
    ['a read that throws', 'throw' as const],
  ])(
    '%s: readiness fails grant_limits_unreadable, and a grant is refused',
    async (_name, how) => {
      const { t, as } = await setup()
      node.grantLimitsFails = how
      const r = await t.action(internal.practice.checkReadiness, {})
      expect(r?.ready).toBe(false)
      expect(r?.failed).toContain('grant_limits_unreadable')
      expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
      expect(node.sent).toEqual([])
    }
  )

  it.each(['daily_cap', 'reader_cap', 'key_cap'])(
    '%s exactly at the gift passes; one stroop below fails, whatever the other two',
    async (k) => {
      const { t } = await setup()
      node.limitOf = { [k]: GIFT }
      let r = await t.action(internal.practice.checkReadiness, {})
      expect(r?.failed).not.toContain('grant_limits_below_gift')
      node.limitOf = { [k]: GIFT - BigInt(1) }
      r = await t.action(internal.practice.checkReadiness, {})
      expect(r?.failed).toContain('grant_limits_below_gift')
    }
  )
})

/** The Tab's names for its grant refusals (`TabError`). */
const NAMES: Record<number, string> = {
  53: 'GrantLimitsUnset',
  54: 'GrantDailyCapReached',
  55: 'GrantReaderCapReached',
  56: 'GrantKeyCapExceeded',
  57: 'InvalidGrantLimits',
}

describe("the Tab's grant refusals as the server's own", () => {
  it.each([
    [53, 'PRACTICE_NOT_READY'],
    [54, 'PRACTICE_BUSY'],
    [55, 'PRACTICE_CAP_REACHED'],
    // A first grant above the Tab's key cap: a settings mismatch, never
    // "you have had it all".
    [56, 'PRACTICE_NOT_READY'],
    [57, 'PRACTICE_NOT_READY'],
  ])(
    'code %i at the simulation answers %s, gives the reservation back and logs the Tab code',
    async (code, answer) => {
      const { t, as } = await setup()
      node.tabRefuses = { code }
      const lines: string[] = []
      vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
        lines.push(a.map(String).join(' '))
      })
      const g = await first(as)
      vi.restoreAllMocks()
      expect(
        lines.filter(
          (l) =>
            l.includes('PRACTICE_TAB_REFUSED') &&
            l.includes(`"tabCode":${code}`) &&
            l.includes(`"name":"${NAMES[code]}"`)
        )
      ).toHaveLength(1)
      expect(g.code).toBe(answer)
      expect((await grants(t))[0]).toMatchObject({ status: 'failed' })
      expect(await given(t)).toEqual(['0'])
      expect(node.sent).toEqual([])
    }
  )
})

describe('practice money again with a live granted key', () => {
  type Reader = Awaited<ReturnType<typeof setup>>
  async function liveKey(s: Reader, today = false) {
    expect((await first(s.as)).code).toBe('ALLOWED')
    const chain = readChainEnv()
    await s.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      for (const g of await ctx.db.query('practiceGrants').collect()) {
        await ctx.db.patch(g._id, {
          day: today ? g.day : '2000-01-01',
          indexedAt: Date.now(),
        })
      }
      await ctx.db.insert('chainCursor', {
        network: 'TESTNET',
        chainEpoch: chain.chainEpoch,
        lastLedger: 1000,
        lastLedgerCloseTime: Math.floor(Date.now() / 1000),
        latestLedger: 1000,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: Date.now(),
      } as never)
      const account = await ctx.db.insert('tabAccounts', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        userId: user._id,
        readerAddress: READER,
        tabContractId: TAB,
        settledSinceBalance: [],
        confirmedBalance: '50000000',
        gift: '50000000',
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: '2026-11-27',
        status: 'OPEN',
        pendingKeys: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
      await ctx.db.insert('tabSessionKeys', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        tabAccountId: account,
        keyId: 0,
        publicKey: DEVICE,
        validUntilLedger: 1000 + 100_000,
        spendLimit: '50000000',
        spentOnChain: '0',
        acceptedTotal: '0',
        revoked: false,
        extractable: false,
        granted: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    })
  }

  const balance = async (s: Reader) =>
    (await s.as.query(api.balance.session, {}))!
  const ask = (s: Reader, refillFor: string) => {
    // Without an offer this would be an older page's call, with other rules.
    expect(refillFor).toBeTruthy()
    return outcome(s.as.action(api.practice.grantDaily, { refillFor }))
  }
  /** The same press from a phone that brings a new key. */
  const NEW_KEY = 'ef'.repeat(32)
  const askNew = (s: Reader, refillFor: string, devicePublicKey = NEW_KEY) => {
    expect(refillFor).toBeTruthy()
    return outcome(
      s.as.action(api.practice.grantDaily, {
        refillFor,
        devicePublicKey,
        extractable: false,
      })
    )
  }
  /** Both ways to ask: for the phone with the live key, and for another. */
  const WAYS = {
    'the live key': {
      offer: async (s: Reader) => (await balance(s)).practice.refillFor,
      ask,
    },
    'a new key': {
      offer: async (s: Reader) =>
        (await balance(s)).practice.refillNew?.refillFor,
      ask: askNew,
    },
  }
  const left = (s: Reader, cents: number, cover = '50000000') =>
    s.t.run(async (ctx) => {
      const row = (await ctx.db.query('practiceCents').unique())!
      await ctx.db.patch(row._id, { spentCents: row.grantedCents - cents })
      const account = (await ctx.db.query('tabAccounts').unique())!
      await ctx.db.patch(account._id, { gift: cover, confirmedBalance: cover })
    })

  it.each([false, true])(
    'one refill across two sessions, a lost reply and later spending (covered: %s)',
    async (covered) => {
      const s = await setup({ PRACTICE_READER_DAILY_STROOPS: '2000000000' })
      await liveKey(s, true)
      const sid = await s.t.run(async (ctx) => {
        const id = await ctx.db.insert('authSessions', {
          userId: s.id,
          expirationTime: Date.now() + 86_400_000,
        })
        await bindFixtureSession(ctx, id)
        return id
      })
      const other = {
        ...s,
        sessionId: sid,
        as: pageOf(s.t, `${s.id}|${sid}`),
      }
      expect((await balance(s)).practice.refillFor).toBeUndefined()
      const cover = covered ? '1000000000' : '50000000'
      await left(s, 100, cover)
      const { practice } = await balance(s)
      expect(practice).toMatchObject({
        giftCents: 500,
        refillKeyId: 0,
        grantWaiting: false,
      })
      const press = practice.refillFor!
      expect(press).toBeTruthy()
      expect((await balance(other)).practice.refillFor).toBe(press)
      const sent = node.sent.length
      const signed = signs.n
      const replies = await Promise.all([ask(s, press), ask(other, press)])
      expect(replies.map((r) => r.code).sort()).toEqual([
        'ALLOWED',
        covered ? 'ALLOWED' : 'PRACTICE_INDEX_WAITING',
      ])
      const rows = await grants(s.t)
      expect(rows).toHaveLength(2)
      const gift = rows[1]!
      expect(gift).toMatchObject({
        kind: 'gift',
        keyId: 0,
        status: 'sent',
        cents: 500,
      })
      expect(gift.devicePublicKey).toBeUndefined()
      expect(gift.amount === '0').toBe(covered)
      if (!covered) {
        expect((await balance(other)).practice.grantWaiting).toBe(true)
        expect((await ask(other, press)).code).toBe('PRACTICE_INDEX_WAITING')
        await s.t.run((ctx) =>
          ctx.db.patch(gift._id, { indexedAt: Date.now() })
        )
      }
      const full = await balance(other)
      expect(full.tokens[0]!.pots.gift.availableCents).toBe(600)
      expect(full.practice.grantWaiting).toBe(false)
      expect(full.practice.refillFor).toBeUndefined()
      expect((await ask(other, press)).value).toMatchObject({
        ready: true,
        txHash: '',
        amount: '0',
      })
      // Even with the exact same remainder again, a late request cannot
      // claim the next gift. A fresh press sees another offer.
      await left(s, 100, cover)
      const fresh = (await balance(s)).practice.refillFor!
      expect(fresh).toBeTruthy()
      expect(fresh).not.toBe(press)
      expect((await ask(other, press)).code).toBe('PRACTICE_REFILL_CHANGED')
      expect(node.sent.length - sent).toBe(covered ? 0 : 1)
      expect(signs.n - signed).toBe(covered ? 0 : 1)
      expect(await grants(s.t)).toHaveLength(2)
      expect((await balance(s)).tokens[0]!.pots.gift.availableCents).toBe(100)
      expect((await ask(s, fresh)).code).toBe('ALLOWED')
      expect(await grants(s.t)).toHaveLength(3)
    }
  )

  it.each(Object.keys(WAYS) as (keyof typeof WAYS)[])(
    'an offer pressed by another reader of this browser, with %s: refused with nothing written, and the offer stays its own reader’s',
    async (how) => {
      const way = WAYS[how]
      const s = await setup({ PRACTICE_READER_DAILY_STROOPS: '2000000000' })
      await liveKey(s, true)
      await left(s, 100)
      const press = (await way.offer(s))!
      expect(press).toBeTruthy()
      const store = await wholeStore(s.t)
      const sent = [...node.sent]
      for (const [what, forAccount] of notTheCaller('another-reader'))
        expect(
          [
            what,
            (
              await outcome(
                s.as.action(api.practice.grantDaily, {
                  refillFor: press,
                  ...(how === 'a new key'
                    ? { devicePublicKey: NEW_KEY, extractable: false }
                    : {}),
                  forAccount,
                })
              )
            ).code,
          ],
          what
        ).toEqual([what, 'WRONG_ACCOUNT'])
      expect(await wholeStore(s.t)).toEqual(store)
      expect(node.sent).toEqual(sent)
      expect(await way.offer(s)).toBe(press)
      expect((await way.ask(s, press)).code).toBe('ALLOWED')
      expect(node.sent).toHaveLength(sent.length + 1)
    }
  )

  // The first gift (500 cents) and one more with 100 cents left and 5 XLM
  // still there, both with the 20% margin at 0.1273 USD.
  const FIRST = tokensFor(500, 0.1273, 20)
  const MORE = tokensFor(600, 0.1273, 20) - BigInt(50_000_000)
  const set = (name: string) => async (_s: Reader, n: bigint) => {
    vi.stubEnv(name, n.toString())
  }
  const onTab = (name: string) => async (s: Reader, n: bigint) => {
    node.limitOf = { [name]: n }
    await s.t.action(internal.practice.checkReadiness, {})
  }

  it.each([
    [
      "a quarter of the day's budget",
      set('PRACTICE_DAILY_BUDGET_STROOPS'),
      MORE * BigInt(4),
      'PRACTICE_BUSY',
    ],
    [
      'the budget in all',
      async (s: Reader, n: bigint) =>
        s.t.run(async (ctx) => {
          // What is left of the default 2,000 XLM.
          const row = (await ctx.db.query('practiceTotals').unique())!
          await ctx.db.patch(row._id, {
            givenStroops: (BigInt(20_000_000_000) - n).toString(),
          })
        }),
      MORE,
      'PRACTICE_BUSY',
    ],
    [
      "the reader's day",
      set('PRACTICE_READER_DAILY_STROOPS'),
      FIRST + MORE,
      'PRACTICE_TODAY_USED',
    ],
    [
      "the reader's amount in all",
      async (s: Reader, n: bigint) => {
        await set('PRACTICE_READER_DAILY_STROOPS')(s, n)
        await set('PRACTICE_READER_TOTAL_STROOPS')(s, n)
      },
      FIRST + MORE,
      'PRACTICE_CAP_REACHED',
    ],
    [
      "later grants' half of the day's fees",
      set('PRACTICE_DAILY_FEE_BUDGET_STROOPS'),
      GRANT_FEE_COMMIT * BigInt(2),
      'PRACTICE_BUSY',
    ],
    [
      "the Tab's limit for one reader",
      onTab('reader_cap'),
      FIRST + MORE,
      'PRACTICE_CAP_REACHED',
    ],
    [
      // The answer that stays: never "come back tomorrow" to a reader who
      // can have no more.
      "the Tab's limit for one reader and the reader's day together",
      async (s: Reader, n: bigint) => {
        await set('PRACTICE_READER_DAILY_STROOPS')(s, n)
        await onTab('reader_cap')(s, n)
      },
      FIRST + MORE,
      'PRACTICE_CAP_REACHED',
    ],
    [
      "the Tab's limit for one key",
      onTab('key_cap'),
      BigInt(50_000_000) + MORE,
      'PRACTICE_KEY_NEEDED',
    ],
    [
      "the Tab's limit for one day",
      onTab('daily_cap'),
      FIRST + MORE,
      'PRACTICE_BUSY',
    ],
  ] as const)(
    '%s: one stroop short offers nothing and refuses an older press; just enough gives it',
    async (_name, limit, enough, refusal) => {
      for (const way of Object.values(WAYS)) {
        const s = await setup()
        await liveKey(s, true)
        await left(s, 100)
        const press = (await way.offer(s))!
        const sent = node.sent.length

        await limit(s, enough - BigInt(1))
        const { practice } = await balance(s)
        expect(practice.giftCents).toBe(500)
        expect(practice.refillFor).toBeUndefined()
        expect(practice.refillKeyId).toBeUndefined()
        expect(practice.refillNew).toBeUndefined()
        expect((await way.ask(s, press)).code).toBe(refusal)
        expect(await grants(s.t)).toHaveLength(1)

        await limit(s, enough)
        expect(await way.offer(s)).toBe(press)
        expect((await way.ask(s, press)).code).toBe('ALLOWED')
        expect((await grants(s.t)).at(-1)!.amount).toBe(MORE.toString())
        expect(node.sent).toHaveLength(sent + 1)
      }
    }
  )

  it("offers nothing while the first gift nearly fills the Tab's limits, and by itself once they are raised", async () => {
    const s = await setup()
    const limits = async (n: number) => {
      node.limitOf = { reader_cap: BigInt(n), key_cap: BigInt(n) }
      await s.t.action(internal.practice.checkReadiness, {})
    }
    await limits(660_000_000)
    await liveKey(s, true)
    await left(s, 0, '0')
    expect((await balance(s)).practice).toMatchObject({
      started: true,
      grantsOn: true,
      grantWaiting: false,
      giftCents: 500,
    })
    expect((await balance(s)).practice.refillFor).toBeUndefined()
    // Another day changes nothing: the limit is for all time.
    await s.t.run(async (ctx) => {
      for (const g of await ctx.db.query('practiceGrants').collect())
        await ctx.db.patch(g._id, { day: '2000-01-01' })
    })
    expect((await balance(s)).practice.refillFor).toBeUndefined()
    await limits(3_300_000_000)
    const { practice } = await balance(s)
    expect((await ask(s, practice.refillFor!)).code).toBe('ALLOWED')
  })

  it("offers a gift whose tokens are already there, also when the Tab's limits are below what the reader had", async () => {
    const s = await setup()
    await liveKey(s)
    // Two gifts so far, and then the limits went down to one.
    const had = (FIRST * BigInt(2)).toString()
    await s.t.run(async (ctx) => {
      const grant = (await ctx.db.query('practiceGrants').unique())!
      await ctx.db.patch(grant._id, { amount: had })
      const key = (await ctx.db.query('tabSessionKeys').unique())!
      await ctx.db.patch(key._id, { spendLimit: had })
    })
    node.limitOf = { reader_cap: FIRST, key_cap: FIRST }
    await s.t.action(internal.practice.checkReadiness, {})
    await left(s, 100, '1000000000')
    const { practice } = await balance(s)
    expect((await ask(s, practice.refillFor!)).code).toBe('ALLOWED')
    expect((await grants(s.t)).at(-1)!.amount).toBe('0')
  })

  it('offers nothing without a passing check, its limits, a price, or with an open alert; a press then says why', async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    const press = (await balance(s)).practice.refillFor!
    const offered = async () => (await balance(s)).practice.refillFor === press
    const readiness = (patch: Record<string, unknown>) =>
      s.t.run(async (ctx) => {
        const row = (await ctx.db.query('signerReadiness').unique())!
        await ctx.db.patch(row._id, patch)
        return row
      })

    const row = await readiness({ grantLimits: undefined })
    expect(await offered()).toBe(false)
    expect((await ask(s, press)).code).toBe('PRACTICE_NOT_READY')
    await readiness({ grantLimits: row.grantLimits })
    expect(await offered()).toBe(true)

    const priced = (fetchedAt: number) =>
      s.t.run(async (ctx) => {
        const price = (await ctx.db.query('xlmPriceCache').first())!
        await ctx.db.patch(price._id, { fetchedAt })
      })
    await priced(0)
    expect(await offered()).toBe(false)
    expect((await ask(s, press)).code).toBe('PRACTICE_PRICE_UNAVAILABLE')
    await priced(Date.now())
    expect(await offered()).toBe(true)

    const alert = await s.t.run(async (ctx) => {
      const first = (await ctx.db.query('practiceGrants').first())!
      const { _id, _creationTime, ...grant } = first
      return ctx.db.insert('practiceGrants', {
        ...grant,
        userId: await ctx.db.insert('users', {
          username: 'reader2',
          email: 'reader2@example.test',
          createdAt: 0,
          updatedAt: 0,
        }),
        reader: 'another reader',
        day: '2000-01-01',
        indexedAt: undefined,
        updatedAt: 0,
      })
    })
    expect(await offered()).toBe(false)
    expect((await ask(s, press)).code).toBe('PRACTICE_NOT_READY')
    await s.t.run((ctx) => ctx.db.delete(alert))
    expect(await offered()).toBe(true)

    // A check that ran out offers nothing until the next one. A press from
    // before it asks for that check itself.
    await readiness({ ready: false, checkedAt: 0 })
    expect(await offered()).toBe(false)
    expect((await ask(s, press)).code).toBe('ALLOWED')
  })

  it("offers nothing once the reader's grants of the day that cost a fee are used", async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    const { day } = (await grants(s.t))[0]!
    const add = () =>
      s.t.run((ctx) =>
        ctx.db.insert('practiceGrants', {
          userId: s.id,
          reader: READER,
          kind: 'key',
          amount: '0',
          feeStroops: '1',
          day,
          status: 'sent',
          indexedAt: Date.now(),
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      )
    await add()
    await add()
    const press = (await balance(s)).practice.refillFor!
    expect(press).toBeTruthy()
    const third = await add()
    expect((await balance(s)).practice.refillFor).toBeUndefined()
    await s.t.run((ctx) => ctx.db.delete(third))
    expect((await ask(s, press)).code).toBe('ALLOWED')
  })

  it('tells an operator yes or no about room for one more gift, and no value', async () => {
    const s = await setup()
    const room = () => s.t.query(internal.practiceStore.refillRoom, {})
    const all = {
      ready: true,
      dayShare: true,
      readerDay: true,
      readerTotal: true,
      tabKey: true,
      tabReader: true,
    }
    // Nothing checked yet: the Tab's limits are not known.
    expect(await room()).toEqual({
      ...all,
      ready: false,
      tabKey: false,
      tabReader: false,
    })
    await s.t.action(internal.practice.checkReadiness, {})
    expect(await room()).toEqual(all)

    const two = FIRST * BigInt(2)
    const day = 'PRACTICE_DAILY_BUDGET_STROOPS'
    vi.stubEnv(day, (FIRST * BigInt(4)).toString())
    expect(await room()).toEqual(all)
    vi.stubEnv(day, (FIRST * BigInt(4) - BigInt(1)).toString())
    expect(await room()).toEqual({ ...all, dayShare: false })
    vi.stubEnv(day, '5000000000')
    vi.stubEnv('PRACTICE_READER_DAILY_STROOPS', two.toString())
    vi.stubEnv('PRACTICE_READER_TOTAL_STROOPS', two.toString())
    expect(await room()).toEqual(all)
    vi.stubEnv('PRACTICE_READER_DAILY_STROOPS', (two - BigInt(1)).toString())
    expect(await room()).toEqual({ ...all, readerDay: false })
    vi.stubEnv('PRACTICE_READER_TOTAL_STROOPS', (two - BigInt(1)).toString())
    expect(await room()).toEqual({
      ...all,
      readerDay: false,
      readerTotal: false,
    })
    vi.stubEnv('PRACTICE_READER_DAILY_STROOPS', two.toString())
    vi.stubEnv('PRACTICE_READER_TOTAL_STROOPS', two.toString())
    for (const [name, answer] of [
      ['key_cap', 'tabKey'],
      ['reader_cap', 'tabReader'],
    ] as const) {
      await onTab(name)(s, two)
      expect(await room()).toEqual(all)
      await onTab(name)(s, two - BigInt(1))
      expect(await room()).toEqual({ ...all, [answer]: false })
    }

    await s.t.run(async (ctx) => {
      const price = (await ctx.db.query('xlmPriceCache').first())!
      await ctx.db.patch(price._id, { fetchedAt: 0 })
    })
    expect(await room()).toBeNull()
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    expect(await room()).toBeNull()
    const fn = refillRoom as unknown as Record<string, unknown>
    expect([fn.isInternal, !!fn.isPublic]).toEqual([true, false])
  })

  it('keeps an indexed grant pending until its cents arrive, including a legacy zero-token reservation', async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 50)
    const press = (await balance(s)).practice.refillFor!
    const pending = await s.t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.id,
        sessionId: s.sessionId,
        reader: READER,
        kind: 'gift',
        keyId: 0,
        cents: 500,
        amount: '1',
        day: '2000-01-01',
        status: 'pending',
        indexedAt: Date.now(),
        createdAt: 1,
        updatedAt: Date.now(),
      })
    )
    for (const amount of ['1', '0']) {
      await s.t.run((ctx) => ctx.db.patch(pending, { amount }))
      const { practice } = await balance(s)
      expect(practice.grantWaiting).toBe(true)
      expect(practice.refillFor).toBeUndefined()
      expect((await ask(s, press)).code).toBe('PRACTICE_INDEX_WAITING')
    }
    await s.t.mutation(internal.practiceStore.finish, {
      grantId: pending,
      noSend: true,
      now: Date.now(),
    })
    await left(s, 50)
    expect((await ask(s, press)).code).toBe('PRACTICE_REFILL_CHANGED')
    expect(await grants(s.t)).toHaveLength(2)
  })

  it('offers nothing while a new key is being registered, and then the new key', async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    const old = (await balance(s)).practice.refillFor!
    const renewal = await s.t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.id,
        reader: READER,
        kind: 'key',
        replaces: 0,
        amount: '0',
        day: '2000-01-01',
        status: 'pending',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    for (const status of ['pending', 'sent'] as const) {
      await s.t.run((ctx) => ctx.db.patch(renewal, { status }))
      const { practice } = await balance(s)
      expect(practice.refillFor).toBeUndefined()
      expect(practice.refillKeyId).toBeUndefined()
      expect(practice.refillNew).toBeUndefined()
      // No money is on its way, so the page does not wait for a gift.
      expect(practice.grantWaiting).toBe(false)
      expect((await ask(s, old)).code).toBe('PRACTICE_REFILL_CHANGED')
    }
    // The index sees the new key and its grant in one write.
    await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...key } = (await ctx.db
        .query('tabSessionKeys')
        .unique())!
      await ctx.db.insert('tabSessionKeys', {
        ...key,
        keyId: 1,
        publicKey: 'cd'.repeat(32),
      })
      await ctx.db.patch(renewal, { indexedAt: Date.now(), keyId: 1 })
    })
    const { practice } = await balance(s)
    expect(practice.refillKeyId).toBe(1)
    expect((await ask(s, old)).code).toBe('PRACTICE_REFILL_CHANGED')
    expect((await ask(s, practice.refillFor!)).code).toBe('ALLOWED')
    // The signed call raises the new key (the fixture's answer names no key).
    const sent = node.calls.filter((c) => c.name === 'grant_gift').at(-1)!
    expect(scValToNative(sent.args[3] as xdr.ScVal)).toEqual(['Raise', 1])
  })

  it('an offer from an old ledger mark is refused once; the next one gives one gift', async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    // The mark says the key has a month left; the event job's row says it has
    // ended. A page never sees the two this far apart (`ledger-mark.test.ts`).
    const { mark, end } = await s.t.run(async (ctx) => {
      const job = (await ctx.db.query('chainCursor').unique())!
      const key = (await ctx.db.query('tabSessionKeys').unique())!
      const mark = await ctx.db.insert('ledgerMarks', {
        network: 'TESTNET',
        chainEpoch: job.chainEpoch,
        latestLedger: job.latestLedger,
        readAt: job.updatedAt,
        stopped: false,
      })
      await ctx.db.patch(job._id, { latestLedger: key.validUntilLedger })
      return { mark, end: key.validUntilLedger }
    })
    const { practice } = await balance(s)
    expect(practice.refillKeyId).toBe(0)
    const sent = node.sent.length
    for (let i = 0; i < 2; i++)
      expect((await ask(s, practice.refillFor!)).code).toBe(
        'PRACTICE_REFILL_CHANGED'
      )
    expect(await grants(s.t)).toHaveLength(1)
    expect(node.sent).toHaveLength(sent)
    // The mark follows: the page is asked again and offers a new key.
    await s.t.run((ctx) => ctx.db.patch(mark, { latestLedger: end }))
    const next = (await balance(s)).practice
    expect(next.refillKeyId).toBeUndefined()
    const press = next.refillNew!.refillFor
    const replies = await Promise.all([askNew(s, press), askNew(s, press)])
    expect(replies.filter((r) => r.code === 'ALLOWED').length).toBeGreaterThan(
      0
    )
    expect(await grants(s.t)).toHaveLength(2)
    expect(node.sent).toHaveLength(sent + 1)
  })

  it("a press refused at the key's cap sends nothing, and is not offered again that day", async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    const press = (await balance(s)).practice.refillFor!
    const sent = node.sent.length
    node.tabRefuses = { code: 56, raiseOnly: true }
    expect((await ask(s, press)).code).toBe('PRACTICE_KEY_NEEDED')
    const refused = (await grants(s.t)).at(-1)!
    expect(refused).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_KEY_CAP',
    })
    const { practice } = await balance(s)
    expect(practice.grantWaiting).toBe(false)
    expect(practice.refillFor).toBeUndefined()
    expect((await ask(s, press)).code).toBe('PRACTICE_REFILL_CHANGED')
    expect(await grants(s.t)).toHaveLength(2)
    expect(node.sent).toHaveLength(sent)
    expect((await balance(s)).tokens[0]!.pots.gift.availableCents).toBe(100)
    // Another day asks the Tab again.
    await s.t.run((ctx) => ctx.db.patch(refused._id, { day: '2000-01-01' }))
    node.tabRefuses = null
    const next = (await balance(s)).practice.refillFor!
    expect(next).not.toBe(press)
    expect((await ask(s, next)).code).toBe('ALLOWED')
  })

  it('offers again when the new key did not come', async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    await s.t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.id,
        reader: READER,
        kind: 'key',
        amount: '0',
        day: '2000-01-01',
        status: 'failed',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    const { practice } = await balance(s)
    expect(practice.refillKeyId).toBe(0)
    expect((await ask(s, practice.refillFor!)).code).toBe('ALLOWED')
  })

  it('rechecks the phone, key, gift size, pause and closing state before reserving', async () => {
    const s = await setup()
    await liveKey(s, true)
    await left(s, 100)
    const press = (await balance(s)).practice.refillFor!
    const { account, key } = await s.t.run(async (ctx) => {
      const { _id, _creationTime, ...old } = (await ctx.db
        .query('tabSessionKeys')
        .unique())!
      const key = await ctx.db.insert('tabSessionKeys', {
        ...old,
        keyId: 1,
        publicKey: 'cd'.repeat(32),
      })
      return { account: old.tabAccountId, key }
    })
    const next = (await balance(s)).practice
    expect(next.refillKeyId).toBe(1)
    expect(next.refillFor).not.toBe(press)
    expect((await ask(s, press)).code).toBe('PRACTICE_REFILL_CHANGED')
    await s.t.run((ctx) => ctx.db.patch(key, { revoked: true }))
    expect((await balance(s)).practice.refillKeyId).toBe(0)
    expect((await ask(s, next.refillFor!)).code).toBe('PRACTICE_REFILL_CHANGED')
    vi.stubEnv('PRACTICE_GIFT_CENTS', '300')
    expect((await balance(s)).practice.giftCents).toBe(300)
    expect((await ask(s, press)).code).toBe('PRACTICE_REFILL_CHANGED')
    vi.stubEnv('PRACTICE_GIFT_CENTS', '500')
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    expect((await balance(s)).practice.refillFor).toBeUndefined()
    expect((await ask(s, press)).code).toBe('PRACTICE_PAUSED')
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'true')
    await s.t.run((ctx) => ctx.db.patch(account, { status: 'CLOSING' }))
    expect((await balance(s)).practice.refillFor).toBeUndefined()
    expect((await ask(s, press)).code).toBe('PRACTICE_REFILL_CHANGED')
    expect(await grants(s.t)).toHaveLength(1)
    expect(node.sent).toHaveLength(1)
  })

  describe('from a phone that does not hold the live key', () => {
    /** The reader has spent it all, and the first phone's key ended. */
    async function ended(over: Record<string, string> = {}) {
      const s = await setup(over)
      await liveKey(s, true)
      await left(s, 0, '0')
      await s.t.run(async (ctx) => {
        const key = (await ctx.db.query('tabSessionKeys').unique())!
        await ctx.db.patch(key._id, { validUntilLedger: 1 })
      })
      return s
    }
    /** The index sees the last gift, and its new key where it has one. */
    const seen = (s: Reader) =>
      s.t.run(async (ctx) => {
        const gift = (await ctx.db.query('practiceGrants').collect()).at(-1)!
        await ctx.db.patch(gift._id, { indexedAt: Date.now() })
        const { _id, _creationTime, ...key } = (await ctx.db
          .query('tabSessionKeys')
          .first())!
        await ctx.db.insert('tabSessionKeys', {
          ...key,
          keyId: 1,
          publicKey: gift.devicePublicKey!,
          validUntilLedger: 101_000,
          spendLimit: gift.amount,
        })
      })
    const lastCall = () =>
      scValToNative(
        node.calls.filter((c) => c.name === 'grant_gift').at(-1)!
          .args[3] as xdr.ScVal
      )

    it('one press gives one gift with a new key, and a lost answer asked again gives the first one', async () => {
      const s = await ended()
      const { practice } = await balance(s)
      expect(practice.refillFor).toBeUndefined()
      expect(practice.refillKeyId).toBeUndefined()
      const press = practice.refillNew!.refillFor
      const sent = node.sent.length
      const first = await askNew(s, press)
      expect(first.code).toBe('ALLOWED')
      expect(lastCall().slice(0, 1)).toEqual(['New'])
      expect(Buffer.from(lastCall()[1]).toString('hex')).toBe(NEW_KEY)
      const gift = (await grants(s.t)).at(-1)!
      expect(gift).toMatchObject({
        kind: 'gift',
        status: 'sent',
        cents: 500,
        devicePublicKey: NEW_KEY,
        credentialId: 'cred-reader1',
        sessionId: s.sessionId,
        expectedEvent: 'session_granted',
      })
      // On its way: no phone is offered another.
      expect((await balance(s)).practice).toMatchObject({ grantWaiting: true })
      expect((await balance(s)).practice.refillNew).toBeUndefined()

      const same = { txHash: gift.txHash, amount: gift.amount }
      expect((await askNew(s, press)).value).toMatchObject(same)
      await seen(s)
      await left(s, 100)
      expect((await askNew(s, press)).value).toMatchObject(same)
      // The first day is over.
      await s.t.run((ctx) => ctx.db.patch(gift._id, { day: '2000-01-01' }))
      expect((await askNew(s, press)).value).toMatchObject(same)
      // An older page names no press: its same key on another day is used.
      const older = s.as.action(api.practice.grantDaily, {
        devicePublicKey: NEW_KEY,
        extractable: false,
      })
      expect((await outcome(older)).code).toBe('PRACTICE_KEY_USED')

      // Another phone's late press, and this key with the next offer.
      expect((await askNew(s, press, 'aa'.repeat(32))).code).toBe(
        'PRACTICE_REFILL_CHANGED'
      )
      const next = (await balance(s)).practice
      expect(next.refillKeyId).toBe(1)
      expect((await askNew(s, next.refillNew!.refillFor)).code).toBe(
        'PRACTICE_KEY_USED'
      )
      expect(await grants(s.t)).toHaveLength(2)
      expect(node.sent).toHaveLength(sent + 1)
      expect((await ask(s, next.refillFor!)).code).toBe('ALLOWED')
    })

    it('two phones that press at once get one gift', async () => {
      const s = await setup({ PRACTICE_READER_DAILY_STROOPS: '2000000000' })
      await liveKey(s, true)
      await left(s, 0, '0')
      const { practice } = await balance(s)
      const sent = node.sent.length
      const replies = await Promise.all([
        askNew(s, practice.refillNew!.refillFor),
        ask(s, practice.refillFor!),
        askNew(s, practice.refillNew!.refillFor, 'aa'.repeat(32)),
      ])
      expect(replies.map((r) => r.code)).toEqual([
        'ALLOWED',
        'PRACTICE_INDEX_WAITING',
        'PRACTICE_INDEX_WAITING',
      ])
      await seen(s)
      await left(s, 0, '0')
      expect((await ask(s, practice.refillFor!)).code).toBe(
        'PRACTICE_REFILL_CHANGED'
      )
      expect(await grants(s.t)).toHaveLength(2)
      expect(node.sent).toHaveLength(sent + 1)
      // The first phone's key is still live, and it can ask with a new one.
      const after = (await balance(s)).practice
      expect(after.refillKeyId).toBe(1)
      const again = () => askNew(s, after.refillNew!.refillFor, 'aa'.repeat(32))
      const gift = await again()
      expect(gift.code).toBe('ALLOWED')
      expect(await again()).toEqual(gift)
      expect(await grants(s.t)).toHaveLength(3)
    })

    it('neither offer is taken in the place of the other', async () => {
      const s = await setup()
      await liveKey(s, true)
      await left(s, 0, '0')
      const { practice } = await balance(s)
      expect((await ask(s, practice.refillNew!.refillFor)).code).toBe(
        'PRACTICE_REFILL_CHANGED'
      )
      expect((await askNew(s, practice.refillFor!)).code).toBe(
        'PRACTICE_REFILL_CHANGED'
      )
      expect(await grants(s.t)).toHaveLength(1)
    })

    it('a gift whose tokens are already there still sends the new key', async () => {
      const s = await setup()
      await liveKey(s, true)
      await left(s, 100, '1000000000')
      const { practice } = await balance(s)
      const { refillFor, signedInUntil } = practice.refillNew!
      const sent = node.sent.length
      // No money moves, and the key needs the passkey sign-in all the same.
      const now = vi.spyOn(Date, 'now')
      try {
        now.mockReturnValue(Math.floor(signedInUntil!) + 1)
        expect((await askNew(s, refillFor)).code).toBe('SIGN_IN_AGAIN')
      } finally {
        now.mockRestore()
      }
      expect(node.sent).toHaveLength(sent)
      expect((await askNew(s, refillFor)).code).toBe('ALLOWED')
      expect(lastCall()[0]).toBe('New')
      expect(node.sent).toHaveLength(sent + 1)
      expect((await grants(s.t)).at(-1)).toMatchObject({
        amount: '0',
        cents: 500,
        feeStroops: GRANT_FEE_COMMIT.toString(),
      })
    })

    it('with the tokens already there, a new key still needs a fee and a limit that holds them', async () => {
      const s = await setup()
      await liveKey(s, true)
      const cover = BigInt(1_000_000_000)
      await left(s, 100, cover.toString())
      const { practice } = await balance(s)
      const press = practice.refillNew!.refillFor
      const raise = { refillKeyId: 0, refillFor: practice.refillFor }
      const refused = async (code: string) => {
        const now = (await balance(s)).practice
        expect(now).toMatchObject(raise)
        expect(now.refillNew).toBeUndefined()
        expect((await askNew(s, press)).code).toBe(code)
      }

      // Room for the first grant's fee and no later one.
      const fees = 'PRACTICE_DAILY_FEE_BUDGET_STROOPS'
      vi.stubEnv(fees, GRANT_FEE_COMMIT.toString())
      await refused('PRACTICE_BUSY')
      vi.stubEnv(fees, undefined)

      // The Tab counts no gift for the reader or the day here. It does cap
      // the new key.
      const caps = async (key_cap: bigint) => {
        node.limitOf = { reader_cap: FIRST, daily_cap: FIRST, key_cap }
        await s.t.action(internal.practice.checkReadiness, {})
        await s.t.run(async (ctx) => {
          const grant = (await ctx.db.query('practiceGrants').first())!
          await ctx.db.patch(grant._id, { amount: cover.toString() })
          const day = (await ctx.db.query('practiceDays').unique())!
          await ctx.db.patch(day._id, { givenStroops: cover.toString() })
        })
      }
      await caps(cover - BigInt(1))
      await refused('PRACTICE_KEY_NEEDED')
      await caps(cover)
      expect((await balance(s)).practice).toMatchObject({
        ...raise,
        refillNew: practice.refillNew,
      })
      expect((await askNew(s, press)).code).toBe('ALLOWED')
    })

    it('a live key at its limit leaves the offer for a new key', async () => {
      const s = await setup()
      await liveKey(s, true)
      await left(s, 0, '0')
      const { practice } = await balance(s)
      // By the limit as last read: it holds one gift, and that key had more.
      await onTab('key_cap')(s, FIRST)
      const full = (await balance(s)).practice
      expect(full.refillFor).toBeUndefined()
      expect(full.refillNew).toEqual(practice.refillNew)
      // And by the Tab's own answer to a raise.
      await onTab('key_cap')(s, FIRST * BigInt(9))
      expect((await balance(s)).practice.refillFor).toBe(practice.refillFor)
      node.tabRefuses = { code: 56, raiseOnly: true }
      expect((await ask(s, practice.refillFor!)).code).toBe(
        'PRACTICE_KEY_NEEDED'
      )
      const next = (await balance(s)).practice
      expect(next.refillFor).toBeUndefined()
      expect((await askNew(s, next.refillNew!.refillFor)).code).toBe('ALLOWED')
    })

    it('an ask that failed for sure goes again with the same key and the new offer', async () => {
      const s = await ended()
      const press = (await balance(s)).practice.refillNew!.refillFor
      const before = await given(s.t)
      node.tabRefuses = { code: 54 }
      expect((await askNew(s, press)).code).toBe('PRACTICE_BUSY')
      expect(await given(s.t)).toEqual(before)
      node.tabRefuses = null
      expect((await askNew(s, press)).code).toBe('PRACTICE_REFILL_CHANGED')
      const next = (await balance(s)).practice.refillNew!.refillFor
      expect(next).not.toBe(press)
      expect((await askNew(s, next)).code).toBe('ALLOWED')
    })

    it('needs a passkey sign-in of the last ten minutes, and says until when it holds', async () => {
      const s = await ended()
      const made = await s.t.run(
        async (ctx) => (await ctx.db.get(s.sessionId))!._creationTime
      )
      const { refillFor, signedInUntil } = (await balance(s)).practice
        .refillNew!
      expect(signedInUntil).toBe(made + 10 * 60_000)

      // Whole milliseconds, as a clock has: a row's creation time can carry a
      // fraction.
      const last = Math.floor(signedInUntil!)
      const now = vi.spyOn(Date, 'now')
      try {
        now.mockReturnValue(last)
        expect((await balance(s)).practice.refillNew).toEqual({
          refillFor,
          signedInUntil,
        })
        now.mockReturnValue(last + 1)
        expect((await balance(s)).practice.refillNew).toEqual({
          refillFor,
          signedInUntil: null,
        })
        const windows = () =>
          s.t.run((ctx) => ctx.db.query('rateLimits').collect())
        const before = [await windows(), await given(s.t)]
        expect((await askNew(s, refillFor)).code).toBe('SIGN_IN_AGAIN')
        expect([await windows(), await given(s.t)]).toEqual(before)
        expect(await grants(s.t)).toHaveLength(1)
      } finally {
        now.mockRestore()
      }
      expect((await askNew(s, refillFor)).code).toBe('ALLOWED')
    })

    it("a stop from another browser ends the stopped phone's sign-in for the offer, and the browser that asked keeps its own", async () => {
      const s = await setup({
        CHAIN_V2_ENABLED: 'true',
        TOKEN_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32, 9)),
      })
      await liveKey(s, true)
      await left(s, 0, '0')
      /** The passkey used now, in one more browser. */
      const signIn = async () => {
        const sessionId = await s.t.run(async (ctx) => {
          const row = (await ctx.db.query('passkeyCredentials').unique())!
          await ctx.db.patch(row._id, { lastUsedAt: row.lastUsedAt + 1 })
          const sid = await ctx.db.insert('authSessions', {
            userId: s.id,
            expirationTime: Date.now() + 86_400_000,
          })
          await bindFixtureSession(ctx, sid)
          return sid
        })
        const as = pageOf(s.t, `${s.id}|${sessionId}`)
        return { ...s, sessionId, as }
      }
      const stop = (from: Reader) =>
        from.as.mutation(api.tabs.prepareRevokeKey, {
          keyId: 0,
          otherDevice: true,
        })
      const offer = async (on: Reader) => (await balance(on)).practice

      const laptop = await signIn()
      const phone = await signIn()
      const { refillFor, signedInUntil } = (await offer(phone)).refillNew!
      expect(signedInUntil).toEqual(expect.any(Number))
      await stop(laptop)
      const stopped = await offer(phone)
      expect(stopped.refillFor).toBeUndefined()
      expect(stopped.refillNew).toEqual({ refillFor, signedInUntil: null })
      expect((await askNew(phone, refillFor)).code).toBe('SIGN_IN_AGAIN')
      expect(await grants(s.t)).toHaveLength(1)

      // The reader signs in on the laptop again and asks once more.
      const back = await signIn()
      const own = (await offer(back)).refillNew!
      expect(own).toEqual({ refillFor, signedInUntil: expect.any(Number) })
      await stop(back)
      expect((await offer(back)).refillNew).toEqual(own)
      expect((await offer(phone)).refillNew!.signedInUntil).toBeNull()
      expect((await askNew(back, refillFor)).code).toBe('ALLOWED')
    })

    it('is not offered to an account with another way to sign in, which keeps the offer for its live key', async () => {
      const s = await setup()
      await liveKey(s, true)
      await left(s, 0, '0')
      const press = (await balance(s)).practice.refillNew!.refillFor
      await s.t.run((ctx) =>
        ctx.db.insert('authAccounts', {
          userId: s.id,
          provider: 'password',
          providerAccountId: 'reader1@example.test',
        })
      )
      const { practice } = await balance(s)
      expect(practice.refillNew).toBeUndefined()
      expect((await askNew(s, press)).code).toBe('PRACTICE_NOT_PASSKEY')
      expect((await ask(s, practice.refillFor!)).code).toBe('ALLOWED')
    })
  })

  it('a raise refused at the key cap comes with a new key at once, when the browser presents one', async () => {
    const s = await setup()
    await liveKey(s)
    node.tabRefuses = { code: 56, raiseOnly: true }
    const g = await outcome(
      s.as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(g.code).toBe('ALLOWED')
    const gifts = (await grants(s.t)).filter((r) => r.kind === 'gift')
    expect(gifts.map((r) => [r.status, r.error ?? null])).toEqual([
      ['failed', 'PRACTICE_KEY_CAP'],
      ['sent', null],
    ])
    const sent = node.calls.filter((c) => c.name === 'grant_gift').at(-1)!
    const key = scValToNative(sent.args[3] as xdr.ScVal)
    expect(key[0]).toBe('New')
  })

  it('a daily grant reads no events of its own: it waits for the index, as before', async () => {
    const s = await setup()
    await liveKey(s)
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: { body: string }) => {
        asked.push(JSON.parse(init.body).method)
        throw new Error('no network in tests')
      })
    )
    const sent = node.sent.length
    const g = await outcome(
      s.as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(g.code).toBe('ALLOWED')
    expect(node.sent.length).toBe(sent + 1)
    expect(asked).not.toContain('getEvents')
  })

  it('a new key refused at the key cap is not a raise: no second fallback, a settings answer', async () => {
    const s = await setup()
    await liveKey(s)
    // Every grant_gift is refused with 56: the raise, then the new key.
    node.tabRefuses = { code: 56 }
    const g = await outcome(
      s.as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(g.code).toBe('PRACTICE_NOT_READY')
    const gifts = (await grants(s.t)).filter((r) => r.kind === 'gift')
    expect(gifts.map((r) => r.status)).toEqual(['failed', 'failed'])
    expect(gifts[0]!.error).toBe('PRACTICE_KEY_CAP')
    expect(gifts[1]!.error).not.toBe('PRACTICE_KEY_CAP')
    expect(node.sent).toHaveLength(1)
  })

  it("a key-cap close from another day does not stop today's raise", async () => {
    const s = await setup()
    await liveKey(s)
    await s.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.insert('practiceGrants', {
        userId: user._id,
        reader: READER,
        kind: 'gift',
        amount: '1',
        day: '2000-01-02',
        status: 'failed',
        error: 'PRACTICE_KEY_CAP',
        createdAt: 0,
        updatedAt: 0,
      })
    })
    const g = await outcome(
      s.as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(g.code).toBe('ALLOWED')
    const sent = node.calls.filter((c) => c.name === 'grant_gift').at(-1)!
    expect(scValToNative(sent.args[3] as xdr.ScVal)[0]).toBe('Raise')
  })

  it('without a device key it asks for one, and the next gift comes with a new key', async () => {
    const s = await setup()
    await liveKey(s)
    node.tabRefuses = { code: 56, raiseOnly: true }
    const g = await outcome(s.as.action(api.practice.grantDaily, {}))
    expect(g.code).toBe('PRACTICE_KEY_NEEDED')
    const again = await outcome(
      s.as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(again.code).toBe('ALLOWED')
    const sent = node.calls.filter((c) => c.name === 'grant_gift').at(-1)!
    expect(scValToNative(sent.args[3] as xdr.ScVal)[0]).toBe('New')
  })
})

describe('the treasury readiness fails closed', () => {
  const cases: [
    string,
    () => Record<string, string | undefined>,
    () => void,
    string,
  ][] = [
    [
      'a malformed secret',
      () => ({ PRACTICE_TREASURY_SECRET: 'SNOTASECRET' }),
      () => {},
      'secret_invalid',
    ],
    [
      'a secret for another address',
      () => ({ PRACTICE_TREASURY_PUBLIC_KEY: Keypair.random().publicKey() }),
      () => {},
      'secret_mismatch',
    ],
    [
      'a treasury that is not the grantor',
      () => ({}),
      () => {
        node.grantor = false
      },
      'not_grantor',
    ],
    [
      'a balance under the floor plus one gift',
      () => ({}),
      () => {
        node.balance = '100000001'
      },
      'below_floor_plus_gift',
    ],
    [
      'a Tab config read that throws',
      () => ({}),
      () => {
        node.configThrows = true
      },
      'config_unreadable',
    ],
    [
      'a Tab with no grant limits set',
      () => ({}),
      () => {
        node.grantLimits = null
      },
      'grant_limits_unset',
    ],
    [
      'grant limits below the gift',
      () => ({}),
      () => {
        node.grantLimits = BigInt(471_327_571)
      },
      'grant_limits_below_gift',
    ],
    [
      'a Tab config that cannot be read',
      () => ({}),
      () => {
        node.minDeposit = BigInt(0)
      },
      'config_unreadable',
    ],
  ]

  for (const [name, over, arrange, failed] of cases) {
    it(`${name}: not ready, the public answer is false, and no grant is signed`, async () => {
      const { t, as } = await setup(over())
      arrange()
      const r = await t.action(internal.practice.checkReadiness, {})
      expect(r?.ready).toBe(false)
      expect(r?.failed).toContain(failed)
      expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(
        false
      )
      signs.n = 0
      const g = await first(as)
      expect(g.code).toBe('PRACTICE_NOT_READY')
      expect(g.message).toBe('Practice money is not available right now.')
      // The gift's simulation may have run beside the check; nothing is
      // signed.
      expect(signs.n).toBe(0)
      expect(node.sent).toEqual([])
      // The refused grant gives its place in the day back.
      expect((await grants(t))[0]!.status).toBe('failed')
      expect(await given(t)).toEqual(['0'])
    })
  }

  it('ready: a signed simulation of has_role ran, nothing was sent, and with the sponsor ready the public answer is true', async () => {
    const { t } = await setup()
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toEqual(['no_confirmed_grant_yet'])
    expect(node.simulated).toEqual([
      'has_role',
      'config',
      'grant_limits',
      'grant_session',
    ])
    expect(node.sent).toEqual([])
    await t.mutation(internal.sponsorStore.recordReadiness, {
      service: 'sponsor',
      ready: true,
      failed: [],
      warnings: [],
      fingerprint: 'f',
    })
    expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(true)
  })
})

describe('a grant is recorded before it is sent', () => {
  it('confirmed: sent with key 0, and the cap is the whole gift', async () => {
    const { t, as } = await setup()
    const g = await first(as)
    expect(g.code).toBe('ALLOWED')
    const v = g.value as { keyId: number; amount: string; spendLimit: string }
    expect(v.keyId).toBe(0)
    expect(v.spendLimit).toBe(v.amount)
    expect((await grants(t))[0]).toMatchObject({ status: 'sent', keyId: 0 })
  })

  it('a send that throws leaves the grant pending with its hash, and the client is told to wait', async () => {
    const { t, as } = await setup()
    node.send = 'throws'
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_PENDING')
    expect(g.message).toBe('Waiting for Stellar testnet to confirm it.')
    const [row] = await grants(t)
    expect(row).toMatchObject({ status: 'pending', txHash: node.sent[0] })
    expect(row!.maxTime).toBeGreaterThan(Math.floor(Date.now() / 1000))
  })

  it('the node refusing it fails the grant, gives the budget back, and says nothing was sent', async () => {
    const { t, as } = await setup()
    node.send = 'error'
    const g = await first(as)
    expect(g.code).toBe('SPONSOR_SEND_REFUSED')
    expect(g.message).toBe('That did not go through. Nothing was sent.')
    expect((await grants(t))[0]!.status).toBe('failed')
    expect(await given(t)).toEqual(['0'])
  })

  it.each([
    [
      'its sequence number: the fee commitment goes back too, and it is asked for again',
      'bad_seq',
      '0',
      'PRACTICE_PENDING',
    ],
    [
      'a queue that takes no more now: the fee commitment goes back too, and it is asked for again',
      'try_again',
      '0',
      'PRACTICE_PENDING',
    ],
    [
      'another reason: the fee stays committed, and the answer is final',
      'error',
      GRANT_FEE_COMMIT.toString(),
      'SPONSOR_SEND_REFUSED',
    ],
  ] as const)('refused for %s', async (_name, send, fee, said) => {
    const { t, as } = await setup()
    node.send = send
    expect((await first(as)).code).toBe(said)
    const row = (await grants(t))[0]!
    expect(row).toMatchObject({ status: 'failed', txHash: node.sent[0] })
    expect(row.feeStroops ?? '0').toBe(fee)
    const dayFees = async () =>
      (await t.run((ctx) => ctx.db.query('practiceDays').collect())).map(
        (d) => d.feeStroops
      )
    expect(await dayFees()).toEqual([fee])
    expect(await given(t)).toEqual(['0'])
    // Closing it again, and the reconciler, give nothing back twice.
    await t.mutation(internal.practiceStore.fail, {
      grantId: row._id,
      error: 'again',
      force: true,
      noFee: true,
      now: Date.now(),
    })
    await t.action(internal.practice.reconcile, {})
    expect(await dayFees()).toEqual([fee])
    // Closed, so the same browser can ask: a new grant, with its own fee and
    // amount, each counted once.
    node.send = 'pending'
    expect((await first(as)).code).toBe('ALLOWED')
    const [closed, again] = await grants(t)
    expect(await grants(t)).toHaveLength(2)
    expect(closed).toMatchObject({ _id: row._id, status: 'failed' })
    expect(again).toMatchObject({
      status: 'sent',
      feeStroops: GRANT_FEE_COMMIT.toString(),
    })
    expect(await dayFees()).toEqual([
      (BigInt(fee) + GRANT_FEE_COMMIT).toString(),
    ])
    expect(await given(t)).toEqual([again!.amount])
  })
})

describe('the reconciler closes grants by the chain', () => {
  async function pending() {
    const s = await setup()
    node.send = 'throws'
    await first(s.as)
    const [row] = await grants(s.t)
    await s.t.run(async (ctx) =>
      ctx.db.patch(row!._id, { updatedAt: Date.now() - 200_000 })
    )
    return { ...s, row: row! }
  }

  it('not found before the time bound stays pending; success later finishes it with key 0', async () => {
    const { t, row } = await pending()
    node.get = 'not_found'
    node.closeTime = row.maxTime! - 1
    vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
    await t.action(internal.practice.reconcile, {})
    expect((await grants(t))[0]!.status).toBe('pending')
    node.get = 'success'
    await t.action(internal.practice.reconcile, {})
    expect((await grants(t))[0]).toMatchObject({ status: 'sent', keyId: 0 })
  })

  it('not found past the time bound fails it and gives the budget back', async () => {
    const { t, row } = await pending()
    node.get = 'not_found'
    node.closeTime = row.maxTime! + 1
    await t.action(internal.practice.reconcile, {})
    expect((await grants(t))[0]).toMatchObject({
      status: 'failed',
      error: 'PRACTICE_NOT_LANDED',
    })
    expect(await given(t)).toEqual(['0'])
  })
})

describe('nothing but codes in the log lines a public caller can receive', () => {
  function captureLogs() {
    const lines: string[] = []
    const grab = (...a: unknown[]) => {
      lines.push(
        a.map((x) => (x instanceof Error ? x.message : String(x))).join(' ')
      )
    }
    for (const level of ['error', 'warn', 'log', 'info'] as const) {
      vi.spyOn(console, level).mockImplementation(grab)
    }
    return lines
  }
  afterEach(() => vi.restoreAllMocks())

  it("what a check found: a line of the timed check, a scheduled one for a reader's call", async () => {
    const { t, as } = await setup()
    const lines = captureLogs()
    const details = () =>
      t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter((f) => f.name.includes('logDetail'))
          .map((f) => f.args[0] as { detail: string })
          .filter(({ detail }) => detail.includes('no_confirmed_grant_yet'))
      )
    node.grantor = false
    expect((await first(as)).code).toBe('PRACTICE_NOT_READY')
    const scheduled = await details()
    expect(scheduled).toHaveLength(1)
    const found = scheduled[0]!
    expect(found).toMatchObject({
      source: 'practice',
      code: 'PRACTICE_NOT_READY',
    })
    expect(lines.join('\n')).not.toContain('no_confirmed_grant_yet')
    lines.length = 0
    await t.action(internal.practice.checkReadiness, {})
    expect(await details()).toEqual([found])
    expect(lines).toEqual([`[practice] PRACTICE_NOT_READY: ${found.detail}`])
  })

  it('a treasury under the floor at grant time: a fixed sentence, no figures', async () => {
    const { t, as } = await setup()
    await t.action(internal.practice.checkReadiness, {})
    node.balance = '5'
    const lines = captureLogs()
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_EMPTY')
    expect(g.message).toBe('Practice money is not available right now.')
    expect(lines.join('\n')).not.toMatch(/10000000000|\b5\b.*floor|floor/)
    expect(lines.join('\n')).toContain('PRACTICE_EMPTY')
  })

  it('an RPC failure with host and token in its text', async () => {
    const { as } = await setup()
    node.rpcThrows = 'MARKER rpc-internal.example:8000 token=abc'
    const lines = captureLogs()
    const g = await first(as)
    expect(g.message).not.toMatch(/MARKER|rpc-internal|token=/)
    expect(lines.join('\n')).not.toMatch(/MARKER|rpc-internal|token=/)
  })
})

describe('the same browser asking again', () => {
  it('gets its first grant back while it is sent, and "still pending" while it is pending', async () => {
    const { t, as } = await setup()
    const one = await first(as)
    expect(one.code).toBe('ALLOWED')
    const again = await first(as)
    expect(again.code).toBe('ALLOWED')
    expect(again.value).toMatchObject({
      txHash: (one.value as { txHash: string }).txHash,
      keyId: 0,
      amount: (one.value as { amount: string }).amount,
      spendLimit: (one.value as { amount: string }).amount,
    })
    // Only one grant was sent.
    expect(node.sent).toHaveLength(1)
    // While pending, the answer is to wait.
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('practiceGrants').collect())[0]!
      await ctx.db.patch(row._id, { status: 'pending' })
    })
    const waiting = await first(as)
    expect(waiting.code).toBe('PRACTICE_PENDING')
    expect(waiting.message).toBe('Waiting for Stellar testnet to confirm it.')
  })

  it('another device key is refused: the gift belongs to the first browser', async () => {
    const { as } = await setup()
    await first(as)
    const other = await outcome(
      as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(other.code).toBe('PRACTICE_ALREADY_STARTED')
    expect(node.sent).toHaveLength(1)
  })
})

describe('"not found" proves nothing outside the node history window', () => {
  it('a node whose history starts after the signing time leaves the grant pending', async () => {
    const s = await setup()
    node.send = 'throws'
    await first(s.as)
    const [row] = await grants(s.t)
    await s.t.run(async (ctx) =>
      ctx.db.patch(row!._id, { updatedAt: Date.now() - 200_000 })
    )
    node.get = 'not_found'
    node.closeTime = row!.maxTime! + 1000
    node.oldestCloseTime = row!.signedAt! + 300
    await s.t.action(internal.practice.reconcile, {})
    expect((await grants(s.t))[0]!.status).toBe('pending')
    node.get = 'success'
    await s.t.action(internal.practice.reconcile, {})
    expect((await grants(s.t))[0]).toMatchObject({ status: 'sent', keyId: 0 })
  })
})

describe("the first grant's session and the Tab's settlement", () => {
  it('records the credential id of the passkey that made the session', async () => {
    const { t, as } = await setup()
    expect((await first(as)).code).toBe('ALLOWED')
    const [row] = await grants(t)
    expect(row!.credentialId).toBe('cred-reader1')
  })

  it.each([
    ['off', 'false'],
    ['unset', undefined],
  ])(
    'settlement %s: the first grant is PRACTICE_PAUSED, with nothing reserved, read or sent',
    async (_name, value) => {
      const { t, as } = await setup({ SETTLEMENT_ENABLED: value })
      const g = await first(as)
      expect(g.code).toBe('PRACTICE_PAUSED')
      expect(g.message).toBe('Practice money is paused for now.')
      expect(await grants(t)).toEqual([])
      expect(node.ledgerReads).toBe(0)
      expect(node.simulated).toEqual([])
      expect(node.sent).toEqual([])
    }
  )

  it('a caller with no session id: SIGN_IN_AGAIN, with nothing reserved, read or sent', async () => {
    const { t, id } = await setup()
    const g = await first(pageOf(t, `${id}`))
    expect(g.code).toBe('SIGN_IN_AGAIN')
    expect(g.message).toBe('Sign in again with your passkey.')
    expect(await grants(t)).toEqual([])
    expect(node.ledgerReads).toBe(0)
    expect(node.sent).toEqual([])
  })

  it('a session the passkey did not make (a later passkey use): SIGN_IN_AGAIN', async () => {
    const { t, as, id } = await setup()
    await t.run(async (ctx) => {
      const c = (await ctx.db
        .query('passkeyCredentials')
        .withIndex('by_user', (q) => q.eq('userId', id))
        .first())!
      await ctx.db.patch(c._id, { lastUsedAt: c.lastUsedAt + 1 })
    })
    expect((await first(as)).code).toBe('SIGN_IN_AGAIN')
    expect(await grants(t)).toEqual([])
    expect(node.sent).toEqual([])
  })
})

describe('the first grant needs an account that signs in with its passkey only', () => {
  it('a password account with an added passkey: PRACTICE_NOT_PASSKEY, with nothing reserved or sent', async () => {
    const { t, as, id } = await setup()
    await t.run((ctx) =>
      ctx.db.insert('authAccounts', {
        userId: id,
        provider: 'password',
        providerAccountId: 'reader1@example.test',
      })
    )
    expect((await first(as)).code).toBe('PRACTICE_NOT_PASSKEY')
    expect(await grants(t)).toEqual([])
    expect(node.sent).toEqual([])
  })

  it('a passkey-only account inside the window gets the first grant once', async () => {
    const { t, as } = await setup()
    expect((await first(as)).code).toBe('ALLOWED')
    const other = 'ef'.repeat(32)
    const again = await outcome(
      as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: other,
      })
    )
    expect(again.code).toBe('PRACTICE_ALREADY_STARTED')
    expect(await grants(t)).toHaveLength(1)
    expect(node.sent).toHaveLength(1)
  })
})

describe('the signed-out offer', () => {
  /** The sponsor's readiness row, ready or not. */
  async function sponsorReady(t: T, ready = true) {
    await t.run((ctx) =>
      ctx.db.insert('signerReadiness', {
        service: 'sponsor',
        ready,
        readyUntil: ready ? Date.now() + 600_000 : 0,
        failed: ready ? [] : ['test'],
        warnings: [],
        fingerprint: 'sponsor',
        checkedAt: Date.now(),
      })
    )
  }
  /** Everything a first grant needs: both readiness rows ready. */
  async function ready(over: Record<string, string | undefined> = {}) {
    const s = await setup(over)
    await s.t.action(internal.practice.checkReadiness, {})
    await sponsorReady(s.t)
    return s
  }
  const offer = (t: T) => t.query(api.practiceOffer.offer, {})
  const NONE = { mode: 'none', giftCents: null }

  it('everything ready: grant, with the gift in cents and nothing else', async () => {
    const { t } = await ready()
    expect(await offer(t)).toEqual({ mode: 'grant', giftCents: 500 })
    const { t: t2 } = await ready({ PRACTICE_GIFT_CENTS: '250' })
    expect(await offer(t2)).toEqual({ mode: 'grant', giftCents: 250 })
  })

  it('a first grant over its fee cap at the last check: ready for readers who started, no offer; at the cap: grant', async () => {
    const { t } = await ready()
    node.grantSimFee = Number(GRANT_FEE_CAP) + 1
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toContain('grant_fee_over_cap')
    expect(await offer(t)).toEqual(NONE)
    expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(false)
    node.grantSimFee = Number(GRANT_FEE_CAP)
    await t.action(internal.practice.checkReadiness, {})
    expect((await offer(t)).mode).toBe('grant')
    expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(true)
    expect(node.sent).toEqual([])
  })

  it('a first grant that no transaction could pay for is over its cap, not unanswered', async () => {
    const { t } = await ready()
    node.grantSimFee = 4_605_604_383
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r).toMatchObject({ ready: true, failed: [] })
    expect(r?.warnings).toContain('grant_fee_over_cap')
    expect(r?.warnings).not.toContain('grant_not_simulated')
    expect(await offer(t)).toEqual(NONE)
  })

  it('a first grant the Tab refuses to simulate: no offer', async () => {
    const { t } = await ready()
    node.tabRefuses = { code: 54 }
    const r = await t.action(internal.practice.checkReadiness, {})
    expect(r?.warnings).toContain('grant_not_simulated')
    expect(await offer(t)).toEqual(NONE)
  })

  it.each(['deploy_fee_over_cap', 'deploy_not_simulated'])(
    "the sponsor's %s: no offer, and no first tip with a passkey",
    async (warning) => {
      const { t } = await ready()
      await t.run(async (ctx) => {
        const row = (await ctx.db.query('signerReadiness').collect()).find(
          (r) => r.service === 'sponsor'
        )!
        await ctx.db.patch(row._id, { warnings: [warning] })
      })
      expect(await offer(t)).toEqual(NONE)
      expect(await t.query(api.sponsorStore.passkeyTipAvailable, {})).toBe(
        false
      )
    }
  )

  it.each([
    ['grants off', { PRACTICE_GRANTS_ENABLED: 'false' }],
    ['the sponsor off', { SPONSOR_ENABLED: undefined }],
    ['settlement off', { SETTLEMENT_ENABLED: 'false' }],
    ['settlement unset', { SETTLEMENT_ENABLED: undefined }],
    ['the old Tab setting set', { TAB_PRE_GRANT_WASM: 'a'.repeat(64) }],
    ['settings that cannot hold', { PRACTICE_GIFT_CENTS: '5e2' }],
    ['not testnet', { STELLAR_NETWORK: 'PUBLIC' }],
  ])('a setting: %s gives none', async (_name, over) => {
    const { t } = await ready()
    for (const [k, v] of Object.entries(over)) vi.stubEnv(k, v ?? '')
    expect(await offer(t)).toEqual(NONE)
  })

  it('passkey registration closed: none', async () => {
    const { t } = await ready()
    registration.open = false
    try {
      expect(await offer(t)).toEqual(NONE)
    } finally {
      registration.open = true
    }
  })

  it('no practice readiness row, or one not ready: none', async () => {
    const { t } = await setup()
    await sponsorReady(t)
    expect(await offer(t)).toEqual(NONE)
    node.grantor = false
    await t.action(internal.practice.checkReadiness, {})
    expect(await offer(t)).toEqual(NONE)
  })

  it('no sponsor readiness row, or one not ready: none', async () => {
    const { t } = await setup()
    await t.action(internal.practice.checkReadiness, {})
    expect(await offer(t)).toEqual(NONE)
    await sponsorReady(t, false)
    expect(await offer(t)).toEqual(NONE)
  })

  it("a gift below the Tab's minimum deposit: none", async () => {
    const s = await setup()
    node.minDeposit = BigInt(1_000_000_000_000)
    await s.t.action(internal.practice.checkReadiness, {})
    await sponsorReady(s.t)
    expect(await offer(s.t)).toEqual(NONE)
  })

  it('an open alert: none; acknowledged: grant again', async () => {
    const { t } = await ready()
    const id = await t.run((ctx) =>
      ctx.db.insert('practiceUnexplained', {
        eventId: 'e1',
        txHash: 'f'.repeat(64),
        event: 'gift_granted',
        funder: treasury.publicKey(),
        reader: READER,
        amount: '1',
        ledger: 1,
        reason: 'no_record',
        seenAt: Date.now(),
      })
    )
    expect(await offer(t)).toEqual(NONE)
    await t.run((ctx) => ctx.db.patch(id, { acknowledgedAt: Date.now() }))
    expect((await offer(t)).mode).toBe('grant')
  })

  it('no current price: none', async () => {
    const { t } = await ready()
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query('xlmPriceCache').collect()) {
        await ctx.db.delete(r._id)
      }
    })
    expect(await offer(t)).toEqual(NONE)
  })

  // The first grant is 500 cents plus the 20% margin at 0.1273 USD:
  // 471,327,572 stroops.
  const GIFT = BigInt(471_327_572)
  const today = () => new Date().toISOString().slice(0, 10)

  it("today's budget with room for exactly one gift: grant; one stroop less: none", async () => {
    const { t } = await ready()
    const budget = BigInt(5_000_000_000)
    const id = await t.run((ctx) =>
      ctx.db.insert('practiceDays', {
        day: today(),
        givenStroops: (budget - GIFT).toString(),
      })
    )
    expect((await offer(t)).mode).toBe('grant')
    await t.run((ctx) =>
      ctx.db.patch(id, { givenStroops: (budget - GIFT + BigInt(1)).toString() })
    )
    expect(await offer(t)).toEqual(NONE)
  })

  it('the total budget with room for exactly one gift: grant; one stroop less: none', async () => {
    const { t } = await ready()
    const total = BigInt(20_000_000_000)
    const id = await t.run((ctx) =>
      ctx.db.insert('practiceTotals', {
        scope: 'all',
        givenStroops: (total - GIFT).toString(),
      })
    )
    expect((await offer(t)).mode).toBe('grant')
    await t.run((ctx) =>
      ctx.db.patch(id, { givenStroops: (total - GIFT + BigInt(1)).toString() })
    )
    expect(await offer(t)).toEqual(NONE)
  })

  it("today's fee budget with room for exactly one grant's fee: grant; one stroop less: none", async () => {
    const { t } = await ready()
    const feeBudget = BigInt(750_005_000)
    expect(GRANT_FEE_COMMIT).toBe(GRANT_FEE_CAP + BigInt(100))
    const id = await t.run((ctx) =>
      ctx.db.insert('practiceDays', {
        day: today(),
        givenStroops: '0',
        feeStroops: (feeBudget - GRANT_FEE_COMMIT).toString(),
      })
    )
    expect((await offer(t)).mode).toBe('grant')
    await t.run((ctx) =>
      ctx.db.patch(id, {
        feeStroops: (feeBudget - GRANT_FEE_COMMIT + BigInt(1)).toString(),
      })
    )
    expect(await offer(t)).toEqual(NONE)
  })

  it('later grants that used their half of the fee budget leave the offer open', async () => {
    const { t } = await ready()
    await t.run((ctx) =>
      ctx.db.insert('practiceDays', {
        day: today(),
        givenStroops: '0',
        feeStroops: '375002500',
        laterFeeStroops: '375002500',
      })
    )
    expect((await offer(t)).mode).toBe('grant')
  })

  it("a reader's daily cap of exactly one gift: grant; one stroop less: none", async () => {
    const { t } = await ready({
      PRACTICE_READER_DAILY_STROOPS: GIFT.toString(),
    })
    expect((await offer(t)).mode).toBe('grant')
    const { t: t2 } = await ready({
      PRACTICE_READER_DAILY_STROOPS: (GIFT - BigInt(1)).toString(),
    })
    expect(await offer(t2)).toEqual(NONE)
  })

  it('a sent grant never indexed past the wait: none; before the wait, or acknowledged: grant', async () => {
    const { t, id } = await ready()
    const at = (ms: number) =>
      t.run((ctx) =>
        ctx.db.insert('practiceGrants', {
          userId: id,
          reader: READER,
          kind: 'gift',
          amount: '1',
          day: today(),
          status: 'sent',
          txHash: 'a'.repeat(64),
          createdAt: ms,
          updatedAt: ms,
        })
      )
    const young = await at(Date.now() - 60_000)
    expect((await offer(t)).mode).toBe('grant')
    await t.run((ctx) => ctx.db.delete(young))
    const old = await at(Date.now() - 31 * 60_000)
    expect(await offer(t)).toEqual(NONE)
    await t.run((ctx) => ctx.db.patch(old, { alertAcknowledgedAt: Date.now() }))
    expect((await offer(t)).mode).toBe('grant')
  })

  it('a signed-in reader who has had the first grant: none; signed out, or after a failed first grant: grant', async () => {
    const { t, as } = await ready()
    expect((await as.query(api.practiceOffer.offer, {})).mode).toBe('grant')
    expect((await first(as)).code).toBe('ALLOWED')
    expect(await as.query(api.practiceOffer.offer, {})).toEqual(NONE)
    expect((await offer(t)).mode).toBe('grant')
    await t.run(async (ctx) => {
      for (const g of await ctx.db.query('practiceGrants').collect()) {
        await ctx.db.patch(g._id, { status: 'failed' })
      }
    })
    expect((await as.query(api.practiceOffer.offer, {})).mode).toBe('grant')
  })

  // The offer and the first grant read the same state the same way: a
  // grant offered is a grant given, and a refused grant is never offered.
  it.each([
    ['everything ready', async () => {}],
    [
      'the practice readiness not ready',
      async (s: Awaited<ReturnType<typeof setup>>) => {
        node.grantor = false
        await s.t.action(internal.practice.checkReadiness, {})
      },
    ],
    [
      "a gift below the Tab's minimum deposit",
      async (s: Awaited<ReturnType<typeof setup>>) => {
        node.minDeposit = BigInt(1_000_000_000_000)
        await s.t.action(internal.practice.checkReadiness, {})
      },
    ],
    [
      'an open alert',
      async (s: Awaited<ReturnType<typeof setup>>) => {
        await s.t.run((ctx) =>
          ctx.db.insert('practiceUnexplained', {
            eventId: 'e1',
            txHash: 'f'.repeat(64),
            event: 'gift_granted',
            funder: treasury.publicKey(),
            reader: READER,
            amount: '1',
            ledger: 1,
            reason: 'no_record',
            seenAt: Date.now(),
          })
        )
      },
    ],
    [
      "today's budget used up",
      async (s: Awaited<ReturnType<typeof setup>>) => {
        await s.t.run((ctx) =>
          ctx.db.insert('practiceDays', {
            day: today(),
            givenStroops: '5000000000',
          })
        )
      },
    ],
    [
      "today's fee budget used up",
      async (s: Awaited<ReturnType<typeof setup>>) => {
        await s.t.run((ctx) =>
          ctx.db.insert('practiceDays', {
            day: today(),
            givenStroops: '0',
            feeStroops: '100000000',
          })
        )
      },
    ],
    [
      "later grants' half of the fee budget used up",
      async (s: Awaited<ReturnType<typeof setup>>) => {
        await s.t.run((ctx) =>
          ctx.db.insert('practiceDays', {
            day: today(),
            givenStroops: '0',
            feeStroops: '50000000',
            laterFeeStroops: '50000000',
          })
        )
      },
    ],
    [
      'no current price',
      async (s: Awaited<ReturnType<typeof setup>>) => {
        await s.t.run(async (ctx) => {
          for (const r of await ctx.db.query('xlmPriceCache').collect()) {
            await ctx.db.delete(r._id)
          }
        })
      },
    ],
    [
      'settlement off',
      async () => {
        vi.stubEnv('SETTLEMENT_ENABLED', 'false')
      },
    ],
    [
      'grants off',
      async () => {
        vi.stubEnv('PRACTICE_GRANTS_ENABLED', 'false')
      },
    ],
  ])('the offer and the first grant agree: %s', async (_name, change) => {
    const s = await ready()
    await change(s)
    const offered = (await offer(s.t)).mode === 'grant'
    const given = (await first(s.as)).code === 'ALLOWED'
    expect(offered).toBe(given)
  })
})

describe('the switch and the limits come before the network', () => {
  it('grants off: refused, with nothing read, simulated or sent', async () => {
    const { t, as } = await setup({ PRACTICE_GRANTS_ENABLED: 'false' })
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_PAUSED')
    expect(node.ledgerReads).toBe(0)
    expect(node.simulated).toEqual([])
    expect(node.sent).toEqual([])
    expect(await grants(t)).toEqual([])
  })

  it('a refusal by the limits reads nothing from the network', async () => {
    const { as } = await setup()
    await first(as)
    const reads = node.ledgerReads
    const again = await outcome(
      as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(again.code).toBe('PRACTICE_TODAY_USED')
    expect(node.ledgerReads).toBe(reads)
  })
})

describe('a new granted key for the unspent gift', () => {
  it('a key for a new phone records the session that consented, and is refused at the send once it is gone', async () => {
    const s = await setup()
    await first(s.as)
    await withGift(s)
    const ok = await outcome(
      s.as.action(api.practice.grantKey, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(ok.code).toBe('ALLOWED')
    const keyRow = (await grants(s.t)).find((g) => g.kind === 'key')!
    expect(keyRow.sessionId).toBe(s.sessionId)
    const sent = node.sent.length
    afterReserve.run = (ctx) => ctx.db.delete(s.sessionId as never)
    try {
      const gone = await outcome(
        s.as.action(api.practice.grantKey, {
          extractable: false,
          devicePublicKey: 'ce'.repeat(32),
        })
      )
      expect(gone.code).toBe('SIGN_IN_AGAIN')
    } finally {
      afterReserve.run = null
    }
    expect(node.sent.length).toBe(sent)
  })

  it('a caller with no session id: a key for a new phone is SIGN_IN_AGAIN, with nothing sent', async () => {
    const s = await setup()
    await first(s.as)
    await withGift(s)
    const sent = node.sent.length
    const bare = pageOf(s.t, `${s.id}`)
    const key = await outcome(
      bare.action(api.practice.grantKey, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(key.code).toBe('SIGN_IN_AGAIN')
    expect(node.sent.length).toBe(sent)
  })

  it("keys the signed-in reader's own account with the presented device key, moves no money, and answers again with the same grant", async () => {
    const s = await setup()
    await first(s.as)
    await withGift(s)
    const device = 'cd'.repeat(32)
    const g = await outcome(
      s.as.action(api.practice.grantKey, {
        extractable: false,
        devicePublicKey: device,
      })
    )
    expect(g.code).toBe('ALLOWED')
    const call = node.calls.find((c) => c.name === 'grant_gift')!
    const [, reader, amount, key] = call.args.map((a) =>
      scValToNative(a as xdr.ScVal)
    )
    expect(reader).toBe(READER)
    expect(amount).toBe(BigInt(0))
    expect(key[0]).toBe('New')
    expect(Buffer.from(key[1]).toString('hex')).toBe(device)
    expect(key[2]).toBe(1000 + 7 * 17_280)
    const row = (await grants(s.t)).find((r) => r.kind === 'key')!
    expect(row).toMatchObject({ status: 'sent', amount: '0', keyId: 0 })
    // The same device key again: the same grant, nothing new sent.
    const sent = node.sent.length
    const again = await outcome(
      s.as.action(api.practice.grantKey, {
        extractable: false,
        devicePublicKey: device,
      })
    )
    expect(again.code).toBe('ALLOWED')
    expect((again.value as { txHash: string }).txHash).toBe(
      (g.value as { txHash: string }).txHash
    )
    expect(node.sent).toHaveLength(sent)
  })

  it.each([
    ['2', undefined, false],
    ['7', 0, false],
    ['2', 'PRACTICE_NOT_RENEWABLE', true],
    ['7', 0, true],
  ] as const)(
    'with PRACTICE_KEY_DAYS %s, a key that ended three days ago renews only within that many days (%s; renewOnly %s)',
    async (days, replaces, renewOnly) => {
      const s = await setup({ PRACTICE_KEY_DAYS: days })
      expect((await first(s.as)).code).toBe('ALLOWED')
      const chain = readChainEnv()
      const old = Keypair.random()
      const ended = 1000 - 3 * 17_280
      await s.t.run(async (ctx) => {
        const user = (await ctx.db.query('users').first())!
        for (const g of await ctx.db.query('practiceGrants').collect()) {
          await ctx.db.patch(g._id, {
            day: '2000-01-01',
            indexedAt: Date.now(),
            keyId: 0,
            validUntil: ended,
          })
        }
        await ctx.db.insert('chainCursor', {
          network: 'TESTNET',
          chainEpoch: chain.chainEpoch,
          lastLedger: 1000,
          lastLedgerCloseTime: Math.floor(Date.now() / 1000),
          latestLedger: 1000,
          oldestLedger: 1,
          lagLedgers: 0,
          status: 'OK',
          updatedAt: Date.now(),
        } as never)
        const account = await ctx.db.insert('tabAccounts', {
          network: chain.network,
          chainEpoch: chain.chainEpoch,
          userId: user._id,
          readerAddress: READER,
          tabContractId: TAB,
          settledSinceBalance: [],
          confirmedBalance: '50000000',
          gift: '50000000',
          outstanding: '0',
          acceptedToday: '0',
          acceptedDay: '2026-11-27',
          status: 'OPEN',
          pendingKeys: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        await ctx.db.insert('tabSessionKeys', {
          network: chain.network,
          chainEpoch: chain.chainEpoch,
          tabAccountId: account,
          keyId: 0,
          publicKey: Buffer.from(old.rawPublicKey()).toString('hex'),
          validUntilLedger: ended,
          spendLimit: '50000000',
          spentOnChain: '0',
          acceptedTotal: '0',
          revoked: false,
          extractable: false,
          granted: true,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      })
      const device = '9c'.repeat(32)
      const { nonce } = await s.as.mutation(
        api.practiceStore.renewalChallenge,
        {}
      )
      const message = renewalMessage({
        passphrase: chain.passphrase,
        reader: READER,
        replaces: 0,
        newKey: device,
        nonce,
      })
      const signature = Buffer.from(old.sign(Buffer.from(message))).toString(
        'hex'
      )
      const r = await outcome(
        s.as.action(api.practice.grantKey, {
          extractable: false,
          devicePublicKey: device,
          renewal: { replaces: 0, nonce, signature },
          ...(renewOnly ? { renewOnly: true } : {}),
        })
      )
      if (replaces === 'PRACTICE_NOT_RENEWABLE') {
        // Only a renewal: past the bound it is refused, and nothing is sent
        // or recorded, though the passkey session is fresh.
        expect(r.code).toBe('PRACTICE_NOT_RENEWABLE')
        expect((await grants(s.t)).filter((g) => g.kind === 'key')).toEqual([])
        return
      }
      // Past the bound it is a new phone, allowed here by the fresh passkey
      // session; within it, a renewal of key 0.
      expect(r.code).toBe('ALLOWED')
      const row = (await grants(s.t)).find((g) => g.kind === 'key')!
      expect(row.replaces).toBe(replaces)
    }
  )

  it('refuses a stranger and a malformed device key', async () => {
    const { t, as } = await setup()
    expect(
      (
        await outcome(
          t.action(api.practice.grantKey, {
            extractable: false,
            devicePublicKey: 'cd'.repeat(32),
          })
        )
      ).code
    ).toBe('NOT_SIGNED_IN')
    expect(
      (
        await outcome(
          as.action(api.practice.grantKey, {
            extractable: false,
            devicePublicKey: 'zz',
          })
        )
      ).code
    ).toBe('PRACTICE_INVALID')
  })
})

describe('the same device key is replayed only for the same call', () => {
  it("a daily grant with the first grant's device key is refused, not answered with the first grant", async () => {
    const { t, as } = await setup()
    await first(as)
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.patch(g._id, { day: '2000-01-01' })
    })
    const sent = node.sent.length
    const daily = await outcome(
      as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: DEVICE,
      })
    )
    expect(daily.code).toBe('PRACTICE_KEY_USED')
    expect(node.sent).toHaveLength(sent)
    const key = await outcome(
      as.action(api.practice.grantKey, {
        extractable: false,
        devicePublicKey: DEVICE,
      })
    )
    expect(key.code).toBe('PRACTICE_KEY_USED')
  })

  it('the first grant is replayed only for its own key, not for a key a later grant used', async () => {
    const { t, as } = await setup()
    await first(as)
    // A later grant made with another device key.
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.insert('practiceGrants', {
        ...g,
        _id: undefined,
        _creationTime: undefined,
        kind: 'key',
        amount: '0',
        devicePublicKey: 'ef'.repeat(32),
        txHash: 'later',
      } as never)
    })
    const other = await outcome(
      as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: 'ef'.repeat(32),
      })
    )
    expect(other.code).toBe('PRACTICE_ALREADY_STARTED')
  })

  it('a key life above seven days is refused as a setting', async () => {
    const { as } = await setup({ PRACTICE_KEY_DAYS: '8' })
    const g = await first(as)
    expect(g.code).toBe('PRACTICE_CONFIG_INVALID')
    expect(node.sent).toEqual([])
  })
})

describe('a daily grant whose tokens are already there', () => {
  it('sends nothing and counts its cents', async () => {
    const s = await setup()
    await first(s.as)
    // The first grant's event was seen.
    await s.t.run(async (ctx) => {
      for (const g of await ctx.db.query('practiceGrants').collect()) {
        await ctx.db.patch(g._id, { indexedAt: Date.now() })
      }
    })
    const chain = readChainEnv()
    await s.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      const now = Date.now()
      await ctx.db.insert('chainCursor', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        lastLedger: 1000,
        lastLedgerCloseTime: Math.floor(now / 1000),
        latestLedger: 1000,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: now,
      })
      // Plenty of tokens: 1,000 XLM against $10 of cents.
      const acct = await ctx.db.insert('tabAccounts', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        userId: user._id,
        readerAddress: READER,
        tabContractId: TAB,
        settledSinceBalance: [],
        confirmedBalance: '10000000000',
        gift: '10000000000',
        outstanding: '0',
        acceptedToday: '0',
        acceptedDay: '2026-11-27',
        status: 'OPEN',
        pendingKeys: [],
        createdAt: now,
        updatedAt: now,
      })
      await ctx.db.insert('tabSessionKeys', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        tabAccountId: acct,
        keyId: 0,
        publicKey: DEVICE,
        validUntilLedger: 1000 + 7 * 17_280,
        spendLimit: '10000000000',
        spentOnChain: '0',
        acceptedTotal: '0',
        revoked: false,
        extractable: false,
        granted: true,
        createdAt: now,
        updatedAt: now,
      })
      // The next day.
      const grant = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.patch(grant._id, { day: '2000-01-01' })
    })
    const sent = node.sent.length
    const g = await outcome(s.as.action(api.practice.grantDaily, {}))
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ txHash: '', amount: '0', keyId: 0 })
    expect(node.sent).toHaveLength(sent)
    const cents = await s.t.run(async (ctx) =>
      ctx.db.query('practiceCents').first()
    )
    expect(cents?.grantedCents).toBe(1000)
  })
})

describe('the first minute: grantFirst resolves with its cents recorded', () => {
  const cents = (t: T) =>
    t.run(async (ctx) => (await ctx.db.query('practiceCents').first())!)

  it('when it resolves, the cents are recorded; ready says whether the index has the grant', async () => {
    const s = await setup()
    const g = await first(s.as)
    expect(g.code).toBe('ALLOWED')
    expect((await cents(s.t)).grantedCents).toBe(500)
    // No index ran here: the client is told to wait on the session.
    expect((g.value as { ready: boolean }).ready).toBe(false)
  })

  it('ready is true once the index has applied the grant ledger', async () => {
    const s = await setup()
    const chain = readChainEnv()
    await s.t.run(async (ctx) => {
      const now = Date.now()
      await ctx.db.insert('chainCursor', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        lastLedger: 1001,
        lastLedgerCloseTime: Math.floor(now / 1000),
        latestLedger: 1001,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: now,
      })
    })
    const g = await first(s.as)
    expect(g.value).toMatchObject({ ready: true })
  })

  it('finished late by the reconciler: the sheet is told to wait, never refused, and then gets the grant with its cents', async () => {
    const s = await setup()
    node.send = 'throws'
    const pending = await first(s.as)
    expect(pending.code).toBe('PRACTICE_PENDING')
    // Counted against no cents until confirmed: the figure reads $0.
    expect((await cents(s.t)).grantedCents).toBe(0)
    // Asking again while it is pending: wait, not a refusal.
    expect((await first(s.as)).code).toBe('PRACTICE_PENDING')
    const [row] = await grants(s.t)
    await s.t.run(async (ctx) =>
      ctx.db.patch(row!._id, { updatedAt: Date.now() - 200_000 })
    )
    node.get = 'success'
    await s.t.action(internal.practice.reconcile, {})
    expect((await cents(s.t)).grantedCents).toBe(500)
    const again = await first(s.as)
    expect(again.code).toBe('ALLOWED')
    expect(again.value).toMatchObject({ txHash: row!.txHash, keyId: 0 })
    // Counted once.
    expect((await cents(s.t)).grantedCents).toBe(500)
  })
})

describe("the first tip's prepare, run by grantFirst once its grant is sent and indexed", () => {
  const TIP = {
    requestId: 'first-tip-req-1',
    amountCents: 100,
    highlight: null,
  }
  const indexed = (t: T) =>
    t.run(async (ctx) => {
      const chain = readChainEnv()
      const now = Date.now()
      await ctx.db.insert('chainCursor', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        lastLedger: 1001,
        lastLedgerCloseTime: Math.floor(now / 1000),
        latestLedger: 1001,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: now,
      })
    })
  const article = (t: T) =>
    t.run(async (ctx) => {
      const authorId = await ctx.db.insert('users', {
        username: 'writer',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never)
      return ctx.db.insert('articles', {
        slug: 'words',
        title: 'Words',
        content: { type: 'doc', content: [] },
        published: true,
        authorId,
        authorUsername: 'writer',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never)
    })
  const ask = async (s: Awaited<ReturnType<typeof setup>>, tip?: object) =>
    outcome(
      s.as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: DEVICE,
        ...(tip ? { tip: tip as never } : {}),
      })
    )
  beforeEach(() => {
    firstPrepare.calls = []
    firstPrepare.answer = null
    firstPrepare.refusal = { code: 'TAB_PRICE_UNAVAILABLE' }
  })

  it('a ready grant with the tip: prepared once, after the grant is sent, with the granted key and the fields as sent', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    const made = { prepareId: 'p1', keyId: 0, seq: 1 }
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true, keyId: 0, prepared: made })
    expect(firstPrepare.calls).toHaveLength(1)
    const [call] = firstPrepare.calls
    expect(call!.args).toEqual({
      ...TIP,
      articleId,
      userId: s.id,
      keyId: 0,
    })
    // Nothing for the tip before the grant was sent.
    expect(call!.grants).toMatchObject([{ status: 'sent' }])
  })

  it('a grant the index has not applied: no prepare, and the page prepares as before', async () => {
    const s = await setup()
    firstPrepare.answer = { prepareId: 'p1', keyId: 0 }
    const g = await ask(s, { ...TIP, articleId: await article(s.t) })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: false })
    expect(g.value).not.toHaveProperty('prepared')
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('a refused prepare leaves the grant as it was, with no prepare', async () => {
    const s = await setup()
    await indexed(s.t)
    firstPrepare.answer = 'refuse'
    const g = await ask(s, { ...TIP, articleId: await article(s.t) })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true, keyId: 0 })
    expect(g.value).not.toHaveProperty('prepared')
    expect(firstPrepare.calls).toHaveLength(1)
    // The real prepare, refused for this world (no tab rows): the same.
    firstPrepare.answer = null
    const again = await ask(s, { ...TIP, articleId: await article(s.t) })
    expect(again.code).toBe('ALLOWED')
    expect(again.value).not.toHaveProperty('prepared')
    expect(await s.t.run((ctx) => ctx.db.query('tips').collect())).toHaveLength(
      0
    )
  })

  const PRESS = {
    pressId: '0b9e4a52-7c1d-4f3a-9b8e-2d6c5f7a1e03',
    firstPressId: '7f3c2a10-5b6d-4e8f-a1b2-c3d4e5f60718',
    seenRevision: null,
  }

  it('a page that names its press hears why, with the number the next prepare needs', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    firstPrepare.answer = 'refuse'
    const told = async (tip: object) => {
      const { code, value } = await ask(s, { ...TIP, articleId, ...tip })
      expect(code).toBe('ALLOWED')
      expect(value).toMatchObject({ ready: true, keyId: 0 })
      expect(value).not.toHaveProperty('prepared')
      return (value as GrantResult).tipRefused
    }
    const refusal = { code: 'TAB_OLD_ID', tipRevision: 'k3v9q0c7x2m8b1zt:0' }
    firstPrepare.refusal = refusal
    expect(await told(PRESS)).toEqual(refusal)
    expect(firstPrepare.calls.at(-1)!.args).toMatchObject(PRESS)
    // A page of an earlier release prepares again by itself, as before.
    expect(await told({})).toBeUndefined()
    firstPrepare.refusal = { code: 'TAB_CLOSING' }
    expect(await told(PRESS)).toEqual({ code: 'TAB_CLOSING' })
    // No code is no answer about the tip.
    firstPrepare.refusal = null
    expect(await told(PRESS)).toBeUndefined()
  })

  it('a tip that was accepted already is answered as that, and not as prepared', async () => {
    const s = await setup()
    await indexed(s.t)
    const accepted = {
      accepted: true,
      requestId: TIP.requestId,
      revision: null,
    }
    firstPrepare.answer = accepted
    const g = await ask(s, { ...TIP, articleId: await article(s.t), ...PRESS })
    expect(g.value).toMatchObject({ ready: true, keyId: 0, accepted })
    expect(g.value).not.toHaveProperty('prepared')
    expect(g.value).not.toHaveProperty('tipRefused')
  })

  it.each([
    ['an article id of no article', { articleId: 'not-an-article' }],
    ['an amount that is not a number', { amountCents: '100' }],
    ['a field the tip does not have', { extra: 1 }],
    ['a press that is no text', { ...PRESS, firstPressId: 1 }],
    ['a malformed passage', { highlight: { text: 'x' } }],
  ] as const)(
    'a tip with %s: the gift is given as without one, and nothing is prepared',
    async (_name, bad) => {
      const s = await setup()
      await indexed(s.t)
      const articleId = await article(s.t)
      firstPrepare.answer = null
      const g = await ask(s, { ...TIP, articleId, ...bad })
      expect(g.code).toBe('ALLOWED')
      expect(g.value).toMatchObject({ ready: true, keyId: 0 })
      expect(g.value).not.toHaveProperty('prepared')
      expect(node.sent).toHaveLength(1)
      expect(
        await s.t.run((ctx) => ctx.db.query('tips').collect())
      ).toHaveLength(0)
    }
  )

  it.each([
    ['a string', 'tip'],
    ['an array', [TIP]],
  ])(
    'a tip that is %s: the gift is given, and nothing is prepared',
    async (_n, bad) => {
      const s = await setup()
      await indexed(s.t)
      const g = await ask(s, bad as never)
      expect(g.code).toBe('ALLOWED')
      expect(g.value).not.toHaveProperty('prepared')
      expect(firstPrepare.calls).toHaveLength(0)
    }
  )

  it('an ask with no tip prepares nothing', async () => {
    const s = await setup()
    await indexed(s.t)
    const g = await ask(s)
    expect(g.code).toBe('ALLOWED')
    expect(g.value).not.toHaveProperty('prepared')
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('a refused grant prepares nothing', async () => {
    const s = await setup()
    await indexed(s.t)
    alertAtSend.on = true
    try {
      const g = await ask(s, { ...TIP, articleId: await article(s.t) })
      expect(g.code).not.toBe('ALLOWED')
    } finally {
      alertAtSend.on = false
    }
    expect(firstPrepare.calls).toHaveLength(0)
  })
})

describe("the balance session's practice fields", () => {
  const yesterday = () =>
    new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
  type Row = {
    kind: 'session' | 'gift' | 'key'
    status: 'pending' | 'sent' | 'failed'
    amount?: string
    indexed?: boolean
    acknowledged?: boolean
    /** How long ago it was last updated; recent unless set. */
    ageMs?: number
  }
  async function row(
    t: T,
    userId: Awaited<ReturnType<typeof setup>>['id'],
    r: Row
  ) {
    // Yesterday's grant, last updated a minute ago unless set: inside the
    // index wait, so no never-indexed alert stops every grant.
    const at = Date.now() - (r.ageMs ?? 60_000)
    await t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId,
        reader: READER,
        kind: r.kind,
        amount: r.amount ?? (r.kind === 'key' ? '0' : '471327572'),
        ...(r.kind !== 'key' ? { cents: 500 } : {}),
        day: yesterday(),
        status: r.status,
        ...(r.status === 'sent' ? { txHash: `h-${Math.random()}` } : {}),
        ...(r.indexed ? { indexedAt: at } : {}),
        ...(r.acknowledged ? { alertAcknowledgedAt: at } : {}),
        createdAt: at,
        updatedAt: at,
      })
    )
  }
  const practiceOf = (as: ReturnType<T['withIdentity']>) =>
    as.query(api.balance.session, {}).then((v) => v?.practice ?? null)

  it("is only the signed-in reader's own: another reader's grants never show, and signed out there is none", async () => {
    const { t, as } = await setup()
    const other = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'reader2',
        email: 'reader2@example.test',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    )
    await row(t, other, { kind: 'session', status: 'sent' })
    expect(await practiceOf(as)).toMatchObject({
      started: false,
      grantWaiting: false,
    })
    expect(await practiceOf(await signedInFixture(t, other))).toMatchObject({
      started: true,
      grantWaiting: true,
    })
    expect(await t.query(api.balance.session, {})).toBeNull()
  })

  it.each([
    ['everything on', {}],
    ['grants off', { PRACTICE_GRANTS_ENABLED: 'false' }],
    ['grants unset', { PRACTICE_GRANTS_ENABLED: undefined }],
    ['settings that cannot hold', { PRACTICE_GIFT_CENTS: '5e2' }],
    ['a margin out of range', { PRACTICE_PRICE_MARGIN_PCT: '101' }],
  ])(
    "grantsOn says only what the reader's own grant answers: %s",
    async (_name, over) => {
      const { as } = await setup(over)
      const { grantsOn } = (await practiceOf(as))!
      const code = (await first(as)).code
      const refusedForSettings =
        code === 'PRACTICE_PAUSED' || code === 'PRACTICE_CONFIG_INVALID'
      expect(grantsOn).toBe(!refusedForSettings)
    }
  )

  // The same predicate decides both: with no refusal checked before it,
  // grantWaiting is true exactly when a daily grant answers
  // PRACTICE_INDEX_WAITING.
  it.each<[string, Row[]]>([
    ['nothing waiting', []],
    ['a gift still pending', [{ kind: 'gift', status: 'pending' }]],
    ['a gift sent and not seen', [{ kind: 'gift', status: 'sent' }]],
    ['a gift sent and seen', [{ kind: 'gift', status: 'sent', indexed: true }]],
    [
      'a gift sent, never seen, acknowledged',
      [{ kind: 'gift', status: 'sent', acknowledged: true }],
    ],
    ['a gift that failed', [{ kind: 'gift', status: 'failed' }]],
    ['a key grant sent and not seen', [{ kind: 'key', status: 'sent' }]],
  ])('grantWaiting and the refusal agree: %s', async (_name, extra) => {
    const { t, as, id } = await setup()
    // The first grant, yesterday, seen.
    await row(t, id, { kind: 'session', status: 'sent', indexed: true })
    for (const r of extra) await row(t, id, r)
    const { grantWaiting } = (await practiceOf(as))!
    const g = await outcome(
      as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(grantWaiting).toBe(g.code === 'PRACTICE_INDEX_WAITING')
  })

  it('a refusal checked before the wait answers first: a grant past the index wait opens an alert, and grantWaiting still says it is not seen', async () => {
    const { t, as, id } = await setup()
    await row(t, id, { kind: 'session', status: 'sent', indexed: true })
    await row(t, id, { kind: 'gift', status: 'sent', ageMs: 31 * 60_000 })
    expect((await practiceOf(as))!.grantWaiting).toBe(true)
    const g = await outcome(
      as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(g.code).toBe('PRACTICE_NOT_READY')
  })

  it('a money grant seen by the index and still pending: its cents are not recorded yet, so grantWaiting stays true until it is sent', async () => {
    const { t, as, id } = await setup()
    await row(t, id, { kind: 'session', status: 'pending', indexed: true })
    expect((await practiceOf(as))!.grantWaiting).toBe(true)
    await t.run(async (ctx) => {
      const g = (await ctx.db.query('practiceGrants').first())!
      await ctx.db.patch(g._id, { status: 'sent' })
    })
    expect((await practiceOf(as))!.grantWaiting).toBe(false)
    // A new key moves no money: never waited for.
    await row(t, id, { kind: 'key', status: 'pending', indexed: true })
    expect((await practiceOf(as))!.grantWaiting).toBe(false)
  })

  it('grantWaiting and the refusal agree for a first grant sent and not seen', async () => {
    const { t, as, id } = await setup()
    await row(t, id, { kind: 'session', status: 'sent' })
    const { grantWaiting } = (await practiceOf(as))!
    const g = await outcome(
      as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: 'cd'.repeat(32),
      })
    )
    expect(grantWaiting).toBe(true)
    expect(g.code).toBe('PRACTICE_INDEX_WAITING')
  })
})

describe('a first grant closed as unknown: the reader tries again, and the Tab decides', () => {
  /** The reader's first grant, yesterday, closed by an operator as unknown. */
  async function closedFirst(s: Awaited<ReturnType<typeof setup>>) {
    const at = Date.now() - 86_400_000
    return s.t.run((ctx) =>
      ctx.db.insert('practiceGrants', {
        userId: s.id,
        reader: READER,
        kind: 'session',
        amount: '471327572',
        cents: 500,
        devicePublicKey: 'ab'.repeat(32),
        day: new Date(at).toISOString().slice(0, 10),
        status: 'failed',
        error: 'PRACTICE_CLOSED_UNKNOWN',
        txHash: 'c'.repeat(64),
        maxTime: Math.floor(at / 1000),
        closedUnknownAt: at,
        createdAt: at,
        updatedAt: at,
      })
    )
  }
  const started = async (s: Awaited<ReturnType<typeof setup>>) =>
    (await s.as.query(api.balance.session, {}))!.practice.started
  const daily = (s: Awaited<ReturnType<typeof setup>>, device: string) =>
    outcome(
      s.as.action(api.practice.grantDaily, {
        extractable: false,
        devicePublicKey: device,
      })
    )

  it('before a retry: not started, and the daily grant says so', async () => {
    const s = await setup()
    await closedFirst(s)
    expect(await started(s)).toBe(false)
    expect((await daily(s, 'cd'.repeat(32))).code).toBe('PRACTICE_NOT_STARTED')
  })

  it('the Tab refuses the retry with GrantAccountInUse and its key 0 is a granted key: the start is proven, nothing is sent, and the daily grant then goes', async () => {
    const s = await setup()
    const closed = await closedFirst(s)
    node.tabRefuses = { code: 49 }
    node.grantedKeyZero = true
    const g = await first(s.as)
    expect(g.code).toBe('PRACTICE_ALREADY_STARTED')
    // The question asked is key 0, the one a first grant registers.
    expect(node.grantedKeyAsks).toEqual([0])
    expect(node.sent).toEqual([])
    const rows = await grants(s.t)
    expect(rows.find((r) => r._id === closed)!.startProvenAt).toBeDefined()
    // The retry's own reservation closed, its amount given back.
    expect(rows.find((r) => r._id !== closed)).toMatchObject({
      status: 'failed',
    })
    expect(await given(s.t)).toEqual(['0'])
    expect(await started(s)).toBe(true)
    node.tabRefuses = null
    expect((await daily(s, 'ce'.repeat(32))).code).not.toBe(
      'PRACTICE_NOT_STARTED'
    )
    // No first grant again.
    expect(
      (
        await outcome(
          s.as.action(api.practice.grantFirst, {
            extractable: false,
            devicePublicKey: 'cf'.repeat(32),
          })
        )
      ).code
    ).toBe('PRACTICE_ALREADY_STARTED')
  })

  it("GrantAccountInUse but key 0 is not a granted key (the reader's own money or key): not proven, PRACTICE_ACCOUNT_IN_USE, and still not started", async () => {
    const s = await setup()
    const closed = await closedFirst(s)
    node.tabRefuses = { code: 49 }
    node.grantedKeyZero = false
    const g = await first(s.as)
    expect(g).toEqual({
      code: 'PRACTICE_ACCOUNT_IN_USE',
      message: 'Practice money is not available for this account.',
      value: null,
    })
    expect(node.sent).toEqual([])
    expect(node.simulated).toContain('is_granted_key')
    const rows = await grants(s.t)
    expect(rows.find((r) => r._id === closed)!.startProvenAt).toBeUndefined()
    expect(await started(s)).toBe(false)
  })

  it.each([
    ['answers an error', 'error' as const],
    ['cannot be reached', 'throw' as const],
    ['answers something other than a boolean', 'nonbool' as const],
  ])(
    'GrantAccountInUse and the key read %s: nothing is marked, and the answer is to try again later',
    async (_name, how) => {
      const s = await setup()
      const closed = await closedFirst(s)
      node.tabRefuses = { code: 49 }
      node.grantedKeyZero = how
      const g = await first(s.as)
      expect(g.code).toBe('PRACTICE_RETRY_LATER')
      expect(node.sent).toEqual([])
      expect(
        (await grants(s.t)).find((r) => r._id === closed)!.startProvenAt
      ).toBeUndefined()
      expect(await started(s)).toBe(false)
    }
  )

  it('the retry lands: the first grant goes through, and the reader is started', async () => {
    const s = await setup()
    await closedFirst(s)
    expect((await first(s.as)).code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(1)
    expect(await started(s)).toBe(true)
  })

  it('GrantAccountInUse with no closed first grant proves nothing: it is answered as before, nothing is read or marked', async () => {
    const s = await setup()
    node.tabRefuses = { code: 49 }
    node.grantedKeyZero = true
    const g = await first(s.as)
    expect(g.code).not.toBe('PRACTICE_ALREADY_STARTED')
    expect(node.sent).toEqual([])
    expect((await grants(s.t)).some((r) => r.startProvenAt !== undefined)).toBe(
      false
    )
    expect(node.simulated).not.toContain('is_granted_key')
    expect(await started(s)).toBe(false)
  })
})

describe("a first grant's own events, stored as soon as it is confirmed", () => {
  /** The grant's place in its ledger. */
  const ORDER = 3
  /** A token contract, not one of ours: its transfer comes first. */
  const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 7))
  const topicOf = (n: number) => nativeToScVal(`e${n}`, { type: 'symbol' })
  const valueOf = (n: number) => nativeToScVal(n, { type: 'u32' })
  const contractEvent = (contractId: string, n: number) =>
    new xdr.ContractEvent({
      ext: xdr.ExtensionPoint.v0(),
      contractId: new xdr.ContractId(StrKey.decodeContract(contractId)),
      type: xdr.ContractEventType.contract,
      body: xdr.ContractEventBody.v0(
        new xdr.ContractEventV0({ topics: [topicOf(n)], data: valueOf(n) })
      ),
    })
  /** The RPC's id of the grant's event at `index` of its one operation. */
  const idAt = (index: number, order = ORDER) =>
    `${((BigInt(1001) << BigInt(32)) | (BigInt(order) << BigInt(12)))
      .toString()
      .padStart(19, '0')}-${String(index).padStart(10, '0')}`
  /** The RPC's form of the Tab's event at `index`, as the chain has it. */
  const event = (index: number, over: Record<string, unknown> = {}) => ({
    type: 'contract',
    ledger: 1001,
    ledgerClosedAt: new Date().toISOString(),
    contractId: TAB,
    id: idAt(index),
    txHash: node.sent[node.sent.length - 1],
    topic: [topicOf(index).toXdr('base64')],
    value: valueOf(index).toXdr('base64'),
    inSuccessfulContractCall: true,
    ...over,
  })
  /** The Tab's three events of the grant, as an honest node answers them. */
  const honest = () => [event(1), event(2), event(3)]
  const foreign = () => event(1, { txHash: 'ee'.repeat(32), id: idAt(0, 1) })

  beforeEach(() => {
    ownIngest.calls = []
    ownIngest.answer = 'done'
  })
  /** `setup`, with the grant's confirmed answer carrying its events. */
  async function world(over: Record<string, string | undefined> = {}) {
    const s = await setup(over)
    node.confirmedEvents = {
      order: ORDER,
      ops: [
        [
          contractEvent(TOKEN, 0),
          contractEvent(TAB, 1),
          contractEvent(TAB, 2),
          contractEvent(TAB, 3),
        ],
      ],
    }
    return s
  }

  /**
   * The node's `getEvents`: what `events` makes of each ask, after `holdMs`
   * (or never, with null), unless the ask is stopped first; a stopped ask
   * ends `stopMs` after its stop.
   */
  function eventsFrom(
    events: (params: { startLedger: number }) => Record<string, unknown>[],
    holdMs = 0 as number | null,
    stopMs = 0
  ) {
    const asked: Record<string, unknown>[] = []
    const stopped: boolean[] = []
    /** When each stopped ask ended. */
    const stoppedAt: number[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_url: string, init: { body: string; signal?: AbortSignal }) => {
          const body = JSON.parse(init.body)
          if (body.method !== 'getEvents')
            throw new Error('no network in tests')
          asked.push(body.params)
          if (holdMs !== 0) {
            await new Promise<void>((resolve, reject) => {
              const stop = () =>
                nodeSetTimeout(() => {
                  stopped.push(true)
                  stoppedAt.push(Date.now())
                  reject(new Error('aborted'))
                }, stopMs)
              if (init.signal?.aborted) return stop()
              init.signal?.addEventListener('abort', stop)
              if (holdMs !== null) nodeSetTimeout(resolve, holdMs)
            })
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({
              jsonrpc: '2.0',
              id: body.id,
              result: {
                events: events(body.params),
                cursor: '',
                latestLedger: 1001,
                oldestLedger: 1,
              },
            }),
          }
        }
      )
    )
    return { asked, stopped, stoppedAt }
  }
  /** The index has applied the grant's ledger. */
  const indexed = (t: T) =>
    t.run(async (ctx) => {
      const chain = readChainEnv()
      const now = Date.now()
      await ctx.db.insert('chainCursor', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        lastLedger: 1001,
        lastLedgerCloseTime: Math.floor(now / 1000),
        latestLedger: 1001,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: now,
      })
    })

  it("reads the grant's ledger once, stores the events its own result has, and answers ready with no wait for the indexer", async () => {
    const { t, as } = await world()
    const { asked } = eventsFrom(() => [foreign(), ...honest()])
    const g = await first(as)
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true, ledger: 1001 })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      startLedger: 1001,
      filters: [{ type: 'contract' }],
    })
    expect(
      (asked[0]!.filters as { contractIds: string[] }[])[0]!.contractIds
    ).toContain(TAB)
    expect(ownIngest.calls).toHaveLength(1)
    expect(ownIngest.calls[0]!.txHash).toBe(node.sent[0])
    expect(ownIngest.calls[0]!.events.map((e) => e.id)).toEqual([
      idAt(1),
      idAt(2),
      idAt(3),
    ])
    expect((await grants(t))[0]!.indexedAt).toBeTypeOf('number')
  })

  it.each([
    ['none of its events in the answer', () => [foreign()]],
    [
      'a full page that ends inside its ledger',
      () => [
        ...honest(),
        ...Array.from({ length: 197 }, (_, n) =>
          event(1, { txHash: 'ee'.repeat(32), id: idAt(n, 4) })
        ),
      ],
    ],
    ['an answer without one of its events', () => [event(1), event(3)]],
    [
      'its events at ids of another place',
      () => honest().map((e, i) => ({ ...e, id: idAt(i, 7) })),
    ],
    [
      'an event whose value differs from its result',
      () => [
        event(1),
        event(2, { value: valueOf(9).toXdr('base64') }),
        event(3),
      ],
    ],
    [
      'an extra event with its hash',
      () => [...honest(), event(4, { id: idAt(4) })],
    ],
    [
      'an event of a failed call',
      () => [event(1), event(2, { inSuccessfulContractCall: false }), event(3)],
    ],
  ])(
    '%s: stores nothing, and the grant waits for the index as before',
    async (_name, events) => {
      const { t, as } = await world()
      eventsFrom(events)
      const g = await first(as)
      expect(g.code).toBe('ALLOWED')
      expect(g.value).toMatchObject({ ready: false })
      expect(ownIngest.calls).toEqual([])
      expect((await grants(t))[0]!.indexedAt).toBeUndefined()
    }
  )

  it('a confirmed answer without the events: no read at all, as before', async () => {
    const { t, as } = await world()
    node.confirmedEvents = null
    const { asked } = eventsFrom(honest)
    const g = await first(as)
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: false })
    expect(asked).toEqual([])
    expect((await grants(t))[0]!.indexedAt).toBeUndefined()
  })

  it.each(['orphan', 'stopped'] as const)(
    'an event the index could not apply (%s): not ready, as before',
    async (answer) => {
      const { t, as } = await world()
      ownIngest.answer = answer
      eventsFrom(honest)
      const g = await first(as)
      expect(g.code).toBe('ALLOWED')
      expect(g.value).toMatchObject({ ready: false })
      expect(ownIngest.calls).toHaveLength(1)
      expect((await grants(t))[0]!.indexedAt).toBeUndefined()
    }
  )

  it('a read that fails: not ready, as before, and the grant is still given', async () => {
    const { t, as } = await world()
    const g = await first(as)
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: false })
    expect(ownIngest.calls).toEqual([])
    expect((await grants(t))[0]).toMatchObject({ status: 'sent' })
  })

  it('a read that never answers does not hold the answer: the index says indexed first, and the read is stopped', async () => {
    const { t, as } = await world()
    await indexed(t)
    const { asked, stopped } = eventsFrom(honest, null, 200)
    const started = Date.now()
    const g = await first(as)
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true })
    // Well inside the read's own bound (1.5 s).
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(asked).toHaveLength(1)
    // Ended before the action returned: no call of it is left running.
    expect(stopped).toEqual([true])
    expect(ownIngest.calls).toEqual([])
  })

  it("a stopped read that ends late: the first tip's prepare does not wait for it, the action's answer does", async () => {
    const { t, as } = await world()
    await indexed(t)
    const { stopped, stoppedAt } = eventsFrom(honest, null, 400)
    const articleId = await t.run(async (ctx) => {
      const authorId = await ctx.db.insert('users', {
        username: 'writer',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never)
      return ctx.db.insert('articles', {
        slug: 'words',
        title: 'Words',
        content: { type: 'doc', content: [] },
        published: true,
        authorId,
        authorUsername: 'writer',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never)
    })
    firstPrepare.calls = []
    firstPrepare.answer = { prepareId: 'prepared-1' }
    try {
      const g = await outcome(
        as.action(api.practice.grantFirst, {
          extractable: false,
          devicePublicKey: DEVICE,
          tip: {
            requestId: 'first-tip-req-1',
            articleId,
            amountCents: 100,
            highlight: null,
          } as never,
        })
      )
      expect(g.value).toMatchObject({
        ready: true,
        prepared: { prepareId: 'prepared-1' },
      })
      // Prepared while the stopped read was still ending; answered after.
      expect(stopped).toEqual([true])
      expect(firstPrepare.calls).toHaveLength(1)
      expect(firstPrepare.calls[0]!.at).toBeLessThan(stoppedAt[0]!)
    } finally {
      firstPrepare.answer = null
      firstPrepare.calls = []
    }
  })

  it('the read answers first: the index wait is stopped, and asks the node nothing more', async () => {
    const { t, as } = await world({ PRACTICE_INDEX_WAIT_MS: '5000' })
    eventsFrom(honest, 300)
    indexAsks.length = 0
    const started = Date.now()
    const g = await first(as)
    const answeredAt = Date.now()
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true })
    expect(answeredAt - started).toBeLessThan(2_000)
    expect((await grants(t))[0]!.indexedAt).toBeTypeOf('number')
    // The index wait had been asking meanwhile, every 250 ms.
    expect(indexAsks.filter((at) => at < answeredAt).length).toBeGreaterThan(1)
    await new Promise((r) => nodeSetTimeout(r, 800))
    expect(indexAsks.filter((at) => at > answeredAt + 50)).toEqual([])
  })
})

describe('a held first tip, from the gift’s own path', () => {
  const TIP = {
    requestId: 'held-press-1',
    amountCents: 100,
    highlight: null,
  }
  const WRITER_G = Keypair.random().publicKey()
  const indexed = (t: T) =>
    t.run(async (ctx) => {
      const chain = readChainEnv()
      const now = Date.now()
      await ctx.db.insert('chainCursor', {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        lastLedger: 1001,
        lastLedgerCloseTime: Math.floor(now / 1000),
        latestLedger: 1001,
        oldestLedger: 1,
        lagLedgers: 0,
        status: 'OK',
        updatedAt: now,
      })
    })
  const article = (t: T) =>
    t.run(async (ctx) => {
      const authorId = await ctx.db.insert('users', {
        username: 'writer',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never)
      return ctx.db.insert('articles', {
        slug: 'words',
        title: 'Words',
        content: { type: 'doc', content: [] },
        published: true,
        authorId,
        authorUsername: 'writer',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      } as never)
    })
  /** A hold as `firstTips.hold` and `sign` leave it. */
  const holdFor = (
    s: Awaited<ReturnType<typeof setup>>,
    articleId: Id<'articles'>,
    o: {
      requestId?: string
      status?: 'unsigned' | 'held' | 'accepted' | 'failed'
      device?: string
    } = {}
  ) =>
    s.t.run(async (ctx) => {
      const now = Date.now()
      const chain = readChainEnv()
      const status = o.status ?? 'held'
      return ctx.db.insert('firstTipHolds', {
        userId: s.id,
        requestId: o.requestId ?? TIP.requestId,
        status,
        devicePublicKey: o.device ?? DEVICE,
        reader: READER,
        network: 'TESTNET',
        chainEpoch: chain.chainEpoch,
        tabContractId: TAB,
        articleId,
        writerAddress: WRITER_G,
        amountCents: 100,
        amount: '78554595',
        priceUsd: 0.1273,
        priceSource: 'test',
        priceFetchedAt: now,
        clientRef: '01'.repeat(32),
        contentHash: '02'.repeat(32),
        articleKey: '03'.repeat(32),
        highlightId: null,
        sessionId: s.sessionId,
        ...(status !== 'unsigned' ? { signature: '04'.repeat(64) } : {}),
        ...(status === 'failed' ? { failure: 'HOLD_EXPIRED' } : {}),
        day: new Date(now).toISOString().slice(0, 10),
        expiresAt: now + 600_000,
        createdAt: now,
        updatedAt: now,
      })
    })
  const holdOf = (t: T, holdId: Id<'firstTipHolds'>) =>
    t.run(async (ctx) => (await ctx.db.get(holdId))!)
  const ask = async (s: Awaited<ReturnType<typeof setup>>, tip?: object) =>
    outcome(
      s.as.action(api.practice.grantFirst, {
        extractable: false,
        devicePublicKey: DEVICE,
        ...(tip ? { tip: tip as never } : {}),
      })
    )
  const made = { prepareId: 'p-held', keyId: 0, seq: 1 }
  beforeEach(() => {
    heldAccept.calls = []
    heldAccept.answer = null
    firstPrepare.calls = []
    firstPrepare.answer = null
  })

  it('grantFirst: the press’s hold is accepted once the grant is sent and indexed, without another prepare', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    const holdId = await holdFor(s, articleId)
    heldAccept.answer = { status: 'accepted', accepted: {} }
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({
      ready: true,
      keyId: 0,
      hold: 'accepted',
    })
    expect(heldAccept.calls).toEqual([{ holdId, sent: 1, prepares: 0 }])
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('grantFirst: a signed hold still waiting is said so, and nothing is prepared for the press', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId, { status: 'held' })
    heldAccept.answer = { status: 'waiting', why: 'gift' }
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true, hold: 'waiting' })
    expect(g.value).not.toHaveProperty('prepared')
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('grantFirst: an unsigned hold cannot race an ordinary prepare', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId, { status: 'unsigned' })
    heldAccept.answer = { status: 'waiting', why: 'unsigned' }
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true })
    expect(g.value).not.toHaveProperty('hold')
    expect(heldAccept.calls).toEqual([])
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('grantFirst: a closed receipt goes to the original hold without another prepare', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId)
    heldAccept.answer = { status: 'failed', failure: 'TAB_NOT_ACCEPTED' }
    const g = await ask(s, { ...TIP, articleId })
    expect(g.value).toMatchObject({ hold: 'waiting' })
    expect(firstPrepare.calls).toHaveLength(0)
    expect(heldAccept.calls).toHaveLength(1)
  })

  it('grantFirst: a failed acceptance does not issue another prepare', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId)
    heldAccept.answer = { status: 'failed', failure: 'TAB_SELF_TIP' }
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(g.value).toMatchObject({ hold: 'failed' })
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('grantFirst: a hold failed before is not asked again, and is said failed', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId, { status: 'failed' })
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(heldAccept.calls).toEqual([])
    expect(g.value).toMatchObject({ hold: 'failed' })
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it.each(['failed before', 'failed by this acceptance'] as const)(
    'grantFirst: in a copy that was put back, a hold that seems %s is followed, not said failed',
    async (when) => {
      const s = await setup()
      await indexed(s.t)
      const articleId = await article(s.t)
      const before = when === 'failed before'
      await holdFor(s, articleId, { status: before ? 'failed' : 'held' })
      if (!before)
        heldAccept.answer = { status: 'failed', failure: 'TAB_SELF_TIP' }
      firstPrepare.answer = made
      await s.t.run(({ db }) =>
        db.insert('tipRenewals', {
          ...{ text: 'a'.repeat(16), texts: ['a'.repeat(16)] },
          ...{ renewedAt: Date.now() + 1, restoredAt: Date.now() + 1 },
        })
      )
      const g = await ask(s, { ...TIP, articleId })
      expect(g.code).toBe('ALLOWED')
      expect(g.value).toMatchObject({ hold: 'waiting' })
      expect(g.value).not.toHaveProperty('prepared')
      expect(firstPrepare.calls).toHaveLength(0)
      // Where the page asks next.
      expect(
        await s.as.query(api.firstTips.state, { requestId: TIP.requestId })
      ).toEqual({ status: 'not-here' })
    }
  )

  it('grantFirst: an acceptance that throws is waiting, never the grant’s refusal', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId)
    heldAccept.answer = 'throw'
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('ALLOWED')
    expect(g.value).toMatchObject({ ready: true, hold: 'waiting' })
    expect(g.value).not.toHaveProperty('prepared')
    expect(firstPrepare.calls).toHaveLength(0)
  })

  it('grantFirst: no hold for this press (another press’s, or none): the answer is as before', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    await holdFor(s, articleId, { requestId: 'another-press' })
    firstPrepare.answer = made
    const g = await ask(s, { ...TIP, articleId })
    expect(heldAccept.calls).toEqual([])
    expect(g.value).toMatchObject({ prepared: made })
    expect(g.value).not.toHaveProperty('hold')
    const none = await ask(s)
    expect(none.value).not.toHaveProperty('hold')
    expect(heldAccept.calls).toEqual([])
  })

  it('grantFirst refused for good: the press’s hold fails with that code, and nothing is accepted', async () => {
    const s = await setup()
    await indexed(s.t)
    const articleId = await article(s.t)
    const holdId = await holdFor(s, articleId)
    // Another press with another device key: not this gift's.
    const other = await holdFor(s, articleId, {
      requestId: 'another-press',
      device: 'cd'.repeat(32),
    })
    alertAtSend.on = true
    let g: Awaited<ReturnType<typeof ask>>
    try {
      g = await ask(s, { ...TIP, articleId })
    } finally {
      alertAtSend.on = false
    }
    expect(g.code).not.toBe('ALLOWED')
    expect(g.code).not.toBe('PRACTICE_PENDING')
    expect(await holdOf(s.t, holdId)).toMatchObject({
      status: 'failed',
      failure: g.code,
    })
    expect((await holdOf(s.t, other)).status).toBe('held')
    expect(heldAccept.calls).toEqual([])
  })

  it('grantFirst refused before any gift is made: the press’s hold fails with that code', async () => {
    const s = await setup({ SETTLEMENT_ENABLED: 'false' })
    const articleId = await article(s.t)
    const holdId = await holdFor(s, articleId)
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('PRACTICE_PAUSED')
    expect(await grants(s.t)).toEqual([])
    expect(await holdOf(s.t, holdId)).toMatchObject({
      status: 'failed',
      failure: 'PRACTICE_PAUSED',
    })
    expect(heldAccept.calls).toEqual([])
  })

  it('grantFirst answered "wait" (the send had no answer): the hold stays held', async () => {
    const s = await setup()
    const articleId = await article(s.t)
    const holdId = await holdFor(s, articleId)
    node.send = 'throws'
    const g = await ask(s, { ...TIP, articleId })
    expect(g.code).toBe('PRACTICE_PENDING')
    expect((await holdOf(s.t, holdId)).status).toBe('held')
    expect(heldAccept.calls).toEqual([])
  })

  type ReaderSetup = Awaited<ReturnType<typeof setup>>
  async function waitingForAccount(s: ReaderSetup) {
    vi.stubEnv('PRACTICE_DEPLOY_SEND_WAIT_MS', '0')
    await s.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      await ctx.db.patch(user._id, {
        stellarAddress: null,
        stellarAddressVerifiedAt: undefined,
        stellarAddressVerifiedNetwork: undefined,
      })
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'pending', updatedAt: Date.now() },
      })
    })
  }
  async function accountDeployed(s: ReaderSetup) {
    await s.t.run(async (ctx) => {
      const user = (await ctx.db.query('users').first())!
      const row = (await ctx.db.query('passkeyCredentials').first())!
      await ctx.db.patch(row._id, {
        account: { ...row.account!, stage: 'deployed' },
      })
      await ctx.db.patch(user._id, {
        stellarAddress: READER,
        stellarAddressVerifiedAt: Date.now(),
        stellarAddressVerifiedNetwork: PASSPHRASE,
      })
    })
  }

  it('the scheduled send accepts the hold waiting on its device’s gift, once sent; another device’s is not asked', async () => {
    const s = await setup()
    await waitingForAccount(s)
    expect((await first(s.as)).code).toBe('PRACTICE_PENDING')
    const articleId = await article(s.t)
    const holdId = await holdFor(s, articleId)
    await holdFor(s, articleId, {
      requestId: 'other-device',
      device: 'cd'.repeat(32),
    })
    await accountDeployed(s)
    heldAccept.answer = { status: 'accepted', accepted: {} }
    const grantId = (await grants(s.t))[0]!._id
    expect(heldAccept.calls).toEqual([])
    await s.t.action(internal.practice.sendWhenDeployed, {
      grantId,
      attempt: 2,
    })
    expect((await grants(s.t))[0]!.status).toBe('sent')
    expect(heldAccept.calls).toEqual([{ holdId, sent: 1, prepares: 0 }])
  })

  async function unqueuedHeldGift(late?: 'same' | 'other') {
    const secret = 'first gift held fixture'
    const s = await setup({
      FIRST_TIP_HOLD_ENABLED: 'true',
      PASSKEY_GATE_SECRET: secret,
      CONVEX_CLOUD_URL: 'https://example.convex.cloud',
      PRACTICE_DAILY_BUDGET_STROOPS: '2000000000',
    })
    await indexed(s.t)
    await waitingForAccount(s)
    const articleId = await article(s.t)
    const early = late ? null : await holdFor(s, articleId)
    const gate = (await gateFor(
      new Request('https://example.test/api/practice/first', {
        headers: { 'x-vercel-forwarded-for': '192.0.2.1' },
      }),
      'practice-first',
      { VERCEL: '1', PASSKEY_GATE_SECRET: secret }
    ))!
    // The page closes with the first gift still waiting on deployment.
    // The scheduled send is refused before the node queues it.
    const result = await outcome(
      s.as.action(api.practice.grantFirst, {
        devicePublicKey: DEVICE,
        extractable: false,
        gate,
        tip: { ...TIP, articleId },
      })
    )
    expect(result.code).toBe('PRACTICE_PENDING')
    expect(node.sent).toHaveLength(0)
    await accountDeployed(s)
    node.send = 'try_again'
    await s.t.action(internal.practice.sendWhenDeployed, {
      grantId: (await grants(s.t))[0]!._id,
      attempt: 2,
    })
    expect(await given(s.t)).toEqual(['0'])
    const holdId =
      early ??
      (await holdFor(s, articleId, {
        requestId: late === 'other' ? 'different-press' : TIP.requestId,
      }))
    expect((await holdOf(s.t, holdId)).status).toBe('held')
    expect(node.sent).toHaveLength(1)
    node.send = 'pending'
    heldAccept.answer = { status: 'accepted', accepted: {} }
    return { ...s, holdId, gate, articleId }
  }

  it.each(['same', 'other'] as const)(
    'a not-queued gift before the hold arrives can only be retried by its own press (%s)',
    async (late) => {
      const s = await unqueuedHeldGift(late)
      await s.t.action(internal.practice.askGiftAgain, { holdId: s.holdId })
      expect(node.sent).toHaveLength(late === 'same' ? 2 : 1)
      expect(heldAccept.calls).toHaveLength(late === 'same' ? 1 : 0)
      const rows = await grants(s.t)
      expect(rows.map((g) => g.status)).toEqual(
        late === 'same' ? ['failed', 'sent'] : ['failed']
      )
      expect(await given(s.t)).toEqual([rows[1]?.amount ?? '0'])
    }
  )

  async function pageRetry(s: Awaited<ReturnType<typeof unqueuedHeldGift>>) {
    const gate = (await gateFor(
      new Request('https://example.test/api/practice/first', {
        headers: { 'x-vercel-forwarded-for': '192.0.2.77' },
      }),
      'practice-first',
      { VERCEL: '1', PASSKEY_GATE_SECRET: 'first gift held fixture' }
    ))!
    expect(gate.caller).not.toEqual(s.gate.caller)
    return {
      gate,
      devicePublicKey: DEVICE,
      extractable: false,
      tip: { ...TIP, articleId: s.articleId },
    }
  }

  it.each(['failed', 'other press'] as const)(
    'a returning page uses its current proof without a matching live hold (%s)',
    async (reason) => {
      const s = await unqueuedHeldGift(
        reason === 'failed' ? undefined : 'other'
      )
      if (reason === 'failed') {
        await s.t.mutation(internal.firstTips.failHold, {
          holdId: s.holdId,
          failure: 'PRACTICE_BUSY',
        })
      }
      const args = await pageRetry(s)
      const result = await outcome(s.as.action(api.practice.grantFirst, args))
      expect(result.code).toBe('ALLOWED')
      if (reason === 'failed') {
        expect(result.value).toMatchObject({ hold: 'failed' })
        expect(firstPrepare.calls).toHaveLength(0)
      }
      expect(heldAccept.calls).toEqual([])
      const rows = await grants(s.t)
      expect(rows.map((g) => g.status)).toEqual(['failed', 'sent'])
      expect(node.sent).toHaveLength(2)
      expect(await given(s.t)).toEqual([rows[1]!.amount])
      const counters = await s.t.run((ctx) =>
        ctx.db.query('practiceFirstConnections').collect()
      )
      expect(counters).toMatchObject([
        { caller: s.gate.caller, reservedStroops: '0' },
        { caller: args.gate.caller, reservedStroops: rows[1]!.amount },
      ])
      expect(
        await s.t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
      ).toEqual([])
    }
  )

  it.each(['scheduled', 'browser', 'browser at the limit'] as const)(
    'a retry after midnight checks the original day and connection (%s)',
    async (source) => {
      const midnight = Date.UTC(2026, 11, 22)
      const realNow = Date.now
      let delta = midnight - 10_000 - realNow()
      const clock = vi
        .spyOn(Date, 'now')
        .mockImplementation(() => realNow() + delta)
      try {
        const s = await unqueuedHeldGift()
        delta = midnight + 1_000 - realNow()
        await s.t.mutation(internal.passkeys.pruneLimits, {})
        if (source === 'scheduled') {
          await s.t.action(internal.practice.askGiftAgain, { holdId: s.holdId })
        } else {
          const args = await pageRetry(s)
          if (source === 'browser at the limit') {
            await s.t.run(async (ctx) => {
              const counter = (await ctx.db
                .query('practiceFirstConnections')
                .unique())!
              await ctx.db.patch(counter._id, { reservedStroops: '500000000' })
            })
            const grant = s.as.action(api.practice.grantFirst, args)
            await expect(grant).rejects.toMatchObject({
              data: { code: 'PRACTICE_CONNECTION_LIMIT' },
            })
            await expect(grant).rejects.not.toHaveProperty('data.resetAt')
            expect(node.sent).toHaveLength(1)
            expect(await given(s.t)).toEqual(['0'])
            expect(heldAccept.calls).toEqual([])
            return
          }
          expect(
            (await outcome(s.as.action(api.practice.grantFirst, args))).code
          ).toBe('ALLOWED')
        }
        const rows = await grants(s.t)
        expect(rows.map((g) => [g.status, g.day])).toEqual([
          ['failed', '2026-12-21'],
          ['sent', '2026-12-21'],
        ])
        expect(node.sent).toHaveLength(2)
        expect(heldAccept.calls).toEqual([
          { holdId: s.holdId, sent: 2, prepares: 0 },
        ])
        expect(
          await s.t.run((ctx) =>
            ctx.db.query('practiceFirstConnections').collect()
          )
        ).toMatchObject([
          {
            day: '2026-12-21',
            caller: s.gate.caller,
            reservedStroops: rows[1]!.amount,
          },
        ])
        expect(
          await s.t.run((ctx) => ctx.db.query('practiceDays').collect())
        ).toMatchObject([
          {
            day: '2026-12-21',
            givenStroops: rows[1]!.amount,
            feeStroops: rows[1]!.feeStroops,
          },
        ])
        expect(
          await s.t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
        ).toEqual([])
      } finally {
        clock.mockRestore()
      }
    }
  )

  it('a hosted held retry uses the same connection once after the page closes', async () => {
    const s = await unqueuedHeldGift()
    expect((await first(s.as)).code).toBe('PRACTICE_NOT_READY')
    const holdId = s.holdId
    await s.t.action(internal.practice.askGiftAgain, { holdId })
    expect(heldAccept.calls).toEqual([{ holdId, sent: 2, prepares: 0 }])
    const rows = await grants(s.t)
    expect(rows.map((g) => g.status)).toEqual(['failed', 'sent'])
    expect(await given(s.t)).toEqual([rows[1]!.amount])
    expect(
      await s.t.run((ctx) => ctx.db.query('practiceFirstConnections').collect())
    ).toMatchObject([
      { caller: s.gate.caller, reservedStroops: rows[1]!.amount },
    ])
    expect(
      await s.t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
    ).toEqual([])
    expect((await first(s.as)).code).toBe('ALLOWED')
    expect(node.sent).toHaveLength(2)
  })

  it('a hosted held retry racing a returning page sends one replacement and charges once', async () => {
    const s = await unqueuedHeldGift()
    const [page] = await Promise.all([
      outcome(
        s.as.action(api.practice.grantFirst, {
          devicePublicKey: DEVICE,
          extractable: false,
          gate: s.gate,
          tip: { ...TIP, articleId: (await holdOf(s.t, s.holdId)).articleId },
        })
      ),
      s.t.action(internal.practice.askGiftAgain, { holdId: s.holdId }),
    ])
    expect(['ALLOWED', 'PRACTICE_PENDING']).toContain(page.code)
    const rows = await grants(s.t)
    expect(rows.map((g) => g.status)).toEqual(['failed', 'sent'])
    expect(node.sent).toHaveLength(2)
    expect(await given(s.t)).toEqual([rows[1]!.amount])
    expect(
      (
        await s.t.run((ctx) =>
          ctx.db.query('practiceFirstConnections').unique()
        )
      )?.reservedStroops
    ).toBe(rows[1]!.amount)
    expect(
      await s.t.run((ctx) => ctx.db.query('practiceFirstCharges').collect())
    ).toEqual([])
    expect(firstPrepare.calls).toEqual([])
    expect(heldAccept.calls).toContainEqual({
      holdId: s.holdId,
      sent: 2,
      prepares: 0,
    })
  })

  it.each([
    'another hold',
    'missing signature',
    'hold outside the grant window',
    'full connection',
    'different day',
    'different epoch',
  ] as const)('a hosted held retry cannot spend on a %s', async (reason) => {
    const s = await unqueuedHeldGift()
    let holdId = s.holdId
    if (reason === 'another hold') {
      await s.t.run((ctx) => ctx.db.patch(holdId, { status: 'failed' }))
      holdId = await holdFor(s, await article(s.t), { requestId: 'new-press' })
    } else if (reason === 'missing signature') {
      await s.t.run((ctx) => ctx.db.patch(holdId, { signature: undefined }))
    } else if (reason === 'hold outside the grant window') {
      const grant = (await grants(s.t))[0]!
      await s.t.run((ctx) =>
        ctx.db.patch(grant._id, { createdAt: Date.now() - 2 * HOLD_LIFE_MS })
      )
    } else if (reason === 'different epoch') {
      await s.t.run((ctx) => ctx.db.patch(holdId, { chainEpoch: 'old-epoch' }))
    } else {
      await s.t.run(async (ctx) => {
        const counter = (await ctx.db
          .query('practiceFirstConnections')
          .unique())!
        await ctx.db.patch(
          counter._id,
          reason === 'different day'
            ? { day: '2000-01-01' }
            : { reservedStroops: '500000000' }
        )
      })
    }
    await s.t.action(internal.practice.askGiftAgain, { holdId })
    expect(heldAccept.calls).toEqual([])
    expect(node.sent).toHaveLength(1)
    expect(await given(s.t)).toEqual(['0'])
    expect(await grants(s.t)).toHaveLength(1)
    expect(await holdOf(s.t, holdId)).toMatchObject({
      status: 'failed',
      failure:
        reason === 'full connection'
          ? 'PRACTICE_CONNECTION_LIMIT'
          : 'PRACTICE_NOT_READY',
    })
  })

  it('askGiftAgain: under the hold’s session and key, the gift is asked again and the hold accepted once it is sent', async () => {
    const s = await setup({ FIRST_TIP_HOLD_ENABLED: 'true' })
    await indexed(s.t)
    const holdId = await holdFor(s, await article(s.t))
    heldAccept.answer = { status: 'accepted', accepted: {} }
    await s.t.action(internal.practice.askGiftAgain, { holdId })
    expect(node.sent).toHaveLength(1)
    expect(await grants(s.t)).toMatchObject([
      { kind: 'session', status: 'sent', devicePublicKey: DEVICE },
    ])
    expect(heldAccept.calls).toEqual([{ holdId, sent: 1, prepares: 0 }])
  })

  it('askGiftAgain: refused for good fails the hold; no answer leaves it held; off, unsigned or ended asks nothing', async () => {
    const s = await setup({ FIRST_TIP_HOLD_ENABLED: 'true' })
    await indexed(s.t)
    const articleId = await article(s.t)
    const refused = await holdFor(s, articleId)
    alertAtSend.on = true
    try {
      await s.t.action(internal.practice.askGiftAgain, { holdId: refused })
    } finally {
      alertAtSend.on = false
    }
    expect((await holdOf(s.t, refused)).status).toBe('failed')
    expect(heldAccept.calls).toEqual([])

    // Refused before any gift is made: failed with that code too.
    const s1 = await setup({
      FIRST_TIP_HOLD_ENABLED: 'true',
      SETTLEMENT_ENABLED: 'false',
    })
    const paused = await holdFor(s1, await article(s1.t))
    await s1.t.action(internal.practice.askGiftAgain, { holdId: paused })
    expect(await grants(s1.t)).toEqual([])
    expect(await holdOf(s1.t, paused)).toMatchObject({
      status: 'failed',
      failure: 'PRACTICE_PAUSED',
    })

    const s2 = await setup({ FIRST_TIP_HOLD_ENABLED: 'true' })
    const waiting = await holdFor(s2, await article(s2.t))
    node.send = 'throws'
    await s2.t.action(internal.practice.askGiftAgain, { holdId: waiting })
    expect((await holdOf(s2.t, waiting)).status).toBe('held')
    expect(heldAccept.calls).toEqual([])

    for (const [over, status, expiresAt] of [
      [{ FIRST_TIP_HOLD_ENABLED: '' }, 'held', 600_000],
      [{ FIRST_TIP_HOLD_ENABLED: 'true' }, 'unsigned', 600_000],
      [{ FIRST_TIP_HOLD_ENABLED: 'true' }, 'held', -1],
    ] as const) {
      const s3 = await setup(over)
      const holdId = await holdFor(s3, await article(s3.t), { status })
      await s3.t.run((ctx) =>
        ctx.db.patch(holdId, { expiresAt: Date.now() + expiresAt })
      )
      await s3.t.action(internal.practice.askGiftAgain, { holdId })
      expect(node.sent).toEqual([])
      expect(await grants(s3.t)).toEqual([])
    }
  })
})
