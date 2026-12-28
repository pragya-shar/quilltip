/// <reference types="vite/client" />
/**
 * End-to-end verification of the sponsor sending line for backup passkey
 * additions, recovery removals/expiries, and 90-day rent payments against the
 * real Convex store, real `sendTurns` table, and real backup actions.
 *
 * Covers every duty of the sponsor-line integration:
 * 1. `claimBackupRemovalSubmit` and `claimBackupAddSubmit` queue cleanly when
 *    another send holds the sponsor line (`RANK_RECOVERY` preempts waiting
 *    first tips; `backup_add` waits in order; unsent queued stray op can be
 *    superseded by a lost take-over).
 * 2. `followUpBackupOp` sends both queued removals and queued adds when their
 *    turn arrives, and settles expired queued adds with zero fee.
 * 3. Every non-send exit of `followUpBackupOp` (`noop`, `incomplete`,
 *    `queued_waiting`, `waiting_rule_expiry`, `waiting_prior_op`, thrown
 *    error) returns its `turn` immediately via `sendTurns.leave`.
 * 4. Scheduled follow-ups without a turn ask before sending and stay `queued`
 *    when the line is busy.
 * 5. `replaceBackupOpTxHash` changes nothing (`txHash` and `sendCount`
 *    untouched) when no turn is available, and the line's follow-up resends
 *    once the turn arrives.
 * 6. The sponsor sequence number for the final envelope is read strictly after
 *    the claim takes the turn.
 * 7. Rent uses `takeFreeTurn` / `leaveTurn`, polls up to one minute before
 *    returning "later" without a claim or failure, and uses separate free
 *    turns for multi-transaction restore + extend payments.
 * 8. Concurrency proofs:
 *    - Line run + scheduled run arriving simultaneously never send twice
 *      (both queued first-send and submitted same-hash resend).
 *    - A turn expiring while a send is on its way (before or after
 *      `markQueuedBackupRemovalSubmitted`) never sends twice and never lets a
 *      stale run end the active run's turn.
 */
import { Buffer } from 'buffer'
import { convexTest } from 'convex-test'
import {
  Account,
  Keypair,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import type { MutationCtx } from '../../convex/_generated/server'
import schema from '../../convex/schema'
import {
  BACKUP_RENT_TURN_POLL_MS,
  BACKUP_RENT_TURN_WAIT_MS,
  claimBackupRentWhenLineFree,
  runDailyBackupRentRenewal,
  sendInBackupSponsorLine,
  submitSignedBackupCall,
  type BackupActionServer,
} from '../../convex/lib/passkey/backupActions'
import {
  BACKUP_RENT_EXTEND_TO_LEDGERS,
  BACKUP_RENT_MAX_FEE_STROOPS,
  payBackupRent,
  type BackupRentServer,
} from '../../convex/lib/passkey/backupRent'
import {
  buildPreparedBackupEntry,
  buildSignedAuthEntryForTest,
  type BackupInvocationSpec,
} from '../../convex/lib/passkey/backupSponsor'
import {
  instanceKey,
  ruleKey,
  signerKey,
  signerKeyHexFor,
  type ResolvedRule,
  type RulesReading,
} from '../../convex/lib/passkey/rules'
import {
  TURN_MS,
  askTurn,
  backupAsk,
  leaveTurn,
  rentAsk,
} from '../../convex/lib/sponsor/turns'

const modules = import.meta.glob('../../convex/**/*.*s')

const PASSPHRASE = 'Test SDF Network ; September 2015'
const WASM_HASH = 'c514d35e'.padEnd(64, 'a')
const ACCOUNT = StrKey.encodeContract(Buffer.alloc(32, 1))
const VERIFIER = StrKey.encodeContract(Buffer.alloc(32, 2))
const POLICY = StrKey.encodeContract(Buffer.alloc(32, 3))
const SPONSOR = Keypair.random()

const CRED_1 = 'Y3JlZC0xLWxpbmUtMTIzNDU2Nzg5MA'
const CRED_2 = 'Y3JlZC0yLWxpbmUtMTIzNDU2Nzg5MA'
const CRED_STRAY = 'Y3JlZC1zdHJheS0xMjM0NTY3ODkw'
const PUB_1 =
  '046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c2964fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'
const PUB_2 =
  '047cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc4766997807775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1'
const PUB_STRAY =
  '045ecbe4d1a6330a44c8f7ef951d4bf165e6c6b721efada985fb41661bc6e7fd6c8734640c4998ff7e374b06ce1a64a2ecd82ab036384fb83d9a79b127a27d5032'
const KEY_1 = signerKeyHexFor(PUB_1, CRED_1)!
const KEY_2 = signerKeyHexFor(PUB_2, CRED_2)!
const KEY_STRAY = signerKeyHexFor(PUB_STRAY, CRED_STRAY)!

const NOW = Date.UTC(2026, 11, 28, 12, 0, 0)
const BASE_LEDGER = 1_010

const net = vi.hoisted(() => ({
  reading: null as RulesReading | null,
  readError: null as Error | null,
  ledgerError: null as Error | null,
  postSendReading: null as RulesReading | null,
  sendCalls: 0,
  sendStatus: 'PENDING' as 'PENDING' | 'TRY_AGAIN_LATER',
  sentHashes: [] as string[],
  sentEnvelopes: new Map<string, string>(),
  txStatus: 'SUCCESS' as 'SUCCESS' | 'NOT_FOUND' | 'FAILED',
  txFeeCharged: '14355',
  sponsorSeq: 100,
  incrementSeqOnSend: true,
  onSendTransaction: null as (() => Promise<void>) | null,
  onGetTransaction: null as (() => Promise<void>) | null,
  onBeforeGetAccount: null as (() => Promise<void>) | null,
  onAfterSimulate: null as (() => Promise<void>) | null,
  onReadRules: null as (() => Promise<void>) | null,
  rpcEvents: [] as string[],
  survivorUsable: true,
}))

vi.mock('../../convex/lib/passkey/rules', async (original) => ({
  ...(await original<typeof import('../../convex/lib/passkey/rules')>()),
  readRules: async () => {
    if (net.onReadRules) await net.onReadRules()
    if (net.readError) throw net.readError
    return net.reading!
  },
}))

vi.mock('../../convex/lib/passkey/backupActions', async (original) => {
  const mod =
    await original<typeof import('../../convex/lib/passkey/backupActions')>()
  return {
    ...mod,
    isSurvivorUsableForLedger: async () =>
      net.survivorUsable
        ? { usable: true, minLiveUntilLedger: BASE_LEDGER + 500_000 }
        : { usable: false, reason: 'survivor_entry_archived' },
  }
})

function healthyRule(
  id: number,
  keyHex: string,
  name: string,
  validUntil: number | null = null
): ResolvedRule {
  return {
    id,
    type: 'Default',
    of: [],
    name,
    validUntil,
    signerIds: [id + 1],
    policyIds: [],
    signers: [{ kind: 'External', verifier: VERIFIER, keyHex }],
    policies: [],
  }
}

function completeReading(
  ledger: number,
  next: number,
  rules: ResolvedRule[]
): RulesReading {
  return {
    state: 'complete',
    ledger,
    next,
    count: rules.length,
    wasm: WASM_HASH,
    rules,
  }
}

function buildSignedAuthEntry(input: {
  preparedEntryB64: string
  ruleId: number
  signerKeyHex: string
}): string {
  return buildSignedAuthEntryForTest({
    preparedEntryB64: input.preparedEntryB64,
    ruleId: input.ruleId,
    verifierContractId: VERIFIER,
    signerKeyHex: input.signerKeyHex,
  })
}

function makeTxResultXdr(feeCharged: string, ok: boolean): string {
  const res = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(feeCharged),
    result: ok
      ? xdr.TransactionResultResult.txSuccess([])
      : xdr.TransactionResultResult.txFailed([]),
    ext: xdr.TransactionResultExt.v0(),
  })
  return res.toXDR('base64')
}

function makeTxMetaXdr(): string {
  return xdr.TransactionMeta.v3(
    new xdr.TransactionMetaV3({
      ext: xdr.ExtensionPoint.v0(),
      txChangesBefore: [],
      operations: [],
      txChangesAfter: [],
      sorobanMeta: null,
    })
  ).toXDR('base64')
}

function makeAccountEntryXdr(seq: number, balance = '900000000'): string {
  const entry = xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: SPONSOR.xdrPublicKey(),
      balance: xdr.Int64.fromString(balance),
      seqNum: xdr.Int64.fromString(String(seq)),
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: Buffer.from([1, 0, 0, 0]),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    })
  )
  return entry.toXDR('base64')
}

function makeLatestLedgerResult(sequence: number) {
  const z32 = Buffer.alloc(32)
  const header = new xdr.LedgerHeader({
    ledgerVersion: 22,
    previousLedgerHash: z32,
    scpValue: new xdr.StellarValue({
      txSetHash: z32,
      closeTime: xdr.Uint64.fromString('0'),
      upgrades: [],
      ext: xdr.StellarValueExt.stellarValueBasic(),
    }),
    txSetResultHash: z32,
    bucketListHash: z32,
    ledgerSeq: sequence,
    totalCoins: xdr.Int64.fromString('0'),
    feePool: xdr.Int64.fromString('0'),
    inflationSeq: 0,
    idPool: xdr.Uint64.fromString('0'),
    baseFee: 100,
    baseReserve: 5_000_000,
    maxTxSetSize: 100,
    skipList: [z32, z32, z32, z32],
    ext: xdr.LedgerHeaderExt.v0(),
  })
  const meta = xdr.LedgerCloseMeta.v0(
    new xdr.LedgerCloseMetaV0({
      ledgerHeader: new xdr.LedgerHeaderHistoryEntry({
        hash: z32,
        header,
        ext: xdr.LedgerHeaderHistoryEntryExt.v0(),
      }),
      txSet: new xdr.TransactionSet({ previousLedgerHash: z32, txs: [] }),
      txProcessing: [],
      upgradesProcessing: [],
      scpInfo: [],
    })
  )
  return {
    id: z32.toString('hex'),
    protocolVersion: 22,
    sequence,
    closeTime: '0',
    headerXdr: header.toXDR('base64'),
    metadataXdr: meta.toXDR('base64'),
  }
}

function installRpcFetchStub() {
  vi.stubGlobal(
    'fetch',
    async (input: Request | string, init?: RequestInit) => {
      const raw =
        input instanceof Request ? await input.text() : String(init?.body ?? '')
      const body = JSON.parse(raw) as {
        id: number
        method: string
        params?: Record<string, unknown>
      }
      net.rpcEvents.push(body.method)
      if (body.method === 'getLatestLedger') {
        if (net.ledgerError) throw net.ledgerError
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: makeLatestLedgerResult(BASE_LEDGER),
        })
      }
      if (body.method === 'getLedgerEntries') {
        if (net.onBeforeGetAccount) await net.onBeforeGetAccount()
        const keys = (body.params?.keys as string[]) ?? []
        const entries = keys.map((key) => ({
          key,
          xdr: makeAccountEntryXdr(net.sponsorSeq),
          lastModifiedLedgerSeq: BASE_LEDGER,
          liveUntilLedgerSeq: BASE_LEDGER + 500_000,
        }))
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: { latestLedger: BASE_LEDGER, entries },
        })
      }
      if (body.method === 'simulateTransaction') {
        const simData = new SorobanDataBuilder()
          .setResourceFee(25_000)
          .build()
          .toXDR('base64')
        if (net.onAfterSimulate) await net.onAfterSimulate()
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            latestLedger: BASE_LEDGER,
            minResourceFee: '25000',
            transactionData: simData,
            results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR('base64') }],
          },
        })
      }
      if (body.method === 'sendTransaction') {
        net.sendCalls += 1
        const txB64 = String(body.params?.transaction ?? '')
        const parsed = TransactionBuilder.fromXDR(txB64, PASSPHRASE)
        const txHash = Buffer.from(parsed.hash()).toString('hex')
        const status = net.sendStatus
        if (status === 'PENDING') {
          net.sentHashes.push(txHash)
          net.sentEnvelopes.set(txHash, txB64)
          if (net.incrementSeqOnSend) net.sponsorSeq += 1
        }
        if (net.onSendTransaction) await net.onSendTransaction()
        if (status === 'PENDING' && net.postSendReading) {
          net.reading = net.postSendReading
        }
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            status,
            hash: txHash,
            latestLedger: BASE_LEDGER,
            latestLedgerCloseTime: '0',
          },
        })
      }
      if (body.method === 'getTransaction') {
        if (net.onGetTransaction) await net.onGetTransaction()
        const hash = String(body.params?.hash ?? '')
        const wasSent = net.sentHashes.includes(hash)
        if (!wasSent || net.txStatus === 'NOT_FOUND') {
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              status: 'NOT_FOUND',
              latestLedger: BASE_LEDGER,
              latestLedgerCloseTime: '0',
              oldestLedger: 1,
              oldestLedgerCloseTime: '0',
            },
          })
        }
        return Response.json({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            status: net.txStatus,
            ledger: BASE_LEDGER + 1,
            latestLedger: BASE_LEDGER + 1,
            latestLedgerCloseTime: '0',
            oldestLedger: 1,
            oldestLedgerCloseTime: '0',
            envelopeXdr: net.sentEnvelopes.get(hash) ?? '',
            resultXdr: makeTxResultXdr(
              net.txFeeCharged,
              net.txStatus === 'SUCCESS'
            ),
            resultMetaXdr: makeTxMetaXdr(),
          },
        })
      }
      throw new Error(`Unexpected RPC method: ${body.method}`)
    }
  )
}

