'use node'
/**
 * Internal Convex actions for backup passkey fee estimation, sponsored rule
 * submission, post-add 90-day rent payment, and the daily rent-ahead renewal
 * job scheduled from `counts.startSnapshot`.
 *
 * All exports are `internalAction`; nothing public is exposed while
 * `PASSKEY_BACKUP` remains off.
 */
import { Keypair, StrKey, rpc, xdr } from '@stellar/stellar-sdk'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import {
  estimateBackupAddFees as runEstimateAddFees,
  estimateBackupRemovalFee as runEstimateRemovalFee,
  payBackupRent,
  readRentLives,
  runDailyBackupRentRenewal,
  submitSignedBackupCall,
  type BackupActionDeps,
  type BackupActionServer,
  type DailyRentAccountContext,
  type DailyRentDueItem,
  type DailyRentRenewalSummary,
  type SubmitSignedBackupResult,
} from './lib/passkey/backupActions'
import type { Id } from './_generated/dataModel'
import {
  BACKUP_RENT_EXTEND_TO_LEDGERS,
  BACKUP_RENT_MAX_FEE_STROOPS,
  backupRentKeys,
} from './lib/passkey/backupRent'
import { readRules, type AskLedgerEntries } from './lib/passkey/rules'

function loadBackupChainConfig(): {
  server: BackupActionServer
  deps: BackupActionDeps
  verifierContractId: string
  expectedWasmHash: string
  ask: AskLedgerEntries
} {
  const env = readChainEnv()
  const secret = process.env.SPONSOR_SECRET?.trim() ?? ''
  const verifierContractId = process.env.SPONSOR_ACCOUNT_VERIFIER?.trim() ?? ''
  const expectedWasmHash =
    process.env.SPONSOR_ACCOUNT_WASM_HASH?.trim().toLowerCase() ?? ''
  if (!secret) throw new Error('SPONSOR_SECRET is not set.')
  if (!StrKey.isValidContract(verifierContractId)) {
    throw new Error('SPONSOR_ACCOUNT_VERIFIER is not a valid contract.')
  }
  if (!/^[0-9a-f]{64}$/.test(expectedWasmHash)) {
    throw new Error('SPONSOR_ACCOUNT_WASM_HASH is not a valid 64-hex hash.')
  }
  const sponsor = Keypair.fromSecret(secret)
  const server = new rpc.Server(env.rpcUrl, {
    allowHttp: env.rpcUrl.startsWith('http://'),
  }) as unknown as BackupActionServer
  const ask: AskLedgerEntries = async (keys) => {
    const xdrKeys = keys.map((k) => xdr.LedgerKey.fromXDR(k, 'base64'))
    const res = await server.getLedgerEntries(...xdrKeys)
    return {
      latestLedger: Number(res.latestLedger),
      entries: (res.entries ?? []).map((e) => {
        const keyStr = typeof e.key === 'string' ? e.key : e.key.toXDR('base64')
        const val = (
          e as { val?: { toXDR?: (fmt: 'base64') => string } | string }
        ).val
        const xdrStr =
          typeof val === 'string' ? val : (val?.toXDR?.('base64') ?? '')
        return { key: keyStr, xdr: xdrStr }
      }),
    }
  }
  return {
    server,
    deps: { server, passphrase: env.passphrase, sponsor },
    verifierContractId,
    expectedWasmHash,
    ask,
  }
}

/**
 * Daily renewal action scheduled by `counts.startSnapshot` only when at least
 * one living-backup rent row exists. Reads the current ledger first, then
 * renews due accounts (< 45 days left) sequentially up to 90 days ahead.
 */