async function seedTwoKeyAccount() {
  const t = convexTest(schema, modules)
  const seeded = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'reader',
      name: 'Reader',
      stellarAddress: ACCOUNT,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CRED_1,
      publicKey: 'cose-1',
      publicKeyRaw: PUB_1,
      userHandle: 'handle-1',
      rpId: 'localhost',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      convertedGeneration: 1,
      account: {
        contractId: ACCOUNT,
        salt: '11'.repeat(32),
        deployer: SPONSOR.publicKey(),
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        birthWasmHash: WASM_HASH,
        updatedAt: NOW,
      },
      createdAt: NOW,
      lastUsedAt: NOW,
    })
    await ctx.db.insert('passkeySigners', {
      parentId,
      credentialId: CRED_1,
      publicKey: 'cose-1',
      publicKeyRaw: PUB_1,
      userHandle: 'handle-1',
      rpId: 'localhost',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      state: 'active',
      createdAt: NOW,
      lastUsedAt: NOW,
    })
    await ctx.db.insert('passkeySigners', {
      parentId,
      credentialId: CRED_2,
      publicKey: 'cose-2',
      publicKeyRaw: PUB_2,
      userHandle: 'handle-2',
      rpId: 'localhost',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      state: 'active',
      createdAt: NOW,
      lastUsedAt: NOW,
    })
    await ctx.db.insert('passkeySignerRules', {
      parentId,
      credentialId: CRED_1,
      publicKeyRaw: PUB_1,
      ruleId: 0,
      lifecycle: 'proven_usable',
      label: 'Phone',
      provenAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    await ctx.db.insert('passkeySignerRules', {
      parentId,
      credentialId: CRED_2,
      publicKeyRaw: PUB_2,
      ruleId: 1,
      lifecycle: 'proven_usable',
      label: 'Laptop',
      provenAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const k1Session = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: NOW + 3_600_000,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId: k1Session,
      userId,
      parentId,
      credentialId: CRED_1,
      generation: 1,
      verifiedAt: NOW,
      expiresAt: NOW + 3_600_000,
    })
    const k2Session = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: NOW + 3_600_000,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId: k2Session,
      userId,
      parentId,
      credentialId: CRED_2,
      generation: 1,
      verifiedAt: NOW,
      expiresAt: NOW + 3_600_000,
    })
    return { userId, parentId, k1Session, k2Session }
  })
  return { t, ...seeded }
}

async function seedSingleKeyAccount() {
  const t = convexTest(schema, modules)
  const seeded = await t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: 'single',
      name: 'Single',
      stellarAddress: ACCOUNT,
      createdAt: NOW,
      updatedAt: NOW,
    })
    const parentId = await ctx.db.insert('passkeyCredentials', {
      userId,
      credentialId: CRED_1,
      publicKey: 'cose-1',
      publicKeyRaw: PUB_1,
      userHandle: 'handle-1',
      rpId: 'localhost',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
      account: {
        contractId: ACCOUNT,
        salt: '11'.repeat(32),
        deployer: SPONSOR.publicKey(),
        network: PASSPHRASE,
        stage: 'deployed',
        attempts: 1,
        birthWasmHash: WASM_HASH,
        updatedAt: NOW,
      },
      createdAt: NOW,
      lastUsedAt: NOW,
    })
    const k1Session = await ctx.db.insert('authSessions', {
      userId,
      expirationTime: NOW + 3_600_000,
    })
    await ctx.db.insert('passkeySessionBindings', {
      sessionId: k1Session,
      userId,
      parentId,
      credentialId: CRED_1,
      generation: 0,
      verifiedAt: NOW,
      expiresAt: NOW + 3_600_000,
    })
    return { userId, parentId, k1Session }
  })
  return { t, ...seeded }
}

/** Inserts a sponsor-line occupant (e.g. a first tip or deploy). */
async function occupySponsorLine(
  t: ReturnType<typeof convexTest>,
  ref: string
): Promise<Id<'practiceGrants'>> {
  return t.run(async (ctx) => {
    const userId = await ctx.db.insert('users', {
      username: ref,
      createdAt: NOW,
      updatedAt: NOW,
    } as never)
    const grantId = await ctx.db.insert('practiceGrants', {
      userId,
      reader: ref,
      kind: 'session',
      amount: '1',
      day: '2026-12-28',
      status: 'pending',
      createdAt: NOW,
      updatedAt: NOW,
    })
    await askTurn(ctx as unknown as MutationCtx, {
      account: 'sponsor',
      ref,
      run: { kind: 'gift', grantId },
    })
    return grantId
  })
}

async function prepareRemovalOp(
  t: ReturnType<typeof convexTest>,
  input: {
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
    recoveryId: string
    kind: 'backup_remove' | 'backup_expire'
    targetRuleId: number
    reason:
      | { kind: 'lost'; lostCredentialId: string }
      | { kind: 'stray' }
      | { kind: 'replace'; replaceCredentialId: string }
    reading: RulesReading
    approverRuleId: number
    approverKeyHex: string
    nonce?: string
  }
) {
  const prep = await t.mutation(
    internal.passkeyBackupStore.prepareBackupRemoval,
    {
      userId: input.userId,
      sessionId: input.sessionId,
      recoveryId: input.recoveryId,
      kind: input.kind,
      targetRuleId: input.targetRuleId,
      reason: input.reason,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      nonce: input.nonce ?? '77',
      reading: input.reading,
      estimatedFeeStroops: '30000',
      sponsorBalanceStroops: '900000000',
      now: NOW,
    }
  )
  const signedEntryB64 = buildSignedAuthEntry({
    preparedEntryB64: prep.preparedEntryB64,
    ruleId: input.approverRuleId,
    signerKeyHex: input.approverKeyHex,
  })
  return { prep, signedEntryB64 }
}

async function prepareAddOp(
  t: ReturnType<typeof convexTest>,
  input: {
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
    reading: RulesReading
    candidateCredId?: string
    candidatePub?: string
  }
) {
  const credId = input.candidateCredId ?? CRED_2
  const pub = input.candidatePub ?? PUB_2
  const began = await t.mutation(internal.passkeyBackupStore.beginEnrollment, {
    userId: input.userId,
    sessionId: input.sessionId,
    challenge: 'ch-add',
    origin: 'http://localhost:3000',
    rpId: 'localhost',
    estimatedAddFeeStroops: '40000',
    estimatedRentFeeStroops: '500000',
    estimatedRemovalFeeStroops: '40000',
    sponsorBalanceStroops: '900000000',
    now: NOW,
    allowClosedSwitch: true,
  })
  await t.mutation(internal.passkeyBackupStore.submitCandidateAndIssueProof, {
    enrollmentId: began.enrollmentId,
    candidate: {
      credentialId: credId,
      publicKey: 'cose-2',
      publicKeyRaw: pub,
      userHandle: 'handle-2',
      label: 'Laptop',
      counter: 1,
      backupEligible: true,
      backedUp: true,
      aaguid: '00000000-0000-0000-0000-000000000000',
    },
    proofChallenge: 'proof-2',
    now: NOW + 100,
  })
  await t.mutation(internal.passkeyBackupStore.completeCandidateProof, {
    enrollmentId: began.enrollmentId,
    proofChallenge: 'proof-2',
    credentialId: credId,
    now: NOW + 200,
  })
  const prep = await t.mutation(internal.passkeyBackupStore.prepareBackupAdd, {
    userId: input.userId,
    sessionId: input.sessionId,
    enrollmentId: began.enrollmentId,
    verifierContractId: VERIFIER,
    expectedWasmHash: WASM_HASH,
    nonce: '55',
    reading: input.reading,
    estimatedFeeStroops: '40000',
    estimatedRentFeeStroops: '500000',
    estimatedRemovalFeeStroops: '40000',
    sponsorBalanceStroops: '900000000',
    now: NOW + 300,
    allowClosedSwitch: true,
  })
  const signedEntryB64 = buildSignedAuthEntry({
    preparedEntryB64: prep.preparedEntryB64,
    ruleId: 0,
    signerKeyHex: KEY_1,
  })
  return { prep, signedEntryB64, enrollmentId: began.enrollmentId }
}

beforeEach(() => {
  net.reading = null
  net.readError = null
  net.ledgerError = null
  net.postSendReading = null
  net.sendCalls = 0
  net.sendStatus = 'PENDING'
  net.sentHashes = []
  net.sentEnvelopes.clear()
  net.txStatus = 'SUCCESS'
  net.txFeeCharged = '14355'
  net.sponsorSeq = 100
  net.incrementSeqOnSend = true
  net.onSendTransaction = null
  net.onGetTransaction = null
  net.onBeforeGetAccount = null
  net.onAfterSimulate = null
  net.onReadRules = null
  net.rpcEvents = []
  net.survivorUsable = true

  vi.useFakeTimers({
    now: NOW,
    toFake: ['Date', 'setTimeout', 'clearTimeout'],
  })
  vi.stubEnv('STELLAR_NETWORK', 'TESTNET')
  vi.stubEnv('NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('STELLAR_RPC_URL', 'http://127.0.0.1:9/')
  vi.stubEnv('SPONSOR_ACCOUNT_VERIFIER', VERIFIER)
  vi.stubEnv('SPONSOR_ACCOUNT_WASM_HASH', WASM_HASH)
  vi.stubEnv('PASSKEY_BACKUP', 'true')
  vi.stubEnv('SPONSOR_ENABLED', 'true')
  vi.stubEnv('SPONSOR_SEND_STOP', '')
  vi.stubEnv('SPONSOR_SECRET', SPONSOR.secret())
  installRpcFetchStub()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('backup passkeys and rent in the sponsor sending line', () => {
  it('queues removals behind a busy line with recovery priority ahead of waiting tips, and supersedes an unsent queued stray op on lost take-over', async () => {
    const { t, userId, k1Session, k2Session } = await seedTwoKeyAccount()
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])

    // Sponsor line is held by a first deploy, with two tips waiting behind it.
    await occupySponsorLine(t, 'holder-deploy')
    await occupySponsorLine(t, 'tip-1')
    await occupySponsorLine(t, 'tip-2')

    const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
      userId,
      sessionId: k1Session,
      recoveryId: 'rec-stray',
      kind: 'backup_remove',
      targetRuleId: 2,
      reason: { kind: 'stray' },
      reading: read,
      approverRuleId: 0,
      approverKeyHex: KEY_1,
    })
    const claimed = await t.mutation(
      internal.passkeyBackupStore.claimBackupRemovalSubmit,
      {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: read,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 500,
      }
    )
    expect(claimed.queued).toBe(true)
    expect(claimed.txHash).toBe('')

    const queuedOp = await t.run((ctx) => ctx.db.get(prep.opId))
    expect(queuedOp?.status).toBe('queued')
    expect(queuedOp?.txHash).toBeUndefined()
    expect(queuedOp?.sendCount).toBe(0)
    const guard = await t.run((ctx) =>
      ctx.db.query('passkeyAccountGuards').first()
    )
    expect(guard?.intakeState).toBe('closed_recovery')

    // A lost take-over can supersede an unsent queued stray op immediately,
    // cancelling the old op with 0 spend and freeing its place in the line.
    const { prep: lostPrep, signedEntryB64: lostSigned } =
      await prepareRemovalOp(t, {
        userId,
        sessionId: k2Session,
        recoveryId: 'rec-lost',
        kind: 'backup_remove',
        targetRuleId: 0,
        reason: { kind: 'lost', lostCredentialId: CRED_1 },
        reading: read,
        approverRuleId: 1,
        approverKeyHex: KEY_2,
        nonce: '78',
      })
    const lostClaimed = await t.mutation(
      internal.passkeyBackupStore.claimBackupRemovalSubmit,
      {
        opId: lostPrep.opId,
        userId,
        sessionId: k2Session,
        signedEntryB64: lostSigned,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: read,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 1_000,
      }
    )
    expect(lostClaimed.queued).toBe(true)
    expect(lostClaimed.waitingForOpId).toBeUndefined()

    const oldStray = await t.run((ctx) => ctx.db.get(prep.opId))
    expect(oldStray?.status).toBe('not_landed')
    expect(oldStray?.feeState).toBe('absent')

    // Releasing holder-deploy starts the lost recovery BEFORE tip-1 and tip-2.
    await t.run((ctx) =>
      leaveTurn(ctx as unknown as MutationCtx, 'holder-deploy')
    )
    const scheduled = await t.run((ctx) =>
      ctx.db.system.query('_scheduled_functions').collect()
    )
    const lineStart = scheduled.find(
      (j) =>
        j.name.includes('followUpBackupOp') &&
        (j.args[0] as { opId?: string; turn?: number })?.opId ===
          lostPrep.opId &&
        typeof (j.args[0] as { turn?: number })?.turn === 'number'
    )
    expect(lineStart).toBeDefined()
    const tipStarts = scheduled.filter((j) =>
      j.name.includes('sendWhenDeployed')
    )
    expect(tipStarts).toEqual([])
  })

  it('queues backup_add in order, counts it toward the two-passkey cap, sends via followUpBackupOp on its turn, and settles expired queued adds with zero fee', async () => {
    const { t, userId, k1Session } = await seedSingleKeyAccount()
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const beforeRead = completeReading(BASE_LEDGER, 1, [r0])
    const afterRead = completeReading(BASE_LEDGER + 1, 2, [r0, r1])

    await occupySponsorLine(t, 'holder-deploy')
    await occupySponsorLine(t, 'tip-before')

    const { prep, signedEntryB64 } = await prepareAddOp(t, {
      userId,
      sessionId: k1Session,
      reading: beforeRead,
    })

    // Action claims without txHash -> queued in line, 0 sends.
    net.reading = beforeRead
    const actionRes = await t.action(
      internal.passkeyBackup.submitSignedBackupAdd,
      {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        account: ACCOUNT,
        name: 'Laptop',
        signerKeyHex: KEY_2,
        signedEntryB64,
        maxTime: prep.maxTime,
        now: NOW + 500,
      }
    )
    expect(actionRes).toMatchObject({
      ok: false,
      stage: 'pending',
      queued: true,
      code: 'BACKUP_WAITING_TURN',
    })
    expect(net.sendCalls).toBe(0)

    const queuedAdd = await t.run((ctx) => ctx.db.get(prep.opId))
    expect(queuedAdd?.status).toBe('queued')
    expect(queuedAdd?.txHash).toBeUndefined()

    // Queued add counts toward the two-passkey limit.
    await expect(
      t.mutation(internal.passkeyBackupStore.beginEnrollment, {
        userId,
        sessionId: k1Session,
        challenge: 'ch-third',
        origin: 'http://localhost:3000',
        rpId: 'localhost',
        estimatedAddFeeStroops: '40000',
        estimatedRentFeeStroops: '500000',
        estimatedRemovalFeeStroops: '40000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 600,
        allowClosedSwitch: true,
      })
    ).rejects.toThrow(/BACKUP_MAX_KEYS_REACHED/)

    // Holder leaves -> tip-before goes BEFORE the queued add (RANK_NORMAL).
    await t.run((ctx) =>
      leaveTurn(ctx as unknown as MutationCtx, 'holder-deploy')
    )
    const afterFirstLeave = await t.run((ctx) =>
      ctx.db.query('sendTurns').collect()
    )
    expect(
      afterFirstLeave.find((r) => r.ref === 'tip-before')?.heldAt
    ).toBeDefined()
    expect(
      afterFirstLeave.find((r) => r.ref === backupAsk(queuedAdd!).ref)?.heldAt
    ).toBeUndefined()

    // A scheduled follow-up without a turn while tip-before holds the line sends nothing.
    const waitingRes = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId: prep.opId,
      now: NOW + 1_000,
    })
    expect(waitingRes).toEqual({ state: 'queued_waiting' })
    expect(net.sendCalls).toBe(0)

    // tip-before leaves -> line grants the turn to our queued add.
    await occupySponsorLine(t, 'tip-after')
    await t.run((ctx) => leaveTurn(ctx as unknown as MutationCtx, 'tip-before'))
    const turnRow = await t.run((ctx) =>
      ctx.db
        .query('sendTurns')
        .withIndex('by_ref', (q) => q.eq('ref', backupAsk(queuedAdd!).ref))
        .unique()
    )
    expect(turnRow?.heldAt).toBeDefined()

    // If SPONSOR_ENABLED turns off while queued, follow-up refuses to send and returns its turn.
    vi.stubEnv('SPONSOR_ENABLED', 'false')
    const offRes = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId: prep.opId,
      turn: turnRow!.askedAt,
      now: NOW + 1_500,
    })
    expect(offRes).toEqual({ state: 'queued_waiting' })
    expect(net.sendCalls).toBe(0)
    const afterOff = await t.run((ctx) => ctx.db.query('sendTurns').collect())
    expect(afterOff.find((r) => r.ref === 'tip-after')?.heldAt).toBeDefined()

    // Re-enable sponsor and free tip-after -> follow-up without a turn claims the free turn and lands K2!
    vi.stubEnv('SPONSOR_ENABLED', 'true')
    await t.run((ctx) => leaveTurn(ctx as unknown as MutationCtx, 'tip-after'))
    net.reading = beforeRead
    net.postSendReading = afterRead
    const landed = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId: prep.opId,
      now: NOW + 2_000,
    })
    expect(landed).toEqual({ state: 'landed' })
    expect(net.sendCalls).toBe(1)
    expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
      []
    )

    // Separate test: a queued add that expires before sending books 0 fee (`absent`).
    const { t: t2, userId: u2, k1Session: s2 } = await seedSingleKeyAccount()
    await occupySponsorLine(t2, 'busy-forever')
    const add2 = await prepareAddOp(t2, {
      userId: u2,
      sessionId: s2,
      reading: beforeRead,
    })
    await t2.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
      opId: add2.prep.opId,
      userId: u2,
      sessionId: s2,
      signedEntryB64: add2.signedEntryB64,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: beforeRead,
      sponsorBalanceStroops: '900000000',
      now: NOW + 500,
    })
    const expiredAdd = await t2.mutation(
      internal.passkeyBackupStore.reconcileBackupAdd,
      {
        opId: add2.prep.opId,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: completeReading(add2.prep.signatureExpirationLedger + 1, 1, [
          r0,
        ]),
        now: NOW + 350_000,
      }
    )
    expect(expiredAdd).toEqual({ state: 'not_landed' })
    const expiredRow = await t2.run((ctx) => ctx.db.get(add2.prep.opId))
    expect(expiredRow?.feeState).toBe('absent')
    expect(expiredRow?.actualFeeStroops).toBeUndefined()
  })

  it.each([
    'noop_missing',
    'incomplete',
    'queued_waiting',
    'waiting_rule_expiry',
    'waiting_prior_op',
    'thrown_error',
  ] as const)(
    'followUpBackupOp always returns its turn on non-send exit (%s) so the next tip starts immediately',
    async (exitKind) => {
      const { t, userId, parentId, k1Session } = await seedTwoKeyAccount()
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2: ResolvedRule =
        exitKind === 'waiting_rule_expiry'
          ? {
              ...healthyRule(2, KEY_STRAY, 'Stray'),
              policyIds: [1],
              policies: [POLICY],
            }
          : healthyRule(2, KEY_STRAY, 'Stray')
      const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])

      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-exit',
        kind:
          exitKind === 'waiting_rule_expiry'
            ? 'backup_expire'
            : 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: read,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })

      await occupySponsorLine(t, 'holder-1')
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: read,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW + 100,
      })
      await occupySponsorLine(t, 'next-tip')
      await t.run((ctx) => leaveTurn(ctx as unknown as MutationCtx, 'holder-1'))

      const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
      const turnRow = (await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', backupAsk(opRow).ref))
          .unique()
      ))!
      expect(turnRow.heldAt).toBeDefined()

      net.reading = read
      if (exitKind === 'noop_missing') {
        await t.run((ctx) => ctx.db.delete(prep.opId))
      } else if (exitKind === 'incomplete') {
        net.reading = {
          state: 'incomplete',
          ledger: BASE_LEDGER,
          next: 3,
          count: 3,
          found: [0],
          missingSigners: [1],
          missingPolicies: [],
        }
      } else if (exitKind === 'queued_waiting') {
        vi.stubEnv('SPONSOR_SEND_STOP', 'true')
      } else if (exitKind === 'waiting_rule_expiry') {
        net.reading = completeReading(BASE_LEDGER, 3, [
          r0,
          r1,
          healthyRule(2, KEY_STRAY, 'Stray', BASE_LEDGER + 5),
        ])
      } else if (exitKind === 'waiting_prior_op') {
        const priorId = await t.run((ctx) =>
          ctx.db.insert('passkeyBackupOps', {
            parentId,
            userId,
            account: ACCOUNT,
            recoveryId: 'old',
            kind: 'backup_remove',
            pool: 'recovery',
            day: '2026-12-28',
            open: true,
            approverCredentialId: CRED_1,
            approverRuleId: 0,
            approverSessionId: k1Session,
            targetRuleId: 2,
            preparedEntryB64: 'p',
            preparedNonce: '1',
            signatureExpirationLedger: BASE_LEDGER + 30,
            maxTime: Math.floor(NOW / 1000) + 300,
            preparedLedger: BASE_LEDGER,
            preparedNextId: 3,
            preparedCount: 3,
            maxFeeStroops: '45000',
            feeState: 'open',
            status: 'submitted',
            txHash: 'aa'.repeat(32),
            txHashes: ['aa'.repeat(32)],
            sendCount: 1,
            createdAt: NOW,
            updatedAt: NOW,
          })
        )
        await t.run((ctx) =>
          ctx.db.patch(prep.opId, { waitingForOpId: priorId })
        )
      } else if (exitKind === 'thrown_error') {
        net.readError = new Error('RPC timeout')
      }

      if (exitKind === 'thrown_error') {
        await expect(
          t.action(internal.passkeyBackup.followUpBackupOp, {
            opId: prep.opId,
            turn: turnRow.askedAt,
            now: NOW + 1_000,
          })
        ).rejects.toThrow(/RPC timeout/)
      } else {
        const res = await t.action(internal.passkeyBackup.followUpBackupOp, {
          opId: prep.opId,
          turn: turnRow.askedAt,
          now: NOW + 1_000,
        })
        expect(res.state).toBe(exitKind === 'noop_missing' ? 'noop' : exitKind)
      }

      expect(net.sendCalls).toBe(0)
      const rowsAfter = await t.run((ctx) =>
        ctx.db.query('sendTurns').collect()
      )
      expect(rowsAfter.map((r) => r.ref)).toEqual(['next-tip'])
      expect(rowsAfter[0]?.heldAt).toBeDefined()
    }
  )

  it('replaceBackupOpTxHash changes nothing without a turn, and the line follow-up resends once the turn arrives', async () => {
    const { t, userId, k1Session } = await seedTwoKeyAccount()
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    const afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])

    const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
      userId,
      sessionId: k1Session,
      recoveryId: 'rec-resend',
      kind: 'backup_remove',
      targetRuleId: 2,
      reason: { kind: 'stray' },
      reading: read,
      approverRuleId: 0,
      approverKeyHex: KEY_1,
    })
    const initialHash = '11'.repeat(32)
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep.opId,
      userId,
      sessionId: k1Session,
      signedEntryB64,
      txHash: initialHash,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: read,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
      now: NOW,
    })

    // First turn expires and another send takes the sponsor line.
    vi.setSystemTime(NOW + TURN_MS + 1_000)
    await occupySponsorLine(t, 'other-send')

    // Direct store call: without a turn, txHash and sendCount stay unchanged!
    const noTurn = await t.mutation(
      internal.passkeyBackupStore.replaceBackupOpTxHash,
      {
        opId: prep.opId,
        expectedPreviousTxHash: initialHash,
        expectedSendCount: 1,
        newTxHash: '22'.repeat(32),
        readingLedger: BASE_LEDGER + 1,
        now: NOW + TURN_MS + 1_000,
      }
    )
    expect(noTurn).toEqual({
      turn: false,
      opId: prep.opId,
      txHash: initialHash,
      sendCount: 1,
    })
    const opUnchanged = await t.run((ctx) => ctx.db.get(prep.opId))
    expect(opUnchanged?.txHash).toBe(initialHash)
    expect(opUnchanged?.txHashes).toEqual([initialHash])
    expect(opUnchanged?.sendCount).toBe(1)

    // Scheduled follow-up without a turn while busy sends nothing and leaves hash untouched.
    net.reading = read
    net.txStatus = 'NOT_FOUND'
    const busyFollowUp = await t.action(
      internal.passkeyBackup.followUpBackupOp,
      {
        opId: prep.opId,
        now: NOW + TURN_MS + 2_000,
      }
    )
    expect(busyFollowUp).toEqual({ state: 'waiting_signature_expiry' })
    expect(net.sendCalls).toBe(0)
    expect((await t.run((ctx) => ctx.db.get(prep.opId)))?.sendCount).toBe(1)

    // other-send finishes -> line grants the turn to followUpBackupOp({ opId, turn }) -> resends once and lands!
    await t.run((ctx) => leaveTurn(ctx as unknown as MutationCtx, 'other-send'))
    const turnRow = (await t.run((ctx) =>
      ctx.db
        .query('sendTurns')
        .withIndex('by_ref', (q) => q.eq('ref', backupAsk(opUnchanged!).ref))
        .unique()
    ))!
    expect(turnRow.heldAt).toBeDefined()

    net.txStatus = 'SUCCESS'
    net.postSendReading = afterRead
    const resent = await t.action(internal.passkeyBackup.followUpBackupOp, {
      opId: prep.opId,
      turn: turnRow.askedAt,
      now: NOW + TURN_MS + 3_000,
    })
    expect(resent.state).toBe('awaiting_tab_cut_read')
    expect(net.sendCalls).toBe(1)
    const opAfter = await t.run((ctx) => ctx.db.get(prep.opId))
    expect(opAfter?.sendCount).toBe(2)
    expect(opAfter?.status).toBe('landed')
    expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
      []
    )
  })

  it('reads the final sponsor sequence number strictly after the claim takes the turn', async () => {
    const events: string[] = []
    let getAccountCalls = 0
    const spec: BackupInvocationSpec = {
      kind: 'backup_remove',
      account: ACCOUNT,
      targetRuleId: 2,
    }
    const preparedEntryB64 = buildPreparedBackupEntry(spec, {
      nonce: BigInt(9),
      signatureExpirationLedger: BASE_LEDGER + 60,
    })
    const signedEntryB64 = buildSignedAuthEntry({
      preparedEntryB64,
      ruleId: 0,
      signerKeyHex: KEY_1,
    })
    const simData = new SorobanDataBuilder().setResourceFee(25_000).build()
    const fakeServer: BackupActionServer = {
      getLatestLedger: async () => ({ sequence: BASE_LEDGER }),
      getAccount: async () => {
        getAccountCalls += 1
        events.push(`getAccount#${getAccountCalls}`)
        return new Account(SPONSOR.publicKey(), String(100 + getAccountCalls))
      },
      getLedgerEntries: async () => ({
        latestLedger: BASE_LEDGER,
        entries: [],
      }),
      simulateTransaction: async () => {
        events.push('simulate')
        return {
          id: '1',
          latestLedger: BASE_LEDGER,
          minResourceFee: '25000',
          transactionData: new SorobanDataBuilder(simData),
          result: { auth: [], retval: xdr.ScVal.scvVoid() },
        } as unknown as rpc.Api.SimulateTransactionResponse
      },
      sendTransaction: async () => {
        events.push('sendTransaction')
        return {
          status: 'PENDING',
          hash: 'aa'.repeat(32),
          latestLedger: BASE_LEDGER,
          latestLedgerCloseTime: '0',
        } as unknown as rpc.Api.SendTransactionResponse
      },
      getTransaction: async () =>
        ({
          status: 'SUCCESS',
          ledger: BASE_LEDGER + 1,
          resultXdr: makeTxResultXdr('25100', true),
        }) as unknown as rpc.Api.GetTransactionResponse,
    }

    const okRes = await submitSignedBackupCall(
      {
        server: fakeServer,
        passphrase: PASSPHRASE,
        sponsor: SPONSOR,
        pollMs: 1,
      },
      {
        spec,
        signedEntryB64,
        maxTime: Math.floor(NOW / 1000) + 300,
        onClaimTurn: async () => {
          events.push('onClaimTurn')
        },
        onBeforeSend: async () => {
          events.push('onBeforeSend')
        },
      }
    )
    expect(okRes.ok).toBe(true)
    expect(events).toEqual([
      'getAccount#1',
      'simulate',
      'onClaimTurn',
      'getAccount#2',
      'onBeforeSend',
      'sendTransaction',
    ])

    // When onClaimTurn says queued (no turn), final getAccount and sendTransaction never run.
    events.length = 0
    getAccountCalls = 0
    const queuedRes = await submitSignedBackupCall(
      {
        server: fakeServer,
        passphrase: PASSPHRASE,
        sponsor: SPONSOR,
        pollMs: 1,
      },
      {
        spec,
        signedEntryB64,
        maxTime: Math.floor(NOW / 1000) + 300,
        onClaimTurn: async () => {
          events.push('onClaimTurn:queued')
          return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
        },
        onBeforeSend: async () => {
          events.push('onBeforeSend')
        },
      }
    )
    expect(queuedRes).toMatchObject({
      ok: false,
      stage: 'pending',
      queued: true,
      code: 'BACKUP_WAITING_TURN',
    })
    expect(events).toEqual(['getAccount#1', 'simulate', 'onClaimTurn:queued'])
  })

  it('rent takes free turns only, polls up to one minute before deferring without a claim, and uses separate free turns across restore + extend transactions', async () => {
    const { t, userId, parentId } = await seedTwoKeyAccount()

    // 1. Busy sponsor line refuses claimBackupRentPayment without creating any claim or sendTurns row.
    await occupySponsorLine(t, 'holder-tip')
    await expect(
      t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
        userId,
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
    ).rejects.toThrow(/BACKUP_RENT_LINE_BUSY/)
    expect(
      await t.run((ctx) => ctx.db.query('passkeyBackupRent').collect())
    ).toEqual([])
    expect(
      (await t.run((ctx) => ctx.db.query('sendTurns').collect())).map(
        (r) => r.ref
      )
    ).toEqual(['holder-tip'])

    // 2. Helper polls every 5 s up to 1 min and stops with "later" without a claim when busy.
    let fakeNow = NOW
    const sleeps: number[] = []
    const busyRes = await claimBackupRentWhenLineFree({
      tryClaim: async () =>
        t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
          userId,
          sponsorBalanceStroops: '900000000',
          now: fakeNow,
        }),
      maxWaitMs: BACKUP_RENT_TURN_WAIT_MS,
      pollMs: BACKUP_RENT_TURN_POLL_MS,
      now: () => fakeNow,
      sleep: async (ms) => {
        sleeps.push(ms)
        fakeNow += ms
      },
    })
    expect(busyRes).toEqual({ claimed: false, code: 'BACKUP_RENT_LINE_BUSY' })
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(BACKUP_RENT_TURN_WAIT_MS)
    expect(sleeps.every((s) => s === BACKUP_RENT_TURN_POLL_MS)).toBe(true)

    // 3. Daily runner treats BACKUP_RENT_LINE_BUSY as deferred ("later") with zero failure count.
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const recordCalls: unknown[] = []
    const dailySummary = await runDailyBackupRentRenewal({
      now: NOW,
      verifierContractId: VERIFIER,
      getLatestLedger: async () => BASE_LEDGER,
      listDue: async () => [{ userId, account: ACCOUNT }],
      getAccountContext: async () => ({
        account: ACCOUNT,
        wasmHash: WASM_HASH,
        knownSigners: [
          { credentialId: CRED_1, publicKeyRaw: PUB_1 },
          { credentialId: CRED_2, publicKeyRaw: PUB_2 },
        ],
      }),
      readAccountRules: async () => completeReading(BASE_LEDGER, 2, [r0, r1]),
      readLives: async (keys) => ({
        latestLedger: BASE_LEDGER,
        entries: keys.map((key) => ({
          key,
          liveUntilLedgerSeq: BASE_LEDGER + 100,
          archived: false,
        })),
        minLiveUntilLedger: BASE_LEDGER + 100,
      }),
      claim: (c) =>
        t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
          ...c,
          sponsorBalanceStroops: '900000000',
        }),
      pay: async () => {
        throw new Error('should not pay when busy')
      },
      recordResult: async (r) => {
        recordCalls.push(r)
      },
    })
    expect(dailySummary.skippedInProgress).toBe(1)
    expect(dailySummary.failed).toBe(0)
    expect(recordCalls).toEqual([])

    // 4. Multi-transaction payment (extend1 -> restore -> extend2) uses separate free turns,
    //    releasing between transactions so a waiting tip goes in between!
    await t.run((ctx) => leaveTurn(ctx as unknown as MutationCtx, 'holder-tip'))
    await t.mutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId,
      sponsorBalanceStroops: '900000000',
      now: NOW,
    })
    const rentRef = rentAsk(parentId, userId).ref
    expect(
      (await t.run((ctx) => ctx.db.query('sendTurns').collect())).map(
        (r) => r.ref
      )
    ).toEqual([rentRef])

    const rentKeys = [
      instanceKey(ACCOUNT),
      ruleKey(ACCOUNT, 0),
      signerKey(ACCOUNT, 1),
      ruleKey(ACCOUNT, 1),
      signerKey(ACCOUNT, 2),
    ]
    const turnTimeline: string[] = []
    let txStep = 0
    let restored = false
    let extendedAfterRestore = false
    const rentServer: BackupRentServer = {
      getAccount: async () =>
        new Account(SPONSOR.publicKey(), String(200 + txStep)),
      getLedgerEntries: async (...keys) => ({
        latestLedger: BASE_LEDGER + txStep,
        entries: keys.map((k, idx) => {
          const b64 = typeof k === 'string' ? k : k.toXDR('base64')
          if (idx === 4 && !restored) {
            return { key: b64, liveUntilLedgerSeq: BASE_LEDGER - 5 }
          }
          return {
            key: b64,
            liveUntilLedgerSeq: extendedAfterRestore
              ? BASE_LEDGER + txStep + BACKUP_RENT_EXTEND_TO_LEDGERS
              : BASE_LEDGER + txStep + BACKUP_RENT_EXTEND_TO_LEDGERS,
          }
        }),
      }),
      simulateTransaction: async () =>
        ({
          id: '1',
          latestLedger: BASE_LEDGER + txStep,
          minResourceFee: '20000',
          transactionData: new SorobanDataBuilder().setResourceFee(20_000),
        }) as unknown as rpc.Api.SimulateTransactionResponse,
      sendTransaction: async () => {
        txStep += 1
        // Confirm a tip arrives right during tx #1 (extend1).
        if (txStep === 1) {
          await occupySponsorLine(t, 'tip-between-tx1-and-tx2')
        }
        if (txStep === 2) restored = true
        if (txStep === 3) extendedAfterRestore = true
        turnTimeline.push(`send#${txStep}`)
        return {
          status: 'PENDING',
          hash: `${txStep}`.repeat(64),
          latestLedger: BASE_LEDGER + txStep,
          latestLedgerCloseTime: '0',
        } as unknown as rpc.Api.SendTransactionResponse
      },
      getTransaction: async () =>
        ({
          status: 'SUCCESS',
          ledger: BASE_LEDGER + txStep,
          resultXdr: makeTxResultXdr('20100', true),
        }) as unknown as rpc.Api.GetTransactionResponse,
    }

    const paid = await payBackupRent(
      {
        server: rentServer,
        passphrase: PASSPHRASE,
        sponsor: SPONSOR,
        pollMs: 1,
      },
      {
        keys: rentKeys,
        extendTo: BACKUP_RENT_EXTEND_TO_LEDGERS,
        maxFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS,
        onAfterTx: async () => {
          turnTimeline.push(`release#${txStep}`)
          await t.mutation(internal.passkeyBackupStore.releaseBackupRentTurn, {
            userId,
          })
          // After extend1 releases, tip-between-tx1-and-tx2 MUST hold the turn immediately!
          if (txStep === 1) {
            const rows = await t.run((ctx) =>
              ctx.db.query('sendTurns').collect()
            )
            expect(
              rows.find((r) => r.ref === 'tip-between-tx1-and-tx2')?.heldAt
            ).toBeDefined()
          }
        },
        onBeforeExtraTx: async () => {
          // While tip-between-tx1-and-tx2 holds the line, takeFreeBackupRentTurn MUST return false!
          if (txStep === 1) {
            const refused = await t.mutation(
              internal.passkeyBackupStore.takeFreeBackupRentTurn,
              { userId }
            )
            expect(refused).toBe(false)
            // Once the tip finishes, rent acquires free turn #2!
            await t.run((ctx) =>
              leaveTurn(
                ctx as unknown as MutationCtx,
                'tip-between-tx1-and-tx2'
              )
            )
          }
          const ok = await t.mutation(
            internal.passkeyBackupStore.takeFreeBackupRentTurn,
            { userId }
          )
          turnTimeline.push(`acquire-extra:${ok}`)
          return ok
        },
      }
    )
    expect(paid.ok).toBe(true)
    if (paid.ok) expect(paid.restored).toBe(true)
    expect(turnTimeline).toEqual([
      'send#1',
      'release#1',
      'acquire-extra:true',
      'send#2',
      'release#2',
      'acquire-extra:true',
      'send#3',
      'release#3',
    ])
    expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
      []
    )
  })

  it('concurrency proof 1 (queued): line run and scheduled run arriving together send exactly once and loser never ends winner turn', async () => {
    for (const lineWins of [true, false]) {
      net.sendCalls = 0
      net.sentHashes = []
      net.sponsorSeq = 100
      net.txStatus = 'NOT_FOUND' // keep pending during race so winner holds turn
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2 = healthyRule(2, KEY_STRAY, 'Stray')
      const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
      net.reading = read

      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: `rec-race-${lineWins}`,
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: read,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })

      await occupySponsorLine(t, 'holder-race')
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: read,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      await t.run((ctx) =>
        leaveTurn(ctx as unknown as MutationCtx, 'holder-race')
      )
      const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
      const ref = backupAsk(opRow).ref
      const turnRow = (await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', ref))
          .unique()
      ))!
      const lineTurn = turnRow.askedAt

      // Synchronize both concurrent runs right after simulation, then release winner first.
      let simCount = 0
      let releaseFirst!: () => void
      let releaseSecond!: () => void
      const firstGate = new Promise<void>((r) => {
        releaseFirst = r
      })
      const secondGate = new Promise<void>((r) => {
        releaseSecond = r
      })
      net.onAfterSimulate = async () => {
        simCount += 1
        const mine = simCount
        if (simCount === 2) releaseFirst()
        if (mine === 1) {
          await (lineWins ? firstGate : secondGate)
        } else {
          await (lineWins ? secondGate : firstGate)
        }
      }
      net.onSendTransaction = async () => {
        // Winner has claimed and started sending; now let the losing run proceed.
        releaseSecond()
        // Immediately mark tx SUCCESS after winner finishes sending.
        net.txStatus = 'SUCCESS'
      }

      const pLine = t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        turn: lineTurn,
        now: NOW + 1_000,
      })
      const pSched = t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        now: NOW + 1_000,
      })

      await Promise.all([pLine, pSched])
      expect(net.sendCalls).toBe(1)
      const opAfter = await t.run((ctx) => ctx.db.get(prep.opId))
      expect(opAfter?.sendCount).toBe(1)
    }
  })

  it('concurrency proof 1 (submitted resend, identical txHash): line run and scheduled run arriving together resend exactly once', async () => {
    net.incrementSeqOnSend = false // Force identical sequence & identical txHash across concurrent resends!
    const { t, userId, k1Session } = await seedTwoKeyAccount()
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    net.reading = read

    const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
      userId,
      sessionId: k1Session,
      recoveryId: 'rec-resend-race',
      kind: 'backup_remove',
      targetRuleId: 2,
      reason: { kind: 'stray' },
      reading: read,
      approverRuleId: 0,
      approverKeyHex: KEY_1,
    })

    // Claim initial submit with a hash that matches what follow-up builds.
    const resendAt = NOW + 15_000
    const initialHash = 'aa'.repeat(32)
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep.opId,
      userId,
      sessionId: k1Session,
      signedEntryB64,
      txHash: initialHash,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: read,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
      now: NOW,
    })

    const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
    const ref = backupAsk(opRow).ref
    const turnRow = (await t.run((ctx) =>
      ctx.db
        .query('sendTurns')
        .withIndex('by_ref', (q) => q.eq('ref', ref))
        .unique()
    ))!

    // Make both runs see NOT_FOUND and synchronize right after simulateTransaction.
    net.txStatus = 'NOT_FOUND'
    let simCount = 0
    let releaseBoth!: () => void
    const gate = new Promise<void>((r) => {
      releaseBoth = r
    })
    net.onAfterSimulate = async () => {
      simCount += 1
      if (simCount === 2) releaseBoth()
      await gate
    }
    net.onSendTransaction = async () => {
      net.txStatus = 'SUCCESS'
    }

    vi.setSystemTime(resendAt)
    // Refresh the turn for resendAt so line run holds a valid turn.
    const freshTurn = await t.run((ctx) =>
      askTurn(ctx as unknown as MutationCtx, backupAsk(opRow))
    )
    expect(freshTurn.turn).toBe(true)
    const heldTurn = freshTurn.turn ? freshTurn.held : turnRow.askedAt

    await Promise.all([
      t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        turn: heldTurn,
        now: resendAt,
      }),
      t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        now: resendAt,
      }),
    ])
    expect(net.sendCalls).toBe(1)
    const opAfter = await t.run((ctx) => ctx.db.get(prep.opId))
    expect(opAfter?.sendCount).toBe(2)

    // Now test the exact same-hash resend guard directly in the store:
    // even when newTxHash === op.txHash, expectedSendCount refuses the second resend.
    const sameHash = opAfter!.txHash!
    await t.run((ctx) =>
      ctx.db.patch(prep.opId, { status: 'submitted', open: true })
    )
    const firstSame = await t.mutation(
      internal.passkeyBackupStore.replaceBackupOpTxHash,
      {
        opId: prep.opId,
        expectedPreviousTxHash: sameHash,
        expectedSendCount: 2,
        newTxHash: sameHash,
        readingLedger: BASE_LEDGER + 2,
        now: resendAt + 1_000,
      }
    )
    expect(firstSame).toMatchObject({
      turn: true,
      txHash: sameHash,
      sendCount: 3,
    })
    await expect(
      t.mutation(internal.passkeyBackupStore.replaceBackupOpTxHash, {
        opId: prep.opId,
        expectedPreviousTxHash: sameHash,
        expectedSendCount: 2,
        newTxHash: sameHash,
        readingLedger: BASE_LEDGER + 2,
        now: resendAt + 1_000,
      })
    ).rejects.toThrow(/BACKUP_BAD_STATE/)
  })

  it('concurrency proof 2: when a turn ends while a send is on its way (before or after claim), never sends twice and stale run cannot end active turn', async () => {
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    const afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])

    // Sub-case A: turn ends AFTER markQueuedBackupRemovalSubmitted while sendTransaction is in flight.
    {
      net.sendCalls = 0
      net.sentHashes = []
      net.reading = read
      net.txStatus = 'NOT_FOUND'
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-expire-inflight',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: read,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      await occupySponsorLine(t, 'holder-a')
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: read,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      await occupySponsorLine(t, 'tip-behind-a')
      await t.run((ctx) => leaveTurn(ctx as unknown as MutationCtx, 'holder-a'))
      const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
      const ref = backupAsk(opRow).ref
      const turnRow = (await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', ref))
          .unique()
      ))!

      // While sendTransaction is in flight, advance past TURN_MS and fire sendTurns.watch!
      net.onSendTransaction = async () => {
        vi.setSystemTime(NOW + TURN_MS + 500)
        await t.mutation(internal.sendTurns.watch, { turn: turnRow._id })
        // Since op is already 'submitted', watch must NOT schedule a retry for op,
        // and must hand the turn to tip-behind-a!
        const rows = await t.run((ctx) => ctx.db.query('sendTurns').collect())
        expect(rows.map((r) => r.ref)).toEqual(['tip-behind-a'])
        expect(rows[0]?.heldAt).toBeDefined()
        net.txStatus = 'SUCCESS'
        net.postSendReading = afterRead
      }

      const res = await t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        turn: turnRow.askedAt,
        now: NOW + 1_000,
      })
      expect(res.state).toBe('awaiting_tab_cut_read')
      expect(net.sendCalls).toBe(1)
      // tip-behind-a's turn was NOT ended by Run 1's reconcile or finally!
      const rowsAfter = await t.run((ctx) =>
        ctx.db.query('sendTurns').collect()
      )
      expect(rowsAfter.map((r) => r.ref)).toEqual(['tip-behind-a'])
    }

    // Sub-case B1: turn ends BEFORE markQueuedBackupOpSubmitted (Run 1 stalled > 20 s)
    // while another normal-rank tip waits behind a backup_add -> watch hands turn to
    // tip-behind-b and re-queues backup_add (`again: true`). Run 1 wakes, gets { turn: false },
    // sends NOTHING, leaves waiting retry row intact; then Run 2 sends ONCE!
    {
      vi.setSystemTime(NOW)
      net.sendCalls = 0
      net.sentHashes = []
      net.sentEnvelopes.clear()
      const singleBefore = completeReading(BASE_LEDGER, 1, [r0])
      const singleAfter = completeReading(BASE_LEDGER + 1, 2, [r0, r1])
      net.reading = singleBefore
      net.postSendReading = null
      net.txStatus = 'SUCCESS'
      const { t, userId, k1Session } = await seedSingleKeyAccount()
      const { prep, signedEntryB64 } = await prepareAddOp(t, {
        userId,
        sessionId: k1Session,
        reading: singleBefore,
      })
      await occupySponsorLine(t, 'holder-b1')
      await t.mutation(internal.passkeyBackupStore.claimBackupAddSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: singleBefore,
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      vi.setSystemTime(NOW + 100)
      await occupySponsorLine(t, 'tip-behind-b1')
      await t.run((ctx) =>
        leaveTurn(ctx as unknown as MutationCtx, 'holder-b1')
      )
      const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
      const ref = backupAsk(opRow).ref
      const turnRow = (await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', ref))
          .unique()
      ))!

      net.onAfterSimulate = async () => {
        net.onAfterSimulate = null
        vi.setSystemTime(NOW + TURN_MS + 500)
        await t.mutation(internal.sendTurns.watch, { turn: turnRow._id })
      }
      net.onSendTransaction = null

      const staleRes = await t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        turn: turnRow.askedAt,
        now: NOW + 1_000,
      })
      expect(staleRes).toEqual({ state: 'queued_waiting' })
      expect(net.sendCalls).toBe(0)
      const opStillQueued = await t.run((ctx) => ctx.db.get(prep.opId))
      expect(opStillQueued?.status).toBe('queued')

      // Waiting retry row is STILL in sendTurns (Run 1's finally did not delete it!).
      const rowsMid = await t.run((ctx) => ctx.db.query('sendTurns').collect())
      expect(
        rowsMid.find((r) => r.ref === 'tip-behind-b1')?.heldAt
      ).toBeDefined()
      expect(rowsMid.find((r) => r.ref === ref)?.heldAt).toBeUndefined()

      // tip-behind-b1 finishes -> Run 2 gets the retry turn and sends ONCE!
      await t.run((ctx) =>
        leaveTurn(ctx as unknown as MutationCtx, 'tip-behind-b1')
      )
      const retryTurn = (await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', ref))
          .unique()
      ))!
      expect(retryTurn.heldAt).toBeDefined()

      net.postSendReading = singleAfter
      const run2Res = await t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        turn: retryTurn.askedAt,
        now: NOW + TURN_MS + 2_000,
      })
      expect(run2Res.state).toBe('landed')
      expect(net.sendCalls).toBe(1)
      expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
        []
      )
    }

    // Sub-case B2: recovery turn ends before claim (`RANK_RECOVERY` retry starts Run 2
    // immediately). Run 2 claims & sends while Run 1 wakes late with its old turn number:
    // Run 1 gets BACKUP_BAD_STATE (0 extra sends) and its `finally` never ends Run 2's turn!
    {
      vi.setSystemTime(NOW)
      net.sendCalls = 0
      net.sentHashes = []
      net.sentEnvelopes.clear()
      net.reading = read
      net.postSendReading = null
      net.txStatus = 'NOT_FOUND'
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-expire-preclaim-b2',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: read,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      await occupySponsorLine(t, 'holder-b2')
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: read,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      await t.run((ctx) =>
        leaveTurn(ctx as unknown as MutationCtx, 'holder-b2')
      )
      const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
      const ref = backupAsk(opRow).ref
      const turnRow = (await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', ref))
          .unique()
      ))!

      // Run 1 stalls after simulate; watch fires at TURN_MS -> starts Run 2 with retry turn.
      // Run 2 claims (`submitted`) and starts sending; Run 1 wakes up, gets BACKUP_BAD_STATE,
      // does NOT send, and Run 1's `finally` leaves Run 2's turn untouched!
      let run2Promise: Promise<{ state: string }> | null = null
      net.onAfterSimulate = async () => {
        net.onAfterSimulate = null
        vi.setSystemTime(NOW + TURN_MS + 500)
        await t.mutation(internal.sendTurns.watch, { turn: turnRow._id })
        const retryRow = (await t.run((ctx) =>
          ctx.db
            .query('sendTurns')
            .withIndex('by_ref', (q) => q.eq('ref', ref))
            .unique()
        ))!
        expect(retryRow.heldAt).toBeDefined()
        expect(retryRow.askedAt).not.toBe(turnRow.askedAt)
        let releaseRun2Send!: () => void
        const run2SendDone = new Promise<void>((r) => {
          releaseRun2Send = r
        })
        net.onSendTransaction = async () => {
          releaseRun2Send()
        }
        run2Promise = t.action(internal.passkeyBackup.followUpBackupOp, {
          opId: prep.opId,
          turn: retryRow.askedAt,
          now: NOW + TURN_MS + 1_000,
        })
        await run2SendDone
      }

      const staleRun1 = await t.action(
        internal.passkeyBackup.followUpBackupOp,
        {
          opId: prep.opId,
          turn: turnRow.askedAt,
          now: NOW + 1_000,
        }
      )
      expect(staleRun1).toEqual({ state: 'queued_waiting' })
      // Run 2's turn is STILL held because Run 1's stale turn number could not end it!
      const turnWhileRun2Pending = await t.run((ctx) =>
        ctx.db
          .query('sendTurns')
          .withIndex('by_ref', (q) => q.eq('ref', ref))
          .unique()
      )
      expect(turnWhileRun2Pending?.heldAt).toBeDefined()

      // Let Run 2 finish confirming and reconcile.
      net.txStatus = 'SUCCESS'
      net.reading = afterRead
      await vi.advanceTimersByTimeAsync(1_000)
      const run2Res = await run2Promise!
      expect(run2Res.state).toBe('awaiting_tab_cut_read')
      expect(net.sendCalls).toBe(1)
      expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
        []
      )
    }
  })

  it('submitSignedBackupRemoval queues cleanly when busy, sends once and leaves turn when free, and renewAccountBackupRentIfDue returns later after a busy minute without a claim', async () => {
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const beforeRead = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    const afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])

    // 1. Busy line -> submitSignedBackupRemoval queues with 0 sends.
    {
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      await occupySponsorLine(t, 'busy-deploy')
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-action-busy',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: beforeRead,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      net.reading = beforeRead
      const res = await t.action(
        internal.passkeyBackup.submitSignedBackupRemoval,
        {
          opId: prep.opId,
          userId,
          sessionId: k1Session,
          kind: 'backup_remove',
          account: ACCOUNT,
          targetRuleId: 2,
          signedEntryB64,
          maxTime: prep.maxTime,
          now: NOW,
        }
      )
      expect(res).toMatchObject({
        ok: false,
        stage: 'pending',
        queued: true,
        code: 'BACKUP_WAITING_TURN',
      })
      expect(net.sendCalls).toBe(0)
      const opRow = await t.run((ctx) => ctx.db.get(prep.opId))
      expect(opRow?.status).toBe('queued')
      expect(opRow?.txHash).toBeUndefined()
    }

    // 2. Free line -> submitSignedBackupRemoval takes turn, reads fresh seq, sends once, leaves turn.
    {
      net.sendCalls = 0
      net.sentHashes = []
      net.sentEnvelopes.clear()
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-action-free',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: beforeRead,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      net.reading = beforeRead
      net.postSendReading = afterRead
      net.txStatus = 'SUCCESS'
      const res = await t.action(
        internal.passkeyBackup.submitSignedBackupRemoval,
        {
          opId: prep.opId,
          userId,
          sessionId: k1Session,
          kind: 'backup_remove',
          account: ACCOUNT,
          targetRuleId: 2,
          signedEntryB64,
          maxTime: prep.maxTime,
          now: NOW,
        }
      )
      expect(res.ok).toBe(true)
      expect(net.sendCalls).toBe(1)
      expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
        []
      )
    }

    // 3. renewAccountBackupRentIfDue polls for 60 s while busy and returns `later` without a claim.
    {
      vi.setSystemTime(NOW)
      const { t, userId } = await seedTwoKeyAccount()
      await occupySponsorLine(t, 'busy-rent-check')
      net.reading = completeReading(BASE_LEDGER, 2, [r0, r1])
      // Keep sponsor line busy across the full 60 s window.
      let renewDone = false
      const renewPromise = t
        .action(internal.passkeyBackup.renewAccountBackupRentIfDue, {
          userId,
          now: NOW,
        })
        .finally(() => {
          renewDone = true
        })
      for (let i = 0; i < 15 && !renewDone; i++) {
        // Refresh the busy holder before TURN_MS so the line stays occupied.
        await t.run(async (ctx) => {
          const row = await ctx.db
            .query('sendTurns')
            .withIndex('by_ref', (q) => q.eq('ref', 'busy-rent-check'))
            .unique()
          if (row) await ctx.db.patch(row._id, { heldAt: Date.now() })
        })
        await vi.advanceTimersByTimeAsync(BACKUP_RENT_TURN_POLL_MS)
      }
      const res = await renewPromise
      expect(res).toEqual({ state: 'later', code: 'BACKUP_RENT_LINE_BUSY' })
      expect(
        await t.run((ctx) => ctx.db.query('passkeyBackupRent').collect())
      ).toEqual([])
    }
  })

  it.each(['add', 'remove'] as const)(
    'post-claim failures never throw or report claim failure, release the turn, and leave a scheduled follow-up to land (%s)',
    async (kind) => {
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2 = healthyRule(2, KEY_STRAY, 'Stray')

      async function makeWorld() {
        net.sendCalls = 0
        net.sentHashes = []
        net.sentEnvelopes.clear()
        net.readError = null
        net.postSendReading = null
        net.onBeforeGetAccount = null
        net.onAfterSimulate = null
        net.onSendTransaction = null
        net.onGetTransaction = null
        net.txStatus = 'SUCCESS'
        if (kind === 'remove') {
          const { t, userId, k1Session } = await seedTwoKeyAccount()
          const beforeRead = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
          const afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])
          net.reading = beforeRead
          const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
            userId,
            sessionId: k1Session,
            recoveryId: `rec-post-claim-${Math.random()}`,
            kind: 'backup_remove',
            targetRuleId: 2,
            reason: { kind: 'stray' },
            reading: beforeRead,
            approverRuleId: 0,
            approverKeyHex: KEY_1,
          })
          return {
            t,
            opId: prep.opId,
            afterRead,
            live: () =>
              t.action(internal.passkeyBackup.submitSignedBackupRemoval, {
                opId: prep.opId,
                userId,
                sessionId: k1Session,
                kind: 'backup_remove',
                account: ACCOUNT,
                targetRuleId: 2,
                signedEntryB64,
                maxTime: prep.maxTime,
                now: NOW,
              }),
          }
        }
        const { t, userId, k1Session } = await seedSingleKeyAccount()
        const beforeRead = completeReading(BASE_LEDGER, 1, [r0])
        const afterRead = completeReading(BASE_LEDGER + 1, 2, [r0, r1])
        net.reading = beforeRead
        const { prep, signedEntryB64 } = await prepareAddOp(t, {
          userId,
          sessionId: k1Session,
          reading: beforeRead,
        })
        return {
          t,
          opId: prep.opId,
          afterRead,
          live: () =>
            t.action(internal.passkeyBackup.submitSignedBackupAdd, {
              opId: prep.opId,
              userId,
              sessionId: k1Session,
              account: ACCOUNT,
              name: 'Laptop',
              signerKeyHex: KEY_2,
              signedEntryB64,
              maxTime: prep.maxTime,
              now: NOW,
            }),
        }
      }

      // 1. Post-claim getAccount throws -> action returns queued pending (never throws),
      //    releases its sponsor turn immediately, and claim already planned a follow-up that lands it.
      {
        const w = await makeWorld()
        let failedOnce = false
        net.onBeforeGetAccount = async () => {
          const op = await w.t.run((ctx) => ctx.db.get(w.opId))
          if (op?.status === 'queued' && !failedOnce) {
            failedOnce = true
            throw new Error('node down after claim')
          }
        }
        const res = await w.live()
        expect(failedOnce).toBe(true)
        expect(res).toMatchObject({
          ok: false,
          stage: 'pending',
          queued: true,
          code: 'BACKUP_WAITING_TURN',
        })
        expect(net.sendCalls).toBe(0)
        // Live action returned its sponsor turn after the post-claim failure.
        expect(
          await w.t.run((ctx) => ctx.db.query('sendTurns').collect())
        ).toEqual([])
        // The claim mutation scheduled a follow-up look so dying after claim still sends.
        const scheduled = await w.t.run((ctx) =>
          ctx.db.system.query('_scheduled_functions').collect()
        )
        const plannedLook = scheduled.find(
          (j) =>
            j.name.includes('followUpBackupOp') &&
            (j.args[0] as { opId?: string })?.opId === w.opId
        )
        expect(plannedLook).toBeDefined()

        // Running that planned follow-up sends once and lands.
        net.onBeforeGetAccount = null
        net.postSendReading = w.afterRead
        const landed = await w.t.action(
          internal.passkeyBackup.followUpBackupOp,
          { opId: w.opId, now: NOW + 15_000 }
        )
        expect(
          landed.state === 'landed' || landed.state === 'awaiting_tab_cut_read'
        ).toBe(true)
        expect(net.sendCalls).toBe(1)
        expect((await w.t.run((ctx) => ctx.db.get(w.opId)))?.status).toBe(
          'landed'
        )
      }

      // 2. Follow-up overtakes live action right before onBeforeSend -> live action answers
      //    queued pending instead of stage:'claim' / BACKUP_BAD_STATE, with 1 total send.
      {
        const w = await makeWorld()
        let overtook = false
        net.onBeforeGetAccount = async () => {
          const op = await w.t.run((ctx) => ctx.db.get(w.opId))
          if (op?.status === 'queued' && !overtook) {
            overtook = true
            net.postSendReading = w.afterRead
            await w.t.action(internal.passkeyBackup.followUpBackupOp, {
              opId: w.opId,
              now: NOW + 1_000,
            })
          }
        }
        const res = await w.live()
        expect(overtook).toBe(true)
        expect(res).toMatchObject({
          ok: false,
          stage: 'pending',
          queued: true,
          code: 'BACKUP_WAITING_TURN',
        })
        expect(net.sendCalls).toBe(1)
        expect(
          await w.t.run((ctx) => ctx.db.query('sendTurns').collect())
        ).toEqual([])
      }

      // 3. Post-send rules read throws after confirmed send -> live action keeps the
      //    confirmed send result instead of throwing, releases turn, and follow-up books it.
      {
        const w = await makeWorld()
        net.onSendTransaction = async () => {
          net.readError = new Error('rules read failed after send')
        }
        const res = await w.live()
        expect(res.ok).toBe(true)
        expect(net.sendCalls).toBe(1)
        expect(
          await w.t.run((ctx) => ctx.db.query('sendTurns').collect())
        ).toEqual([])
        // Row is still submitted until follow-up reads rules and books it.
        expect((await w.t.run((ctx) => ctx.db.get(w.opId)))?.status).toBe(
          'submitted'
        )
        net.readError = null
        net.reading = w.afterRead
        const booked = await w.t.action(
          internal.passkeyBackup.followUpBackupOp,
          { opId: w.opId, now: NOW + 15_000 }
        )
        expect(
          booked.state === 'landed' || booked.state === 'awaiting_tab_cut_read'
        ).toBe(true)
        expect((await w.t.run((ctx) => ctx.db.get(w.opId)))?.status).toBe(
          'landed'
        )
      }
    }
  )

  it.each(['add', 'remove'] as const)(
    'second press on the same signed approval returns the row state (queued, submitted, landed) and concurrent double press sends once (%s)',
    async (kind) => {
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2 = healthyRule(2, KEY_STRAY, 'Stray')

      async function makeWorld() {
        net.sendCalls = 0
        net.sentHashes = []
        net.sentEnvelopes.clear()
        net.readError = null
        net.postSendReading = null
        net.onBeforeGetAccount = null
        net.onAfterSimulate = null
        net.onSendTransaction = null
        net.onGetTransaction = null
        net.txStatus = 'SUCCESS'
        if (kind === 'remove') {
          const { t, userId, k1Session } = await seedTwoKeyAccount()
          const beforeRead = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
          const afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])
          net.reading = beforeRead
          const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
            userId,
            sessionId: k1Session,
            recoveryId: `rec-dup-${Math.random()}`,
            kind: 'backup_remove',
            targetRuleId: 2,
            reason: { kind: 'stray' },
            reading: beforeRead,
            approverRuleId: 0,
            approverKeyHex: KEY_1,
          })
          return {
            t,
            opId: prep.opId,
            afterRead,
            live: (overrideSigned = signedEntryB64) =>
              t.action(internal.passkeyBackup.submitSignedBackupRemoval, {
                opId: prep.opId,
                userId,
                sessionId: k1Session,
                kind: 'backup_remove',
                account: ACCOUNT,
                targetRuleId: 2,
                signedEntryB64: overrideSigned,
                maxTime: prep.maxTime,
                now: NOW,
              }),
          }
        }
        const { t, userId, k1Session } = await seedSingleKeyAccount()
        const beforeRead = completeReading(BASE_LEDGER, 1, [r0])
        const afterRead = completeReading(BASE_LEDGER + 1, 2, [r0, r1])
        net.reading = beforeRead
        const { prep, signedEntryB64 } = await prepareAddOp(t, {
          userId,
          sessionId: k1Session,
          reading: beforeRead,
        })
        return {
          t,
          opId: prep.opId,
          afterRead,
          live: (overrideSigned = signedEntryB64) =>
            t.action(internal.passkeyBackup.submitSignedBackupAdd, {
              opId: prep.opId,
              userId,
              sessionId: k1Session,
              account: ACCOUNT,
              name: 'Laptop',
              signerKeyHex: KEY_2,
              signedEntryB64: overrideSigned,
              maxTime: prep.maxTime,
              now: NOW,
            }),
        }
      }

      // 1. Sequential second press across queued -> submitted -> landed.
      {
        const w = await makeWorld()
        await occupySponsorLine(w.t, 'busy-dup')
        const first = await w.live()
        expect(first).toMatchObject({
          ok: false,
          stage: 'pending',
          queued: true,
          code: 'BACKUP_WAITING_TURN',
        })
        const whileQueued = await w.live()
        expect(whileQueued).toMatchObject({
          ok: false,
          stage: 'pending',
          queued: true,
          code: 'BACKUP_WAITING_TURN',
        })
        expect(net.sendCalls).toBe(0)

        // Release busy holder, let follow-up send into submitted (pending confirm).
        await w.t.run((ctx) =>
          leaveTurn(ctx as unknown as MutationCtx, 'busy-dup')
        )
        net.txStatus = 'NOT_FOUND'
        net.onGetTransaction = async () => {
          throw new Error('confirm poll unavailable')
        }
        const opRow = (await w.t.run((ctx) => ctx.db.get(w.opId)))!
        const turnRow = (await w.t.run((ctx) =>
          ctx.db
            .query('sendTurns')
            .withIndex('by_ref', (q) => q.eq('ref', backupAsk(opRow).ref))
            .unique()
        ))!
        await w.t.action(internal.passkeyBackup.followUpBackupOp, {
          opId: w.opId,
          turn: turnRow.askedAt,
          now: NOW + 1_000,
        })
        net.onGetTransaction = null
        expect(net.sendCalls).toBe(1)

        const submittedRow = (await w.t.run((ctx) => ctx.db.get(w.opId)))!
        expect(submittedRow.status).toBe('submitted')
        const whileSubmitted = await w.live()
        expect(whileSubmitted).toMatchObject({
          ok: false,
          stage: 'pending',
          code: 'BACKUP_TX_PENDING',
          txHash: submittedRow.txHash,
        })
        expect(net.sendCalls).toBe(1)

        // Land the op via follow-up -> second press answers ok:true with the landed tx.
        net.txStatus = 'SUCCESS'
        net.reading = w.afterRead
        await w.t.action(internal.passkeyBackup.followUpBackupOp, {
          opId: w.opId,
          now: NOW + 60_000,
        })
        const landedRow = (await w.t.run((ctx) => ctx.db.get(w.opId)))!
        expect(landedRow.status).toBe('landed')
        const whileLanded = await w.live()
        expect(whileLanded).toEqual({
          ok: true,
          txHash: landedRow.txHash,
          ledger: landedRow.landedLedger,
          feeStroops: landedRow.actualFeeStroops,
          maxFeeStroops: landedRow.maxFeeStroops,
        })
        expect(net.sendCalls).toBe(1)

        // A mismatched signed entry does NOT get the landed approval result.
        const wrongEntry = buildSignedAuthEntry({
          preparedEntryB64: buildPreparedBackupEntry(
            { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 2 },
            {
              nonce: BigInt(999_999),
              signatureExpirationLedger: BASE_LEDGER + 60,
            }
          ),
          ruleId: 0,
          signerKeyHex: KEY_1,
        })
        const badReplay = await w.live(wrongEntry)
        expect(badReplay.ok).toBe(false)
        await expect(w.live('invalid-base64-not-an-entry')).rejects.toThrow()
      }

      // 2. Simultaneous concurrent double press: both start while op is prepared.
      //    Sends once, neither throws and neither returns stage:'claim'.
      {
        const w = await makeWorld()
        net.postSendReading = w.afterRead
        let simCount = 0
        let releaseBoth!: () => void
        const gate = new Promise<void>((r) => {
          releaseBoth = r
        })
        net.onAfterSimulate = async () => {
          simCount += 1
          if (simCount === 2) releaseBoth()
          await gate
        }
        const [a, b] = await Promise.all([w.live(), w.live()])
        expect(net.sendCalls).toBe(1)
        for (const res of [a, b]) {
          expect(res.ok || res.stage === 'pending').toBe(true)
        }
        expect([a, b].some((r) => r.ok)).toBe(true)
      }
    }
  )

  it.each(['add', 'remove'] as const)(
    'live action keeps its sponsor turn when the sent transaction is still pending at return (%s)',
    async (kind) => {
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2 = healthyRule(2, KEY_STRAY, 'Stray')
      net.txStatus = 'NOT_FOUND'
      net.onGetTransaction = async () => {
        throw new Error('confirm poll unavailable')
      }

      let t!: ReturnType<typeof convexTest>
      let opId!: Id<'passkeyBackupOps'>
      let runPromise!: Promise<{ ok: boolean; stage?: string; code?: string }>

      if (kind === 'remove') {
        const seeded = await seedTwoKeyAccount()
        t = seeded.t
        const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
        net.reading = read
        const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          recoveryId: 'rec-keep-turn',
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'stray' },
          reading: read,
          approverRuleId: 0,
          approverKeyHex: KEY_1,
        })
        opId = prep.opId
        runPromise = t.action(
          internal.passkeyBackup.submitSignedBackupRemoval,
          {
            opId,
            userId: seeded.userId,
            sessionId: seeded.k1Session,
            kind: 'backup_remove',
            account: ACCOUNT,
            targetRuleId: 2,
            signedEntryB64,
            maxTime: prep.maxTime,
            now: NOW,
          }
        )
      } else {
        const seeded = await seedSingleKeyAccount()
        t = seeded.t
        const read = completeReading(BASE_LEDGER, 1, [r0])
        net.reading = read
        const { prep, signedEntryB64 } = await prepareAddOp(t, {
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          reading: read,
        })
        opId = prep.opId
        runPromise = t.action(internal.passkeyBackup.submitSignedBackupAdd, {
          opId,
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          account: ACCOUNT,
          name: 'Laptop',
          signerKeyHex: KEY_2,
          signedEntryB64,
          maxTime: prep.maxTime,
          now: NOW,
        })
      }

      const res = await runPromise
      expect(res).toMatchObject({
        ok: false,
        stage: 'pending',
        code: 'BACKUP_TX_PENDING',
      })
      expect(net.sendCalls).toBe(1)

      const opRow = (await t.run((ctx) => ctx.db.get(opId)))!
      const ref = backupAsk(opRow).ref
      const rows = await t.run((ctx) => ctx.db.query('sendTurns').collect())
      expect(rows.map((r) => r.ref)).toEqual([ref])
      expect(rows[0]?.heldAt).toBeDefined()
    }
  )

  it('refuses a queued removal from a superseded recovery list as a second guard before taking a turn or committing', async () => {
    const { t, userId, parentId, k1Session } = await seedTwoKeyAccount()
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const read = completeReading(BASE_LEDGER, 3, [r0, r1, s2])

    await occupySponsorLine(t, 'holder-superseded')
    const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
      userId,
      sessionId: k1Session,
      recoveryId: 'rec-old-list',
      kind: 'backup_remove',
      targetRuleId: 2,
      reason: { kind: 'stray' },
      reading: read,
      approverRuleId: 0,
      approverKeyHex: KEY_1,
    })
    await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
      opId: prep.opId,
      userId,
      sessionId: k1Session,
      signedEntryB64,
      verifierContractId: VERIFIER,
      expectedWasmHash: WASM_HASH,
      reading: read,
      submittedMaxFeeStroops: '45000',
      sponsorBalanceStroops: '900000000',
      now: NOW,
    })
    await t.run((ctx) =>
      leaveTurn(ctx as unknown as MutationCtx, 'holder-superseded')
    )
    const opRow = (await t.run((ctx) => ctx.db.get(prep.opId)))!
    await t.run((ctx) =>
      leaveTurn(ctx as unknown as MutationCtx, backupAsk(opRow).ref)
    )

    // Advance the guard's recoveryListSeq while leaving the stale op row queued
    // to prove validateQueuedOpReadyForTurn itself blocks both turn claim and submit.
    await t.run(async (ctx) => {
      const guard = await ctx.db
        .query('passkeyAccountGuards')
        .withIndex('by_parent', (q) => q.eq('parentId', parentId))
        .unique()
      expect(guard).not.toBeNull()
      await ctx.db.patch(guard!._id, {
        recoveryListSeq: (opRow.recoveryListSeq ?? 1) + 1,
      })
    })

    await expect(
      t.mutation(internal.passkeyBackupStore.claimQueuedBackupOpTurn, {
        opId: prep.opId,
        readingLedger: BASE_LEDGER,
      })
    ).rejects.toThrow(/BACKUP_RECOVERY_SUPERSEDED/)
    await expect(
      t.mutation(internal.passkeyBackupStore.markQueuedBackupRemovalSubmitted, {
        opId: prep.opId,
        txHash: 'cc'.repeat(32),
        readingLedger: BASE_LEDGER,
        now: NOW + 1_000,
      })
    ).rejects.toThrow(/BACKUP_RECOVERY_SUPERSEDED/)

    expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
      []
    )
    expect((await t.run((ctx) => ctx.db.get(prep.opId)))?.status).toBe('queued')
  })

  it('keeps waiting when sending stops after claim, and keeps the first send answer if a retry read fails', async () => {
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const { t, userId, k1Session } = await seedTwoKeyAccount()
    net.reading = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
      userId,
      sessionId: k1Session,
      recoveryId: 'rec-stop-after-claim',
      kind: 'backup_remove',
      targetRuleId: 2,
      reason: { kind: 'stray' },
      reading: net.reading,
      approverRuleId: 0,
      approverKeyHex: KEY_1,
    })
    net.onBeforeGetAccount = async () => {
      const row = await t.run((ctx) => ctx.db.get(prep.opId))
      if (row?.status === 'queued') vi.stubEnv('SPONSOR_SEND_STOP', 'true')
    }
    const stoppedRes = await t.action(
      internal.passkeyBackup.submitSignedBackupRemoval,
      {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        kind: 'backup_remove',
        account: ACCOUNT,
        targetRuleId: 2,
        signedEntryB64,
        maxTime: prep.maxTime,
        now: NOW,
      }
    )
    expect(stoppedRes).toMatchObject({
      ok: false,
      stage: 'pending',
      queued: true,
      code: 'BACKUP_WAITING_TURN',
    })
    expect((await t.run((ctx) => ctx.db.get(prep.opId)))?.status).toBe('queued')
    expect(net.sendCalls).toBe(0)
    expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
      []
    )
    vi.stubEnv('SPONSOR_SEND_STOP', '')

    const refused = {
      ok: false as const,
      stage: 'send' as const,
      code: 'BACKUP_TRY_AGAIN_LATER',
      txHash: 'ab'.repeat(32),
      notQueued: true,
      feeStroops: '0',
    }
    const down = async () => {
      throw new Error('node down')
    }
    const line = {
      opId: 'op',
      priority: 'recovery' as const,
      firstSend: async () => refused,
      retryDelaysMs: [0],
    }
    expect(
      await sendInBackupSponsorLine({
        ...line,
        canRetry: down,
        resendSameApproval: async () => refused,
      })
    ).toEqual(refused)
    expect(
      await sendInBackupSponsorLine({
        ...line,
        canRetry: async () => ({ ok: true as const, readingLedger: 1 }),
        resendSameApproval: down,
      })
    ).toEqual(refused)
  })

  it.each([
    ['add', 'refused_all'],
    ['add', 'refused_ledger_down'],
    ['add', 'refused_stopped'],
    ['add', 'refused_then_taken'],
    ['remove', 'refused_all'],
    ['remove', 'refused_ledger_down'],
    ['remove', 'refused_stopped'],
    ['remove', 'refused_then_taken'],
  ] as const)(
    'live %s answers pending (never stage:send) when sendTransaction refuses (%s), frees its turn, and follow-up lands it',
    async (kind, mode) => {
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2 = healthyRule(2, KEY_STRAY, 'Stray')
      let t!: ReturnType<typeof convexTest>
      let opId!: Id<'passkeyBackupOps'>
      let live!: () => Promise<{
        ok: boolean
        stage?: string
        code?: string
        txHash?: string
      }>
      let afterRead!: RulesReading

      if (kind === 'remove') {
        const seeded = await seedTwoKeyAccount()
        t = seeded.t
        net.reading = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
        afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])
        const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          recoveryId: `rec-refused-${mode}`,
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'stray' },
          reading: net.reading,
          approverRuleId: 0,
          approverKeyHex: KEY_1,
        })
        opId = prep.opId
        live = () =>
          t.action(internal.passkeyBackup.submitSignedBackupRemoval, {
            opId,
            userId: seeded.userId,
            sessionId: seeded.k1Session,
            kind: 'backup_remove',
            account: ACCOUNT,
            targetRuleId: 2,
            signedEntryB64,
            maxTime: prep.maxTime,
            now: NOW,
          })
      } else {
        const seeded = await seedSingleKeyAccount()
        t = seeded.t
        net.reading = completeReading(BASE_LEDGER, 1, [r0])
        afterRead = completeReading(BASE_LEDGER + 1, 2, [r0, r1])
        const { prep, signedEntryB64 } = await prepareAddOp(t, {
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          reading: net.reading,
        })
        opId = prep.opId
        live = () =>
          t.action(internal.passkeyBackup.submitSignedBackupAdd, {
            opId,
            userId: seeded.userId,
            sessionId: seeded.k1Session,
            account: ACCOUNT,
            name: 'Laptop',
            signerKeyHex: KEY_2,
            signedEntryB64,
            maxTime: prep.maxTime,
            now: NOW,
          })
      }

      net.sendStatus = 'TRY_AGAIN_LATER'
      net.onSendTransaction = async () => {
        if (mode === 'refused_then_taken' && net.sendCalls === 1) {
          net.sendStatus = 'PENDING'
          net.txStatus = 'SUCCESS'
          net.postSendReading = afterRead
        } else if (mode === 'refused_ledger_down') {
          net.ledgerError = new Error('ledger unavailable')
        } else if (mode === 'refused_stopped') {
          vi.stubEnv('SPONSOR_SEND_STOP', 'true')
        }
      }

      let done = false
      let firstRes:
        | { ok: boolean; stage?: string; code?: string; txHash?: string }
        | undefined
      const p = live().then((res) => {
        firstRes = res
        done = true
      })
      for (let i = 0; i < 60 && !done; i++) {
        await vi.advanceTimersByTimeAsync(250)
      }
      await p

      // Turn is released in every branch (nothing was accepted or it already landed).
      expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
        []
      )

      if (mode === 'refused_then_taken') {
        expect(firstRes?.ok).toBe(true)
        expect(net.sendCalls).toBe(2)
        expect((await t.run((ctx) => ctx.db.get(opId)))?.status).toBe('landed')
        expect(net.rpcEvents).toContain('getLatestLedger')
        return
      }

      expect(firstRes).toMatchObject({
        ok: false,
        stage: 'pending',
        code: 'BACKUP_TX_PENDING',
      })
      const rowMid = await t.run((ctx) => ctx.db.get(opId))
      expect(rowMid?.status).toBe('submitted')
      expect(rowMid?.open).toBe(true)
      if (mode === 'refused_all') {
        expect(net.sendCalls).toBe(4)
        expect(net.rpcEvents).toContain('getLatestLedger')
      } else {
        expect(net.sendCalls).toBe(1)
      }

      // Second press while open gives the same pending answer.
      const secondRes = await live()
      expect(secondRes).toMatchObject({
        ok: false,
        stage: 'pending',
        code: 'BACKUP_TX_PENDING',
      })

      // Once node accepts / stop lifts, follow-up sends and lands the operation.
      net.sendStatus = 'PENDING'
      net.ledgerError = null
      net.onSendTransaction = null
      vi.stubEnv('SPONSOR_SEND_STOP', '')
      net.txStatus = 'SUCCESS'
      net.postSendReading = afterRead
      const landed = await t.action(internal.passkeyBackup.followUpBackupOp, {
        opId,
        now: Date.now() + 90_000,
      })
      expect(
        landed.state === 'landed' || landed.state === 'awaiting_tab_cut_read'
      ).toBe(true)
      expect((await t.run((ctx) => ctx.db.get(opId)))?.status).toBe('landed')
      expect(await t.run((ctx) => ctx.db.query('sendTurns').collect())).toEqual(
        []
      )
    }
  )

  it.each([
    ['add', 'queued'],
    ['add', 'submitted'],
    ['add', 'landed'],
    ['remove', 'queued'],
    ['remove', 'submitted'],
    ['remove', 'landed'],
  ] as const)(
    'second passkey tap with fresh signature bytes for the same prepared %s returns the row state while %s',
    async (kind, state) => {
      const r0 = healthyRule(0, KEY_1, 'Phone')
      const r1 = healthyRule(1, KEY_2, 'Laptop')
      const s2 = healthyRule(2, KEY_STRAY, 'Stray')
      let t!: ReturnType<typeof convexTest>
      let opId!: Id<'passkeyBackupOps'>
      let firstSigned = ''
      let secondSigned = ''
      let press!: (signed: string) => Promise<{
        ok: boolean
        stage?: string
        code?: string
        txHash?: string
      }>
      let afterRead!: RulesReading

      if (kind === 'remove') {
        const seeded = await seedTwoKeyAccount()
        t = seeded.t
        net.reading = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
        afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])
        const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          recoveryId: `rec-second-tap-${state}`,
          kind: 'backup_remove',
          targetRuleId: 2,
          reason: { kind: 'stray' },
          reading: net.reading,
          approverRuleId: 0,
          approverKeyHex: KEY_1,
        })
        opId = prep.opId
        firstSigned = signedEntryB64
        secondSigned = buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 0,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_1,
          sigBytes: new Uint8Array(64).fill(9),
        })
        press = (signed) =>
          t.action(internal.passkeyBackup.submitSignedBackupRemoval, {
            opId,
            userId: seeded.userId,
            sessionId: seeded.k1Session,
            kind: 'backup_remove',
            account: ACCOUNT,
            targetRuleId: 2,
            signedEntryB64: signed,
            maxTime: prep.maxTime,
            now: NOW,
          })
      } else {
        const seeded = await seedSingleKeyAccount()
        t = seeded.t
        net.reading = completeReading(BASE_LEDGER, 1, [r0])
        afterRead = completeReading(BASE_LEDGER + 1, 2, [r0, r1])
        const { prep, signedEntryB64 } = await prepareAddOp(t, {
          userId: seeded.userId,
          sessionId: seeded.k1Session,
          reading: net.reading,
        })
        opId = prep.opId
        firstSigned = signedEntryB64
        secondSigned = buildSignedAuthEntryForTest({
          preparedEntryB64: prep.preparedEntryB64,
          ruleId: 0,
          verifierContractId: VERIFIER,
          signerKeyHex: KEY_1,
          sigBytes: new Uint8Array(64).fill(9),
        })
        press = (signed) =>
          t.action(internal.passkeyBackup.submitSignedBackupAdd, {
            opId,
            userId: seeded.userId,
            sessionId: seeded.k1Session,
            account: ACCOUNT,
            name: 'Laptop',
            signerKeyHex: KEY_2,
            signedEntryB64: signed,
            maxTime: prep.maxTime,
            now: NOW,
          })
      }

      expect(firstSigned).not.toBe(secondSigned)
      net.txStatus = 'SUCCESS'
      net.postSendReading = afterRead

      let secondRes:
        | { ok: boolean; stage?: string; code?: string; txHash?: string }
        | undefined
      let seenState = ''

      if (state === 'landed') {
        const firstRes = await press(firstSigned)
        expect(firstRes.ok).toBe(true)
        seenState = (await t.run((ctx) => ctx.db.get(opId)))!.status
        secondRes = await press(secondSigned)
      } else {
        const hook = async () => {
          const row = await t.run((ctx) => ctx.db.get(opId))
          if (row?.status === state && !seenState) {
            seenState = row.status
            secondRes = await press(secondSigned)
          }
        }
        if (state === 'queued') {
          net.onBeforeGetAccount = hook
        } else {
          net.onSendTransaction = hook
        }
        const firstRes = await press(firstSigned)
        expect(firstRes.ok).toBe(true)
      }

      expect(seenState).toBe(state)
      expect(net.sendCalls).toBe(1)
      if (state === 'queued') {
        expect(secondRes).toMatchObject({
          ok: false,
          stage: 'pending',
          queued: true,
          code: 'BACKUP_WAITING_TURN',
        })
      } else if (state === 'submitted') {
        expect(secondRes).toMatchObject({
          ok: false,
          stage: 'pending',
          code: 'BACKUP_TX_PENDING',
        })
        expect(secondRes?.txHash).toBeTruthy()
      } else {
        expect(secondRes?.ok).toBe(true)
        expect(secondRes?.txHash).toBeTruthy()
      }
    }
  )

  it('existingApprovalResult refuses another user, another session, wrong call, wrong expiry, or unsigned entry, and falls back after unread rules or unhealthy survivor', async () => {
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const { t, userId, k1Session, k2Session } = await seedTwoKeyAccount()
    const otherUserId = await t.run((ctx) =>
      ctx.db.insert('users', {
        username: 'other',
        name: 'Other',
        createdAt: NOW,
        updatedAt: NOW,
      })
    )
    net.reading = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    net.postSendReading = completeReading(BASE_LEDGER + 1, 3, [r0, r1])
    const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
      userId,
      sessionId: k1Session,
      recoveryId: 'rec-ownership',
      kind: 'backup_remove',
      targetRuleId: 2,
      reason: { kind: 'stray' },
      reading: net.reading,
      approverRuleId: 0,
      approverKeyHex: KEY_1,
    })

    const landed = await t.action(
      internal.passkeyBackup.submitSignedBackupRemoval,
      {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        kind: 'backup_remove',
        account: ACCOUNT,
        targetRuleId: 2,
        signedEntryB64,
        maxTime: prep.maxTime,
        now: NOW,
      }
    )
    expect(landed.ok).toBe(true)

    // Another user or another session never gets the landed txHash or ok:true.
    const wrongUser = await t.action(
      internal.passkeyBackup.submitSignedBackupRemoval,
      {
        opId: prep.opId,
        userId: otherUserId,
        sessionId: k1Session,
        kind: 'backup_remove',
        account: ACCOUNT,
        targetRuleId: 2,
        signedEntryB64,
        maxTime: prep.maxTime,
        now: NOW,
      }
    )
    expect(wrongUser.ok).toBe(false)
    expect(wrongUser.txHash).toBeUndefined()

    const wrongSession = await t.action(
      internal.passkeyBackup.submitSignedBackupRemoval,
      {
        opId: prep.opId,
        userId,
        sessionId: k2Session,
        kind: 'backup_remove',
        account: ACCOUNT,
        targetRuleId: 2,
        signedEntryB64,
        maxTime: prep.maxTime,
        now: NOW,
      }
    )
    expect(wrongSession.ok).toBe(false)
    expect(wrongSession.txHash).toBeUndefined()

    // Wrong call, wrong expiry, or unsigned prepared entry never gets ok:true.
    const wrongCall = buildSignedAuthEntry({
      preparedEntryB64: buildPreparedBackupEntry(
        { kind: 'backup_remove', account: ACCOUNT, targetRuleId: 99 },
        {
          nonce: BigInt(77),
          signatureExpirationLedger: prep.signatureExpirationLedger,
        }
      ),
      ruleId: 0,
      signerKeyHex: KEY_1,
    })
    const wrongExpiry = buildSignedAuthEntryForTest({
      preparedEntryB64: prep.preparedEntryB64,
      ruleId: 0,
      verifierContractId: VERIFIER,
      signerKeyHex: KEY_1,
      signatureExpirationLedger: prep.signatureExpirationLedger + 1,
    })
    for (const badEntry of [wrongCall, wrongExpiry, prep.preparedEntryB64]) {
      const res = await t.action(
        internal.passkeyBackup.submitSignedBackupRemoval,
        {
          opId: prep.opId,
          userId,
          sessionId: k1Session,
          kind: 'backup_remove',
          account: ACCOUNT,
          targetRuleId: 2,
          signedEntryB64: badEntry,
          maxTime: prep.maxTime,
          now: NOW,
        }
      )
      expect(res.ok).toBe(false)
    }

    // Concurrent second press on removal whose rules read fails or survivor
    // check turns unhealthy AFTER first press claimed while press 2 was already
    // past the entry check still returns the row's real state instead of
    // RULES_INCOMPLETE_OR_ARCHIVED / APPROVER_RULE_UNHEALTHY.
    for (const fault of ['readError', 'unhealthy'] as const) {
      net.sendCalls = 0
      net.readError = null
      net.onReadRules = null
      net.survivorUsable = true
      const seeded2 = await seedTwoKeyAccount()
      const read2 = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
      net.reading = read2
      const p2 = await prepareRemovalOp(seeded2.t, {
        userId: seeded2.userId,
        sessionId: seeded2.k1Session,
        recoveryId: `rec-fallback-${fault}`,
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: read2,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      await occupySponsorLine(seeded2.t, `busy-${fault}`)
      // Press 2 enters while op is still `prepared` (passes entry check).
      // Right inside readRules, press 1 claims the op into `queued`, then
      // press 2 either throws in readRules or sees survivorUsable = false.
      net.onReadRules = async () => {
        net.onReadRules = null
        await seeded2.t.mutation(
          internal.passkeyBackupStore.claimBackupRemovalSubmit,
          {
            opId: p2.prep.opId,
            userId: seeded2.userId,
            sessionId: seeded2.k1Session,
            signedEntryB64: p2.signedEntryB64,
            verifierContractId: VERIFIER,
            expectedWasmHash: WASM_HASH,
            reading: read2,
            submittedMaxFeeStroops: '45000',
            sponsorBalanceStroops: '900000000',
            now: NOW,
          }
        )
        if (fault === 'readError') {
          throw new Error('rules down mid-flight')
        }
        net.survivorUsable = false
      }
      const second = await seeded2.t.action(
        internal.passkeyBackup.submitSignedBackupRemoval,
        {
          opId: p2.prep.opId,
          userId: seeded2.userId,
          sessionId: seeded2.k1Session,
          kind: 'backup_remove',
          account: ACCOUNT,
          targetRuleId: 2,
          signedEntryB64: p2.signedEntryB64,
          maxTime: p2.prep.maxTime,
          now: NOW,
        }
      )
      expect(second).toMatchObject({
        ok: false,
        stage: 'pending',
        queued: true,
        code: 'BACKUP_WAITING_TURN',
      })
    }
  })

  it('a slow (> 15 s) followUpBackupOp cancels its next scheduled look only while still pending, never while inProgress or finished', async () => {
    const r0 = healthyRule(0, KEY_1, 'Phone')
    const r1 = healthyRule(1, KEY_2, 'Laptop')
    const s2 = healthyRule(2, KEY_STRAY, 'Stray')
    const beforeRead = completeReading(BASE_LEDGER, 3, [r0, r1, s2])
    const afterRead = completeReading(BASE_LEDGER + 1, 3, [r0, r1])

    // 1. Control: fast look (< 15 s) cancels its still-pending next look.
    {
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      net.reading = beforeRead
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-cancel-pending-ctrl',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: beforeRead,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      const hash = 'dd'.repeat(32)
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        txHash: hash,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: beforeRead,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      net.reading = afterRead
      net.txStatus = 'SUCCESS'
      net.sentHashes = [hash]
      net.sentEnvelopes.set(hash, '')
      const res = await t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        attempt: 0,
        now: NOW + 1_000,
      })
      expect(res.state).toBe('awaiting_tab_cut_read')
      const jobs = await t.run((ctx) =>
        ctx.db.system.query('_scheduled_functions').collect()
      )
      const look2 = jobs.find(
        (j) =>
          j.name.includes('followUpBackupOp') &&
          (j.args[0] as { attempt?: number })?.attempt === 1
      )
      expect(look2?.state.kind).toBe('canceled')
    }

    // 2. Slow look (> 15 s) whose next look is ALREADY inProgress when Look 1
    //    finishes: Look 1 must NOT cancel the running Look 2, and Look 2 must
    //    complete cleanly, book the landing, and hand the sponsor turn to the
    //    next waiting operation without crashing or leaving Look 2 canceled.
    {
      vi.setSystemTime(NOW)
      net.sendCalls = 0
      net.sentHashes = []
      net.sentEnvelopes.clear()
      net.onReadRules = null
      net.onGetTransaction = null
      net.txStatus = 'NOT_FOUND'
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      net.reading = beforeRead
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-cancel-inprogress',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: beforeRead,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      const hash = 'ee'.repeat(32)
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        txHash: hash,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: beforeRead,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      await occupySponsorLine(t, 'tip-waiting-behind-slow-look')
      net.sentHashes = [hash]
      net.sentEnvelopes.set(hash, '')

      let releaseLook1!: () => void
      const look1Gate = new Promise<void>((r) => {
        releaseLook1 = r
      })
      let look2Started!: () => void
      const look2InProgress = new Promise<void>((r) => {
        look2Started = r
      })
      let releaseLook2!: () => void
      const look2Gate = new Promise<void>((r) => {
        releaseLook2 = r
      })

      let getTxCalls = 0
      net.onGetTransaction = async () => {
        getTxCalls += 1
        if (getTxCalls === 1) {
          // Look 1 stalls > 15 s in getTransaction while Look 2 starts!
          await look1Gate
        }
      }
      let readCalls = 0
      net.onReadRules = async () => {
        readCalls += 1
        if (readCalls === 2) {
          // Look 2 has started at t + 15 s and is now literally `inProgress`!
          look2Started()
          await look2Gate
          net.txStatus = 'SUCCESS'
          net.reading = afterRead
        }
      }

      const look1P = t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        attempt: 0,
        now: NOW + 1_000,
      })

      // Flush microtasks so Look 1 schedules Look 2 (+15 s) and reaches getTransaction.
      for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r))
      // Advance 15.5 s so Look 2 wakes up and enters `inProgress` inside readRules.
      await vi.advanceTimersByTimeAsync(15_500)
      await look2InProgress

      const look2Before = (
        await t.run((ctx) =>
          ctx.db.system.query('_scheduled_functions').collect()
        )
      ).find(
        (j) =>
          j.name.includes('followUpBackupOp') &&
          (j.args[0] as { attempt?: number })?.attempt === 1
      )
      expect(look2Before?.state.kind).toBe('inProgress')

      // Now Look 1 finishes (`waiting_ledger`, since now=NOW+1000 is within the
      // 12 s resend wait and txStatus is NOT_FOUND) and calls cancelNext() while
      // Look 2 is STILL `inProgress`!
      releaseLook1()
      const look1Res = await look1P
      expect(look1Res.state).toBe('waiting_ledger')

      // Look 2 must STILL be `inProgress` — NOT canceled!
      const look2Mid = (await t.run((ctx) =>
        ctx.db.system.get(look2Before!._id)
      ))!
      expect(look2Mid.state.kind).toBe('inProgress')

      // Let Look 2 finish booking the landing and verify it ends `success`
      // without convex-test throwing "state after it finished running: canceled".
      releaseLook2()
      for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))
      const look2After = (await t.run((ctx) =>
        ctx.db.system.get(look2Before!._id)
      ))!
      expect(look2After.state.kind).toBe('success')
      expect((await t.run((ctx) => ctx.db.get(prep.opId)))?.status).toBe(
        'landed'
      )
      const turnsAfter = await t.run((ctx) =>
        ctx.db.query('sendTurns').collect()
      )
      expect(turnsAfter.map((r) => r.ref)).toEqual([
        'tip-waiting-behind-slow-look',
      ])
      expect(turnsAfter[0]?.heldAt).toBeDefined()
    }

    // 3. Slow look (> 15 s) whose next look ALREADY finished (`success`) before
    //    Look 1 calls cancelNext(): Look 1 does not throw and leaves Look 2 `success`.
    {
      vi.setSystemTime(NOW)
      net.sendCalls = 0
      net.sentHashes = []
      net.sentEnvelopes.clear()
      net.onReadRules = null
      net.onGetTransaction = null
      net.txStatus = 'NOT_FOUND'
      const { t, userId, k1Session } = await seedTwoKeyAccount()
      net.reading = beforeRead
      const { prep, signedEntryB64 } = await prepareRemovalOp(t, {
        userId,
        sessionId: k1Session,
        recoveryId: 'rec-cancel-finished',
        kind: 'backup_remove',
        targetRuleId: 2,
        reason: { kind: 'stray' },
        reading: beforeRead,
        approverRuleId: 0,
        approverKeyHex: KEY_1,
      })
      const hash = 'ff'.repeat(32)
      await t.mutation(internal.passkeyBackupStore.claimBackupRemovalSubmit, {
        opId: prep.opId,
        userId,
        sessionId: k1Session,
        signedEntryB64,
        txHash: hash,
        verifierContractId: VERIFIER,
        expectedWasmHash: WASM_HASH,
        reading: beforeRead,
        submittedMaxFeeStroops: '45000',
        sponsorBalanceStroops: '900000000',
        now: NOW,
      })
      net.sentHashes = [hash]
      net.sentEnvelopes.set(hash, '')

      let releaseLook1!: () => void
      const look1Gate = new Promise<void>((r) => {
        releaseLook1 = r
      })
      let getTxCalls = 0
      net.onGetTransaction = async () => {
        getTxCalls += 1
        if (getTxCalls === 1) {
          await look1Gate
        }
      }
      let readCalls = 0
      net.onReadRules = async () => {
        readCalls += 1
        if (readCalls === 2) {
          net.txStatus = 'SUCCESS'
          net.reading = afterRead
        }
      }

      const look1P = t.action(internal.passkeyBackup.followUpBackupOp, {
        opId: prep.opId,
        attempt: 0,
        now: NOW + 1_000,
      })
      for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r))
      // Advance 15.5 s and let Look 2 run to completion (`success`) while Look 1 stays stalled.
      await vi.advanceTimersByTimeAsync(15_500)
      for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r))

      const look2Before = (
        await t.run((ctx) =>
          ctx.db.system.query('_scheduled_functions').collect()
        )
      ).find(
        (j) =>
          j.name.includes('followUpBackupOp') &&
          (j.args[0] as { attempt?: number })?.attempt === 1
      )
      expect(look2Before?.state.kind).toBe('success')

      // Now Look 1 finishes and calls cancelNext() on an already-completed Look 2.
      releaseLook1()
      await look1P
      const look2After = (await t.run((ctx) =>
        ctx.db.system.get(look2Before!._id)
      ))!
      expect(look2After.state.kind).toBe('success')
    }
  })

  for (const outcome of ['expired', 'still_valid'] as const) {
    it(`daily net (counts.startSnapshot) catches a stranded queued first backup add with no other backup rows (${outcome})`, async () => {
      const { t, userId, k1Session } = await seedSingleKeyAccount()
      const read = completeReading(BASE_LEDGER, 1, [
        healthyRule(0, KEY_1, 'Phone'),
      ])
      net.reading = read

      const { prep, signedEntryB64 } = await prepareAddOp(t, {
        userId,
        sessionId: k1Session,
        reading: read,
      })

      // Line is busy so the first backup add is claimed as `queued` (no rent
      // row, no closed guard, no submitted op).
      await occupySponsorLine(t, 'busy-deploy-before-add')
      const claimed = await t.mutation(
        internal.passkeyBackupStore.claimBackupAddSubmit,
        {
          opId: prep.opId,
          userId,
          sessionId: k1Session,
          signedEntryB64,
          txHash: '11'.repeat(32),
          verifierContractId: VERIFIER,
          expectedWasmHash: WASM_HASH,
          reading: read,
          sponsorBalanceStroops: '900000000',
          now: NOW + 500,
        }
      )
      expect(claimed.queued).toBe(true)

      // Simulate every follow-up dying in a network outage AND its sendTurns
      // place having been given away / cleared: zero other backup rows exist.
      await t.run(async (ctx) => {
        for (const turn of await ctx.db.query('sendTurns').collect()) {
          await ctx.db.delete(turn._id)
        }
        for (const j of await ctx.db.system
          .query('_scheduled_functions')
          .collect()) {
          if (j.state.kind === 'pending') await ctx.scheduler.cancel(j._id)
        }
        expect(await ctx.db.query('passkeyBackupRent').collect()).toHaveLength(
          0
        )
        expect(
          await ctx.db.query('passkeyAccountGuards').collect()
        ).toHaveLength(0)
        const op = (await ctx.db.get(prep.opId))!
        expect(op.status).toBe('queued')
      })

      // Daily snapshot start MUST detect the queued op and schedule renewDueBackupRent.
      expect(await t.mutation(internal.counts.startSnapshot, {})).toBe(
        'started'
      )
      const scheduled = await t.run(async (ctx) =>
        (await ctx.db.system.query('_scheduled_functions').collect())
          .filter((j) => j.state.kind === 'pending')
          .map((j) => j.name)
      )
      expect(scheduled).toContain('passkeyBackup:renewDueBackupRent')

      // recordDailyBackupAlerts includes the stranded queued opId.
      const alerts = await t.mutation(
        internal.passkeyBackupStore.recordDailyBackupAlerts,
        { currentLedger: BASE_LEDGER + 2, now: NOW + 60_000 }
      )
      expect(alerts.openSubmittedOpIds).toContain(prep.opId)

      if (outcome === 'expired') {
        // Past signatureExpirationLedger: daily follow-up ends it cleanly.
        net.reading = completeReading(prep.signatureExpirationLedger + 1, 1, [
          healthyRule(0, KEY_1, 'Phone'),
        ])
        const res = await t.action(internal.passkeyBackup.followUpBackupOp, {
          opId: prep.opId,
          now: NOW + 600_000,
        })
        expect(res.state).toBe('not_landed')
        const opAfter = (await t.run((ctx) => ctx.db.get(prep.opId)))!
        expect(opAfter.status).toBe('not_landed')
        expect(opAfter.open).toBeUndefined()
      } else {
        // Still within signatureExpirationLedger: daily follow-up re-enters the
        // sponsor line, sends it once, and lands K2 cleanly.
        net.txStatus = 'SUCCESS'
        net.onSendTransaction = async () => {
          net.reading = completeReading(BASE_LEDGER + 2, 2, [
            healthyRule(0, KEY_1, 'Phone'),
            healthyRule(1, KEY_2, 'Laptop'),
          ])
        }
        const res = await t.action(internal.passkeyBackup.followUpBackupOp, {
          opId: prep.opId,
          now: NOW + 5_000,
        })
        expect(res.state).toBe('landed')
        expect(net.sendCalls).toBe(1)
        const opAfter = (await t.run((ctx) => ctx.db.get(prep.opId)))!
        expect(opAfter.status).toBe('landed')
      }
    })
  }
})