export const renewDueBackupRent = internalAction({
  args: {
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<DailyRentRenewalSummary> => {
    const { server, deps, verifierContractId, ask } = loadBackupChainConfig()
    const now = args.now ?? Date.now()
    return runDailyBackupRentRenewal<Id<'users'>>({
      now,
      limit: args.limit,
      verifierContractId,
      getLatestLedger: async () => (await server.getLatestLedger()).sequence,
      listDue: async (q): Promise<readonly DailyRentDueItem<Id<'users'>>[]> =>
        ctx.runQuery(internal.passkeyBackupStore.dueBackupRentBatch, q),
      getAccountContext: async (
        userId
      ): Promise<DailyRentAccountContext | null> =>
        ctx.runQuery(internal.passkeyBackupStore.rentAccountContext, {
          userId,
        }),
      readAccountRules: (account) => readRules(ask, account),
      readLives: (keys) => readRentLives(server, keys),
      claim: async (c): Promise<unknown> =>
        ctx.runMutation(internal.passkeyBackupStore.claimBackupRentPayment, c),
      pay: (p) => payBackupRent(deps, p),
      recordResult: async (r): Promise<unknown> =>
        ctx.runMutation(internal.passkeyBackupStore.recordBackupRentResult, r),
    })
  },
})

/** Pre-passkey fee estimates (add, 90-day rent, removal) for enrollment. */
export const estimateBackupAddFees = internalAction({
  args: {
    userId: v.id('users'),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | {
        ok: true
        estimatedAddFeeStroops: string
        estimatedRentFeeStroops: string
        estimatedRemovalFeeStroops: string
        unsignedAddStroops: string
        unsignedRemoveStroops: string
      }
    | { ok: false; code: string; detail: string }
  > => {
    const accountCtx: DailyRentAccountContext | null = await ctx.runQuery(
      internal.passkeyBackupStore.rentAccountContext,
      { userId: args.userId }
    )
    if (!accountCtx) {
      return {
        ok: false as const,
        code: 'BACKUP_NO_ACCOUNT',
        detail: 'Account is not deployed.',
      }
    }
    const { deps, verifierContractId } = loadBackupChainConfig()
    return runEstimateAddFees(deps, {
      account: accountCtx.account,
      verifierContractId,
    })
  },
})

/** Pre-prompt fee estimate for a removal or end-date operation. */
export const estimateBackupRemovalFee = internalAction({
  args: {
    userId: v.id('users'),
    kind: v.union(v.literal('backup_remove'), v.literal('backup_expire')),
    targetRuleId: v.number(),
    targetValidUntil: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | { ok: true; estimatedFeeStroops: string; unsignedFeeStroops: string }
    | { ok: false; code: string; detail: string }
  > => {
    const accountCtx: DailyRentAccountContext | null = await ctx.runQuery(
      internal.passkeyBackupStore.rentAccountContext,
      { userId: args.userId }
    )
    if (!accountCtx) {
      return {
        ok: false as const,
        code: 'BACKUP_NO_ACCOUNT',
        detail: 'Account is not deployed.',
      }
    }
    const { deps } = loadBackupChainConfig()
    if (args.kind === 'backup_expire') {
      if (args.targetValidUntil === undefined) {
        return {
          ok: false as const,
          code: 'BACKUP_INVALID_RULE',
          detail: 'targetValidUntil is required for backup_expire.',
        }
      }
      return runEstimateRemovalFee(deps, {
        kind: 'backup_expire',
        account: accountCtx.account,
        targetRuleId: args.targetRuleId,
        targetValidUntil: args.targetValidUntil,
      })
    }
    return runEstimateRemovalFee(deps, {
      kind: 'backup_remove',
      account: accountCtx.account,
      targetRuleId: args.targetRuleId,
    })
  },
})

/**
 * Pays 90-day rent ahead for one account after a backup passkey add lands.
 * Computes the 5 persistent entries server-side from a fresh complete reading.
 */
export const payPostAddBackupRent = internalAction({
  args: {
    userId: v.id('users'),
    now: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args
  ): Promise<{ ok: true; txHash: string } | { ok: false; code: string }> => {
    const now = args.now ?? Date.now()
    const accountCtx: DailyRentAccountContext | null = await ctx.runQuery(
      internal.passkeyBackupStore.rentAccountContext,
      { userId: args.userId }
    )
    if (!accountCtx) {
      return { ok: false as const, code: 'BACKUP_NO_ACCOUNT' }
    }
    const { deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupChainConfig()
    const reading = await readRules(ask, accountCtx.account)
    const keysRes = backupRentKeys({
      account: accountCtx.account,
      reading,
      expectedWasmHash: accountCtx.wasmHash || expectedWasmHash,
      verifierContractId,
      knownSigners: accountCtx.knownSigners,
    })
    const expectedEntries = 1 + 2 * accountCtx.knownSigners.length
    if (!keysRes.ok || keysRes.keys.length < expectedEntries) {
      await ctx.runMutation(
        internal.passkeyBackupStore.recordBackupRentResult,
        {
          userId: args.userId,
          ok: false,
          error: keysRes.ok ? 'RENT_INCOMPLETE_KEYS' : `RENT_${keysRes.reason}`,
          now,
        }
      )
      return { ok: false as const, code: 'RENT_INCOMPLETE_KEYS' }
    }

    await ctx.runMutation(internal.passkeyBackupStore.claimBackupRentPayment, {
      userId: args.userId,
      now,
    })
    const paid = await payBackupRent(deps, {
      keys: keysRes.keys,
      extendTo: BACKUP_RENT_EXTEND_TO_LEDGERS,
      maxFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS,
    })
    if (paid.ok) {
      await ctx.runMutation(
        internal.passkeyBackupStore.recordBackupRentResult,
        {
          userId: args.userId,
          ok: true,
          minLiveUntilLedger: paid.minLiveUntilLedger,
          verifiedAtLedger: paid.verifiedAtLedger,
          coveredEntries: paid.entries.length,
          actualFeeStroops: paid.feeStroops,
          txHash: paid.txHash,
          now,
        }
      )
      return { ok: true as const, txHash: paid.txHash }
    }
    if (paid.stage !== 'pending') {
      await ctx.runMutation(
        internal.passkeyBackupStore.recordBackupRentResult,
        {
          userId: args.userId,
          ok: false,
          error: paid.code,
          ...(BigInt(paid.feeStroops) > BigInt(0)
            ? { actualFeeStroops: paid.feeStroops }
            : {}),
          ...(paid.estimatedFeeStroops !== undefined
            ? { estimatedFeeStroops: paid.estimatedFeeStroops }
            : {}),
          ...(paid.txHash !== undefined ? { txHash: paid.txHash } : {}),
          now,
        }
      )
    }
    return { ok: false as const, code: paid.code }
  },
})

/**
 * Simulates a signed `backup_add` call with its real signature, checks the
 * add cap, claims submission only after the cap holds, and submits to RPC.
 */
export const submitSignedBackupAdd = internalAction({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    account: v.string(),
    name: v.string(),
    signerKeyHex: v.string(),
    signedEntryB64: v.string(),
    maxTime: v.number(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SubmitSignedBackupResult> => {
    const now = args.now ?? Date.now()
    const { deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupChainConfig()
    const result = await submitSignedBackupCall(deps, {
      spec: {
        kind: 'backup_add',
        account: args.account,
        verifierContractId,
        name: args.name,
        signerKeyHex: args.signerKeyHex,
      },
      signedEntryB64: args.signedEntryB64,
      maxTime: args.maxTime,
      onBeforeSend: async ({ txHash }) => {
        const freshReading = await readRules(ask, args.account)
        await ctx.runMutation(
          internal.passkeyBackupStore.claimBackupAddSubmit,
          {
            opId: args.opId,
            userId: args.userId,
            sessionId: args.sessionId,
            signedEntryB64: args.signedEntryB64,
            txHash,
            verifierContractId,
            expectedWasmHash,
            reading: freshReading,
            now,
          }
        )
      },
    })
    if (!result.ok && result.stage === 'cap') {
      await ctx.runMutation(
        internal.passkeyBackupStore.recordBackupFeeRefusal,
        {
          kind: 'backup_add',
          estimatedFeeStroops: result.estimatedFeeStroops ?? '0',
          now,
        }
      )
      await ctx.runMutation(
        internal.passkeyBackupStore.cancelPreparedBackupOp,
        {
          opId: args.opId,
          userId: args.userId,
          sessionId: args.sessionId,
          now,
        }
      )
    }
    return result
  },
})

/**
 * Simulates a signed `backup_remove` or `backup_expire` call with its real
 * signature, checks the recovery cap BEFORE calling `claimBackupRemovalSubmit`,
 * and cancels cleanly without closing intake if the fee exceeds the cap.
 */
export const submitSignedBackupRemoval = internalAction({
  args: {
    opId: v.id('passkeyBackupOps'),
    userId: v.id('users'),
    sessionId: v.id('authSessions'),
    kind: v.union(v.literal('backup_remove'), v.literal('backup_expire')),
    account: v.string(),
    targetRuleId: v.number(),
    targetValidUntil: v.optional(v.number()),
    signedEntryB64: v.string(),
    maxTime: v.number(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<SubmitSignedBackupResult> => {
    const now = args.now ?? Date.now()
    const { deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupChainConfig()
    const spec =
      args.kind === 'backup_expire'
        ? {
            kind: 'backup_expire' as const,
            account: args.account,
            targetRuleId: args.targetRuleId,
            targetValidUntil: args.targetValidUntil!,
          }
        : {
            kind: 'backup_remove' as const,
            account: args.account,
            targetRuleId: args.targetRuleId,
          }
    const result = await submitSignedBackupCall(deps, {
      spec,
      signedEntryB64: args.signedEntryB64,
      maxTime: args.maxTime,
      onBeforeSend: async ({ txHash }) => {
        const freshReading = await readRules(ask, args.account)
        await ctx.runMutation(
          internal.passkeyBackupStore.claimBackupRemovalSubmit,
          {
            opId: args.opId,
            userId: args.userId,
            sessionId: args.sessionId,
            signedEntryB64: args.signedEntryB64,
            txHash,
            verifierContractId,
            expectedWasmHash,
            reading: freshReading,
            now,
          }
        )
      },
    })
    if (!result.ok && result.stage === 'cap') {
      await ctx.runMutation(
        internal.passkeyBackupStore.recordBackupFeeRefusal,
        {
          kind: args.kind,
          estimatedFeeStroops: result.estimatedFeeStroops ?? '0',
          now,
        }
      )
      await ctx.runMutation(
        internal.passkeyBackupStore.cancelPreparedBackupOp,
        {
          opId: args.opId,
          userId: args.userId,
          sessionId: args.sessionId,
          now,
        }
      )
    }
    return result
  },
})
