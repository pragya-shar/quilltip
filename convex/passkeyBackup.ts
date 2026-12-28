'use node'
/**
 * Internal Convex actions for backup passkey fee estimation, sponsored rule
 * submission, post-add and page-open 90-day rent payment, self-scheduled
 * follow-up/reconciliation, drift reconciliation, and the daily rent & alert
 * job scheduled from `counts.startSnapshot`.
 *
 * All exports are `internalAction`; nothing public is exposed while
 * `PASSKEY_BACKUP` remains off.
 *
 * Read/reconcile actions use `loadBackupReadConfig()` (requiring neither
 * `SPONSOR_SECRET` nor `SPONSOR_ENABLED`), so reading, booking, and reopening
 * past signature expiry always keep working even while sponsoring is off or
 * `SPONSOR_SEND_STOP=true`.
 */
import { Keypair, StrKey, rpc, xdr } from '@stellar/stellar-sdk'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction, type ActionCtx } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import {
  claimBackupRentWhenLineFree,
  estimateBackupAddFees as runEstimateAddFees,
  estimateBackupRemovalFee as runEstimateRemovalFee,
  followUpDelayMs,
  freshBackupEnvelopeMaxTime,
  isSurvivorUsableForLedger,
  payBackupRent,
  probeBackupTxHashes,
  readRentLives,
  readSponsorBalanceStroops,
  readTabNextKeyIdAfterLedger,
  resendSignedBackupCall,
  runDailyBackupRentRenewal,
  sendInBackupSponsorLine,
  submitSignedBackupCall,
  type BackupActionDeps,
  type BackupActionServer,
  type DailyRentAccountContext,
  type DailyRentDueItem,
  type DailyRentRenewalSummary,
  type SubmitSignedBackupResult,
} from './lib/passkey/backupActions'
import {
  BACKUP_RENT_EXTEND_TO_LEDGERS,
  BACKUP_RENT_MAX_FEE_STROOPS,
  backupRentKeys,
  needsBackupRentRenewal,
} from './lib/passkey/backupRent'
import {
  BACKUP_ADD_MAX_FEE_STROOPS,
  BACKUP_RECOVERY_MAX_FEE_STROOPS,
  backupError,
  type BackupInvocationSpec,
} from './lib/passkey/backupSponsor'
import {
  classifyRules,
  readRules,
  signerKeyHexFor,
  type AskLedgerEntries,
} from './lib/passkey/rules'
import { backupAddEnabledFor } from './lib/passkey/backupCut'
import { sponsorEnabled, sponsorSendingStopped } from './lib/sponsor/policy'
import { backupAsk } from './lib/sponsor/turns'

const FOLLOW_UP_TAB_NEXT_LEDGER_MS = 6_000
/** `NOT_FOUND` says nothing about an envelope until its ledger can have closed. */
const FOLLOW_UP_RESEND_AFTER_MS = 12_000
const FOLLOW_UP_MAX_ATTEMPTS = 288 // ~24 h; daily job is the net below it.

type BackupReadConfig = {
  server: BackupActionServer
  passphrase: string
  tabContractId: string | null
  verifierContractId: string
  expectedWasmHash: string
  ask: AskLedgerEntries
}

type BackupSigningConfig = BackupReadConfig & {
  sponsor: Keypair
  deps: BackupActionDeps
}

function loadBackupReadConfig(): BackupReadConfig {
  const env = readChainEnv()
  const verifierContractId = process.env.SPONSOR_ACCOUNT_VERIFIER?.trim() ?? ''
  const expectedWasmHash =
    process.env.SPONSOR_ACCOUNT_WASM_HASH?.trim().toLowerCase() ?? ''
  if (!StrKey.isValidContract(verifierContractId)) {
    throw new Error('SPONSOR_ACCOUNT_VERIFIER is not a valid contract.')
  }
  if (!/^[0-9a-f]{64}$/.test(expectedWasmHash)) {
    throw new Error('SPONSOR_ACCOUNT_WASM_HASH is not a valid 64-hex hash.')
  }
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
    passphrase: env.passphrase,
    tabContractId: env.tabContractId,
    verifierContractId,
    expectedWasmHash,
    ask,
  }
}

function loadBackupSigningConfig(opts?: {
  allowRecoveryWhileDisabled?: boolean
}): BackupSigningConfig {
  if (sponsorSendingStopped()) {
    throw new Error('SPONSOR_SENDING_STOPPED')
  }
  if (!opts?.allowRecoveryWhileDisabled && !sponsorEnabled()) {
    throw new Error('SPONSOR_DISABLED')
  }
  const readCfg = loadBackupReadConfig()
  const secret = process.env.SPONSOR_SECRET?.trim() ?? ''
  if (!secret) throw new Error('SPONSOR_SECRET is not set.')
  const sponsor = Keypair.fromSecret(secret)
  return {
    ...readCfg,
    sponsor,
    deps: { server: readCfg.server, passphrase: readCfg.passphrase, sponsor },
  }
}

function buildSpecForOp(input: {
  op: {
    kind: 'backup_add' | 'backup_remove' | 'backup_expire' | 'backup_rent'
    account: string
    targetRuleId?: number
    targetValidUntil?: number
  }
  verifierContractId: string
  enrollmentCandidate: {
    credentialId: string
    publicKeyRaw: string
    label: string
  } | null
}): BackupInvocationSpec | null {
  if (input.op.kind === 'backup_add') {
    const c = input.enrollmentCandidate
    if (!c) return null
    const keyHex = signerKeyHexFor(c.publicKeyRaw, c.credentialId)
    if (!keyHex) return null
    return {
      kind: 'backup_add',
      account: input.op.account,
      verifierContractId: input.verifierContractId,
      name: c.label,
      signerKeyHex: keyHex,
    }
  }
  if (
    input.op.kind === 'backup_remove' &&
    input.op.targetRuleId !== undefined
  ) {
    return {
      kind: 'backup_remove',
      account: input.op.account,
      targetRuleId: input.op.targetRuleId,
    }
  }
  if (
    input.op.kind === 'backup_expire' &&
    input.op.targetRuleId !== undefined &&
    input.op.targetValidUntil !== undefined
  ) {
    return {
      kind: 'backup_expire',
      account: input.op.account,
      targetRuleId: input.op.targetRuleId,
      targetValidUntil: input.op.targetValidUntil,
    }
  }
  return null
}

async function releaseRentTurn(
  ctx: ActionCtx,
  userId: Id<'users'>
): Promise<void> {
  await ctx
    .runMutation(internal.passkeyBackupStore.releaseBackupRentTurn, { userId })
    .catch(() => undefined)
}

async function waitForFreeRentExtraTurn(
  ctx: ActionCtx,
  userId: Id<'users'>
): Promise<boolean> {
  const res = await claimBackupRentWhenLineFree({
    tryClaim: async () => {
      const ok = await ctx.runMutation(
        internal.passkeyBackupStore.takeFreeBackupRentTurn,
        { userId }
      )
      if (!ok) {
        backupError(
          'BACKUP_RENT_LINE_BUSY',
          'The sponsor sending line is busy; rent payment will try again later.'
        )
      }
      return true
    },
    canContinue: () => sponsorEnabled() && !sponsorSendingStopped(),
  })
  return res.claimed
}

function sameSignedApproval(
  op: {
    preparedEntryB64: string
    preparedNonce: string
    signatureExpirationLedger: number
  },
  signedEntryB64: string
): boolean {
  try {
    const prepared = xdr.SorobanAuthorizationEntry.fromXDR(
      op.preparedEntryB64,
      'base64'
    )
    const signed = xdr.SorobanAuthorizationEntry.fromXDR(
      signedEntryB64,
      'base64'
    )
    if (
      prepared.rootInvocation.toXDR('base64') !==
      signed.rootInvocation.toXDR('base64')
    ) {
      return false
    }
    if (
      prepared.credentials.type !== 'sorobanCredentialsAddress' ||
      signed.credentials.type !== 'sorobanCredentialsAddress'
    ) {
      return false
    }
    const prepAddr = prepared.credentials.value
    const addr = signed.credentials.value
    const sig = addr.signature as unknown as { type?: string }
    return (
      prepAddr.address.toXDR('base64') === addr.address.toXDR('base64') &&
      String(addr.nonce) === op.preparedNonce &&
      Number(addr.signatureExpirationLedger) === op.signatureExpirationLedger &&
      sig.type === 'scvMap'
    )
  } catch {
    return false
  }
}

/**
 * Answers a duplicate press (including a second passkey tap producing a fresh
 * signature for the same prepared call, address, nonce, and expiry) on an
 * already-claimed (`queued`, `submitted`, or `landed`) backup operation with
 * the row's current state rather than reporting `BACKUP_BAD_STATE`.
 */
function existingApprovalResult(
  op: {
    kind: 'backup_add' | 'backup_remove' | 'backup_expire' | 'backup_rent'
    userId: Id<'users'>
    approverSessionId: Id<'authSessions'>
    account: string
    status: string
    signedEntryB64?: string
    preparedEntryB64: string
    preparedNonce: string
    signatureExpirationLedger: number
    waitingForOpId?: Id<'passkeyBackupOps'>
    txHash?: string
    landedLedger?: number
    actualFeeStroops?: string
    maxFeeStroops: string
  },
  args: {
    kind: 'backup_add' | 'backup_remove' | 'backup_expire'
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
    account: string
    signedEntryB64: string
  }
): SubmitSignedBackupResult | null {
  if (
    op.kind !== args.kind ||
    op.userId !== args.userId ||
    op.approverSessionId !== args.sessionId ||
    op.account !== args.account
  ) {
    return null
  }
  if (!sameSignedApproval(op, args.signedEntryB64)) {
    return null
  }
  if (op.status === 'queued') {
    return {
      ok: false,
      stage: 'pending',
      queued: true,
      code: op.waitingForOpId
        ? 'BACKUP_QUEUED_AFTER_TAKEOVER'
        : 'BACKUP_WAITING_TURN',
      feeStroops: '0',
    }
  }
  if (op.status === 'submitted') {
    return {
      ok: false,
      stage: 'pending',
      code: 'BACKUP_TX_PENDING',
      ...(op.txHash ? { txHash: op.txHash } : {}),
      feeStroops: '0',
    }
  }
  if (op.status === 'landed') {
    return {
      ok: true,
      txHash: op.txHash ?? '',
      ledger: op.landedLedger ?? 0,
      feeStroops: op.actualFeeStroops ?? '0',
      maxFeeStroops: op.maxFeeStroops,
    }
  }
  return null
}

async function readExistingApprovalResult(
  ctx: ActionCtx,
  args: {
    opId: Id<'passkeyBackupOps'>
    kind: 'backup_add' | 'backup_remove' | 'backup_expire'
    userId: Id<'users'>
    sessionId: Id<'authSessions'>
    account: string
    signedEntryB64: string
  }
): Promise<SubmitSignedBackupResult | null> {
  const latest = await ctx.runQuery(
    internal.passkeyBackupStore.getBackupOpForFollowUp,
    { opId: args.opId }
  )
  return latest ? existingApprovalResult(latest.op, args) : null
}

/**
 * Daily renewal and alert action scheduled by `counts.startSnapshot` only when
 * at least one living-backup rent row or open recovery exists.
 *
 * Always learns `currentLedger` via read-only config and records operator
 * alerts (`recovery_over_24h` and, when sponsoring is off,
 * `rent_under_14d_switch_off`), plus schedules follow-ups for any stranded
 * submitted recovery ops. Pays rent only when `SPONSOR_ENABLED=true` and
 * `SPONSOR_SEND_STOP` is not `true`.
 */
export const renewDueBackupRent = internalAction({
  args: {
    limit: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<DailyRentRenewalSummary> => {
    const now = args.now ?? Date.now()
    const readCfg = loadBackupReadConfig()
    const currentLedger = (await readCfg.server.getLatestLedger()).sequence
    const alerts = await ctx.runMutation(
      internal.passkeyBackupStore.recordDailyBackupAlerts,
      { currentLedger, now }
    )
    for (const opId of alerts.openSubmittedOpIds) {
      await ctx.scheduler.runAfter(0, internal.passkeyBackup.followUpBackupOp, {
        opId,
      })
    }
    for (const userId of alerts.driftUserIds) {
      await ctx.scheduler.runAfter(
        0,
        internal.passkeyBackup.reconcileDriftAction,
        { userId }
      )
    }

    if (!sponsorEnabled()) {
      return {
        currentLedger,
        checked: 0,
        paid: 0,
        alreadyPaid: 0,
        skippedInProgress: 0,
        poolExhausted: false,
        failed: 0,
      }
    }

    const { server, sponsor, deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupSigningConfig()
    return runDailyBackupRentRenewal<Id<'users'>>({
      now,
      limit: args.limit,
      verifierContractId,
      expectedWasmHash,
      getLatestLedger: async () => currentLedger,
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
      claim: async (c): Promise<unknown> => {
        const claimed = await claimBackupRentWhenLineFree({
          tryClaim: async () => {
            const sponsorBalanceStroops = await readSponsorBalanceStroops(
              server,
              sponsor.publicKey()
            )
            return ctx.runMutation(
              internal.passkeyBackupStore.claimBackupRentPayment,
              { ...c, sponsorBalanceStroops }
            )
          },
          canContinue: () => sponsorEnabled() && !sponsorSendingStopped(),
        })
        if (!claimed.claimed) {
          backupError(
            'BACKUP_RENT_LINE_BUSY',
            'The sponsor sending line is busy; rent payment will try again later.'
          )
        }
        return claimed.value
      },
      pay: async (p) => {
        const userId = p.userId
        let keepRentTurn = false
        try {
          const paid = await payBackupRent(deps, {
            ...p,
            ...(userId
              ? {
                  onBeforeExtraTx: () => waitForFreeRentExtraTurn(ctx, userId),
                  onAfterTx: () => releaseRentTurn(ctx, userId),
                }
              : {}),
          })
          if (!paid.ok && paid.stage === 'pending') {
            keepRentTurn = true
          }
          return paid
        } finally {
          if (userId && !keepRentTurn) {
            await releaseRentTurn(ctx, userId)
          }
        }
      },
      recordResult: async (r): Promise<unknown> =>
        ctx.runMutation(internal.passkeyBackupStore.recordBackupRentResult, r),
    })
  },
})

/**
 * Read-only ledger snapshot of a passkey account's `ContextRule` set, using
 * `loadBackupReadConfig()` (needs neither `SPONSOR_ENABLED` nor
 * `SPONSOR_SECRET`). Optionally reads the sponsor account's XLM balance when
 * requested and configured.
 */
export const readAccountRulesAction = internalAction({
  args: {
    account: v.string(),
    includeSponsorBalance: v.optional(v.boolean()),
  },
  handler: async (
    _ctx,
    args
  ): Promise<{
    reading: Awaited<ReturnType<typeof readRules>>
    verifierContractId: string
    expectedWasmHash: string
    sponsorBalanceStroops?: string
  }> => {
    const { server, verifierContractId, expectedWasmHash, ask } =
      loadBackupReadConfig()
    const reading = await readRules(ask, args.account)
    let sponsorBalanceStroops: string | undefined
    if (args.includeSponsorBalance) {
      const secret = process.env.SPONSOR_SECRET?.trim() ?? ''
      if (secret) {
        const sponsor = Keypair.fromSecret(secret)
        sponsorBalanceStroops = await readSponsorBalanceStroops(
          server,
          sponsor.publicKey()
        )
      }
    }
    return {
      reading,
      verifierContractId,
      expectedWasmHash,
      ...(sponsorBalanceStroops !== undefined ? { sponsorBalanceStroops } : {}),
    }
  },
})

/**
 * Pre-passkey fee estimates (add, 90-day rent, removal) for enrollment.
 * Reads the account's current active rules first so accounts whose original
 * rule 0 was removed in a past recovery probe an actual living rule id.
 */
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
        sponsorBalanceStroops: string
        removalProbeRuleId: number
      }
    | { ok: false; code: string; detail: string }
  > => {
    if (sponsorSendingStopped()) {
      return {
        ok: false as const,
        code: 'SPONSOR_SENDING_STOPPED',
        detail: 'All sponsored sending is stopped.',
      }
    }
    if (!sponsorEnabled()) {
      return {
        ok: false as const,
        code: 'SPONSOR_DISABLED',
        detail: 'The fee sponsor is off.',
      }
    }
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
    const { server, sponsor, deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupSigningConfig()
    const reading = await readRules(ask, accountCtx.account)
    if (reading.state !== 'complete') {
      return {
        ok: false as const,
        code: 'RULES_INCOMPLETE_OR_ARCHIVED',
        detail: 'Could not read every rule of this account on the network.',
      }
    }
    const classification = classifyRules(reading, {
      expectedWasmHash: accountCtx.wasmHash || expectedWasmHash,
      verifierContractId,
      knownSigners: accountCtx.knownSigners,
    })
    const activeRule =
      classification.healthy[0]?.rule ??
      reading.rules.find(
        (r) => r.validUntil === null || r.validUntil >= reading.ledger
      )
    if (!activeRule) {
      return {
        ok: false as const,
        code: 'BACKUP_SIM_FAILED',
        detail: 'No active rule found on account for fee estimation.',
      }
    }
    const [est, sponsorBalanceStroops] = await Promise.all([
      runEstimateAddFees(deps, {
        account: accountCtx.account,
        verifierContractId,
        removalProbeRuleId: activeRule.id,
      }),
      readSponsorBalanceStroops(server, sponsor.publicKey()),
    ])
    if (!est.ok) return est
    return {
      ...est,
      sponsorBalanceStroops,
      removalProbeRuleId: activeRule.id,
    }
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
    | {
        ok: true
        estimatedFeeStroops: string
        unsignedFeeStroops: string
        sponsorBalanceStroops: string
      }
    | { ok: false; code: string; detail: string }
  > => {
    if (sponsorSendingStopped()) {
      return {
        ok: false as const,
        code: 'SPONSOR_SENDING_STOPPED',
        detail: 'All sponsored sending is stopped.',
      }
    }
    const [accountCtx, state] = await Promise.all([
      ctx.runQuery(internal.passkeyBackupStore.rentAccountContext, {
        userId: args.userId,
      }),
      ctx.runQuery(internal.passkeyBackupStore.guardState, {
        userId: args.userId,
      }),
    ])
    if (!accountCtx) {
      return {
        ok: false as const,
        code: 'BACKUP_NO_ACCOUNT',
        detail: 'Account is not deployed.',
      }
    }
    const allowRecoveryWhileDisabled = Boolean(
      state?.guard?.intakeState === 'closed_recovery' &&
      state.guard.landedRemovalsInRecovery > 0 &&
      state.guard.recoveryRuleReserves?.some(
        (e) => e.ruleId === args.targetRuleId
      )
    )
    if (!allowRecoveryWhileDisabled && !sponsorEnabled()) {
      return {
        ok: false as const,
        code: 'SPONSOR_DISABLED',
        detail: 'The fee sponsor is off.',
      }
    }
    const { server, sponsor, deps } = loadBackupSigningConfig({
      allowRecoveryWhileDisabled,
    })
    if (args.kind === 'backup_expire') {
      if (args.targetValidUntil === undefined) {
        return {
          ok: false as const,
          code: 'BACKUP_INVALID_RULE',
          detail: 'targetValidUntil is required for backup_expire.',
        }
      }
      const [est, sponsorBalanceStroops] = await Promise.all([
        runEstimateRemovalFee(deps, {
          kind: 'backup_expire',
          account: accountCtx.account,
          targetRuleId: args.targetRuleId,
          targetValidUntil: args.targetValidUntil,
        }),
        readSponsorBalanceStroops(server, sponsor.publicKey()),
      ])
      if (!est.ok) return est
      return { ...est, sponsorBalanceStroops }
    }
    const [est, sponsorBalanceStroops] = await Promise.all([
      runEstimateRemovalFee(deps, {
        kind: 'backup_remove',
        account: accountCtx.account,
        targetRuleId: args.targetRuleId,
      }),
      readSponsorBalanceStroops(server, sponsor.publicKey()),
    ])
    if (!est.ok) return est
    return { ...est, sponsorBalanceStroops }
  },
})

/**
 * Pays 90-day rent ahead for one account after a backup passkey add lands.
 * Computes the 5 persistent entries server-side from a fresh complete reading
 * and checks entry end dates before paying so a duplicate call never pays twice.
 */
export const payPostAddBackupRent = internalAction({
  args: {
    userId: v.id('users'),
    now: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args
  ): Promise<
    | { ok: true; txHash?: string; alreadyPaid?: boolean }
    | { ok: false; code: string }
  > => {
    if (sponsorSendingStopped()) {
      return { ok: false as const, code: 'SPONSOR_SENDING_STOPPED' }
    }
    if (!sponsorEnabled()) {
      return { ok: false as const, code: 'SPONSOR_DISABLED' }
    }
    const now = args.now ?? Date.now()
    const accountCtx: DailyRentAccountContext | null = await ctx.runQuery(
      internal.passkeyBackupStore.rentAccountContext,
      { userId: args.userId }
    )
    if (!accountCtx) {
      return { ok: false as const, code: 'BACKUP_NO_ACCOUNT' }
    }
    const { server, sponsor, deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupSigningConfig()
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
          claimed: false,
          now,
        }
      )
      return { ok: false as const, code: 'RENT_INCOMPLETE_KEYS' }
    }

    const lives = await readRentLives(server, keysRes.keys)
    const allLive =
      lives.entries.length === keysRes.keys.length &&
      lives.minLiveUntilLedger !== null &&
      lives.entries.every((e) => !e.archived && e.liveUntilLedgerSeq !== null)
    if (
      allLive &&
      !needsBackupRentRenewal(lives.minLiveUntilLedger, lives.latestLedger)
    ) {
      await ctx.runMutation(
        internal.passkeyBackupStore.recordBackupRentResult,
        {
          userId: args.userId,
          ok: true,
          minLiveUntilLedger: lives.minLiveUntilLedger!,
          verifiedAtLedger: lives.latestLedger,
          coveredEntries: lives.entries.length,
          now,
        }
      )
      return { ok: true as const, alreadyPaid: true }
    }

    const claimed = await claimBackupRentWhenLineFree({
      tryClaim: async () => {
        const sponsorBalanceStroops = await readSponsorBalanceStroops(
          server,
          sponsor.publicKey()
        )
        return ctx.runMutation(
          internal.passkeyBackupStore.claimBackupRentPayment,
          {
            userId: args.userId,
            sponsorBalanceStroops,
            now,
          }
        )
      },
      canContinue: () => sponsorEnabled() && !sponsorSendingStopped(),
    })
    if (!claimed.claimed) {
      return { ok: false as const, code: 'BACKUP_RENT_LINE_BUSY' }
    }
    let keepRentTurn = false
    try {
      const paid = await payBackupRent(deps, {
        keys: keysRes.keys,
        extendTo: BACKUP_RENT_EXTEND_TO_LEDGERS,
        maxFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS,
        opId: `rent:${String(args.userId)}`,
        onBeforeExtraTx: () => waitForFreeRentExtraTurn(ctx, args.userId),
        onAfterTx: () => releaseRentTurn(ctx, args.userId),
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
      if (paid.stage === 'pending') {
        keepRentTurn = true
        return { ok: false as const, code: paid.code }
      }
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
      return { ok: false as const, code: paid.code }
    } finally {
      if (!keepRentTurn) {
        await releaseRentTurn(ctx, args.userId)
      }
    }
  },
})

/**
 * Page-open rent renewal for one account (covers both 2-key 5-entry accounts
 * and 1-key 3-entry accounts after a recovery) when fewer than 45 days remain
 * and `SPONSOR_ENABLED=true`.
 */
export const renewAccountBackupRentIfDue = internalAction({
  args: {
    userId: v.id('users'),
    now: v.optional(v.number()),
  },
  handler: async (
    ctx,
    args
  ): Promise<{
    state:
      | 'sponsor_off'
      | 'no_account'
      | 'not_due'
      | 'later'
      | 'in_progress'
      | 'paid'
      | 'failed'
    txHash?: string
    code?: string
  }> => {
    if (!sponsorEnabled()) {
      return {
        state: 'sponsor_off' as const,
        code: sponsorSendingStopped()
          ? 'SPONSOR_SENDING_STOPPED'
          : 'SPONSOR_DISABLED',
      }
    }
    const now = args.now ?? Date.now()
    const accountCtx = await ctx.runQuery(
      internal.passkeyBackupStore.rentAccountContext,
      { userId: args.userId }
    )
    if (!accountCtx || accountCtx.knownSigners.length === 0) {
      return { state: 'no_account' as const }
    }
    const { server, sponsor, deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupSigningConfig()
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
      return {
        state: 'failed' as const,
        code: keysRes.ok ? 'RENT_INCOMPLETE_KEYS' : `RENT_${keysRes.reason}`,
      }
    }
    const lives = await readRentLives(server, keysRes.keys)
    const allLive =
      lives.entries.length === keysRes.keys.length &&
      lives.minLiveUntilLedger !== null &&
      lives.entries.every((e) => !e.archived && e.liveUntilLedgerSeq !== null)
    if (
      allLive &&
      !needsBackupRentRenewal(lives.minLiveUntilLedger, lives.latestLedger)
    ) {
      if (accountCtx.rentRow) {
        await ctx.runMutation(
          internal.passkeyBackupStore.recordBackupRentResult,
          {
            userId: args.userId,
            ok: true,
            minLiveUntilLedger: lives.minLiveUntilLedger!,
            verifiedAtLedger: lives.latestLedger,
            coveredEntries: lives.entries.length,
            now,
          }
        )
      }
      return { state: 'not_due' as const }
    }
    try {
      const claimed = await claimBackupRentWhenLineFree({
        tryClaim: async () => {
          const sponsorBalanceStroops = await readSponsorBalanceStroops(
            server,
            sponsor.publicKey()
          )
          return ctx.runMutation(
            internal.passkeyBackupStore.claimBackupRentPayment,
            {
              userId: args.userId,
              sponsorBalanceStroops,
              now,
            }
          )
        },
        canContinue: () => sponsorEnabled() && !sponsorSendingStopped(),
      })
      if (!claimed.claimed) {
        return { state: 'later' as const, code: 'BACKUP_RENT_LINE_BUSY' }
      }
    } catch (err) {
      const code =
        typeof (err as { data?: { code?: unknown } })?.data?.code === 'string'
          ? String((err as { data: { code: string } }).data.code)
          : 'BACKUP_RENT_CLAIM_FAILED'
      if (code === 'BACKUP_RENT_IN_PROGRESS') {
        return { state: 'in_progress' as const, code }
      }
      return { state: 'failed' as const, code }
    }
    let keepRentTurn = false
    try {
      const paid = await payBackupRent(deps, {
        keys: keysRes.keys,
        extendTo: BACKUP_RENT_EXTEND_TO_LEDGERS,
        maxFeeStroops: BACKUP_RENT_MAX_FEE_STROOPS,
        opId: `rent:${String(args.userId)}`,
        onBeforeExtraTx: () => waitForFreeRentExtraTurn(ctx, args.userId),
        onAfterTx: () => releaseRentTurn(ctx, args.userId),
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
        return { state: 'paid' as const, txHash: paid.txHash }
      }
      if (paid.stage === 'pending') {
        keepRentTurn = true
        return { state: 'in_progress' as const, code: paid.code }
      }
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
      return { state: 'failed' as const, code: paid.code }
    } finally {
      if (!keepRentTurn) {
        await releaseRentTurn(ctx, args.userId)
      }
    }
  },
})

/**
 * Simulates a signed `backup_add` call with its real signature, checks the
 * add cap and sponsor balance floor, claims submission only after the cap
 * holds, submits to RPC, and immediately reconciles if confirmed so post-add
 * 90-day rent payment starts automatically.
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
    const opCtx = await ctx.runQuery(
      internal.passkeyBackupStore.getBackupOpForFollowUp,
      { opId: args.opId }
    )
    if (opCtx) {
      const existing = existingApprovalResult(opCtx.op, {
        kind: 'backup_add',
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      })
      if (existing) return existing
    }
    if (!backupAddEnabledFor(args.account)) {
      return {
        ok: false,
        stage: 'claim',
        code: 'BACKUP_OFF',
        detail: 'Adding a backup passkey is not enabled.',
        feeStroops: '0',
      }
    }
    if (sponsorSendingStopped()) {
      return {
        ok: false,
        stage: 'claim',
        code: 'SPONSOR_SENDING_STOPPED',
        detail: 'All sponsored sending is stopped.',
        feeStroops: '0',
      }
    }
    if (!sponsorEnabled()) {
      return {
        ok: false,
        stage: 'claim',
        code: 'SPONSOR_DISABLED',
        detail: 'The fee sponsor is off.',
        feeStroops: '0',
      }
    }
    if (!opCtx) {
      return {
        ok: false,
        stage: 'claim',
        code: 'BACKUP_BAD_STATE',
        detail: 'Prepared add operation not found.',
        feeStroops: '0',
      }
    }
    const { server, sponsor, deps, verifierContractId, expectedWasmHash, ask } =
      loadBackupSigningConfig()
    const spec: BackupInvocationSpec = {
      kind: 'backup_add',
      account: args.account,
      verifierContractId,
      name: args.name,
      signerKeyHex: args.signerKeyHex,
    }
    const turnRef = backupAsk(opCtx.op).ref
    let activeTurn: number | undefined
    let keepTurnAfterReturn = false
    let claimCommitted = false
    let claimedReadingLedger = 0
    let currentSendCount = 0
    try {
      const result = await sendInBackupSponsorLine({
        opId: String(args.opId),
        priority: 'normal',
        firstSend: () =>
          submitSignedBackupCall(deps, {
            spec,
            signedEntryB64: args.signedEntryB64,
            maxTime: args.maxTime,
            onClaimTurn: async () => {
              const [freshReading, sponsorBalanceStroops] = await Promise.all([
                readRules(ask, args.account),
                readSponsorBalanceStroops(server, sponsor.publicKey()),
              ])
              const claimed = await ctx.runMutation(
                internal.passkeyBackupStore.claimBackupAddSubmit,
                {
                  opId: args.opId,
                  userId: args.userId,
                  sessionId: args.sessionId,
                  signedEntryB64: args.signedEntryB64,
                  verifierContractId,
                  expectedWasmHash,
                  reading: freshReading,
                  sponsorBalanceStroops,
                  now,
                }
              )
              claimCommitted = true
              if (freshReading.state === 'complete') {
                claimedReadingLedger = freshReading.ledger
              }
              if (claimed.queued) {
                return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
              }
              activeTurn = claimed.held
            },
            onBeforeSend: async ({ txHash }) => {
              const marked = await ctx.runMutation(
                internal.passkeyBackupStore.markQueuedBackupOpSubmitted,
                {
                  opId: args.opId,
                  txHash,
                  readingLedger: claimedReadingLedger,
                  now: Date.now(),
                }
              )
              if (!marked.turn) {
                return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
              }
              activeTurn = marked.held
              currentSendCount = 1
            },
          }),
        canRetry: async () => {
          if (sponsorSendingStopped() || !sponsorEnabled()) {
            return { ok: false as const }
          }
          const currentLedger = (await server.getLatestLedger()).sequence
          return currentLedger < opCtx.op.signatureExpirationLedger
            ? { ok: true as const, readingLedger: currentLedger }
            : { ok: false as const }
        },
        resendSameApproval: (previousTxHash, readingLedger) =>
          resendSignedBackupCall(deps, {
            spec,
            signedEntryB64: args.signedEntryB64,
            maxTime: freshBackupEnvelopeMaxTime({
              kind: 'backup_add',
              signatureExpirationLedger: opCtx.op.signatureExpirationLedger,
              readingLedger,
              nowMs: Date.now(),
            }),
            maxFeeCapStroops: BACKUP_ADD_MAX_FEE_STROOPS,
            onBeforeResend: async ({ newTxHash }) => {
              const replaced = await ctx.runMutation(
                internal.passkeyBackupStore.replaceBackupOpTxHash,
                {
                  opId: args.opId,
                  expectedPreviousTxHash: previousTxHash,
                  expectedSendCount: currentSendCount,
                  newTxHash,
                  readingLedger,
                  now: Date.now(),
                }
              )
              if (!replaced.turn) {
                return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
              }
              activeTurn = replaced.held
              currentSendCount = replaced.sendCount
            },
          }),
      })
      if (result.ok || result.stage === 'failed') {
        try {
          const postReading = await readRules(ask, args.account)
          await ctx.runMutation(
            internal.passkeyBackupStore.reconcileBackupAdd,
            {
              opId: args.opId,
              verifierContractId,
              expectedWasmHash,
              reading: postReading,
              actualFeeStroops: result.feeStroops,
              now: Date.now(),
            }
          )
        } catch (err) {
          // Confirmed/failed send already has its network answer; follow-up
          // reconciles and books it if the immediate post-send read fails.
          console.warn('[passkeyBackup] POST_SEND_RECONCILE_DEFERRED', {
            kind: 'backup_add',
            opId: args.opId,
            detail: err instanceof Error ? err.message : String(err),
          })
        }
      } else if (result.stage === 'cap' && currentSendCount === 0) {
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
      } else if (result.stage === 'claim' || result.stage === 'simulate') {
        const existing = await readExistingApprovalResult(ctx, {
          opId: args.opId,
          kind: 'backup_add',
          userId: args.userId,
          sessionId: args.sessionId,
          account: args.account,
          signedEntryB64: args.signedEntryB64,
        })
        if (existing) return existing
      } else if (result.stage === 'pending' && !result.queued) {
        keepTurnAfterReturn = true
      }
      if (
        !result.ok &&
        currentSendCount > 0 &&
        result.stage !== 'failed' &&
        result.stage !== 'pending'
      ) {
        // Committed: follow-up continues with the operation even when this send
        // attempt was refused, stopped before retry, or hit a retry cap.
        return {
          ok: false,
          stage: 'pending',
          code: 'BACKUP_TX_PENDING',
          detail: result.code,
          ...(result.txHash ? { txHash: result.txHash } : {}),
          feeStroops: result.feeStroops,
        }
      }
      return result
    } catch (err) {
      if (claimCommitted) {
        return {
          ok: false,
          stage: 'pending',
          code:
            currentSendCount === 0
              ? 'BACKUP_WAITING_TURN'
              : 'BACKUP_TX_PENDING',
          ...(currentSendCount === 0 ? { queued: true } : {}),
          detail: err instanceof Error ? err.message : String(err),
          feeStroops: '0',
        }
      }
      const existing = await readExistingApprovalResult(ctx, {
        opId: args.opId,
        kind: 'backup_add',
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      }).catch(() => null)
      if (existing) return existing
      throw err
    } finally {
      if (activeTurn !== undefined && !keepTurnAfterReturn) {
        await ctx
          .runMutation(internal.sendTurns.leave, {
            ref: turnRef,
            turn: activeTurn,
          })
          .catch(() => undefined)
      }
    }
  },
})

/**
 * Simulates a signed `backup_remove` or `backup_expire` call with its real
 * signature, verifies the staying passkey is usable on the ledger right before
 * sending, checks the active cap (and raised-reserve rules in the store) BEFORE
 * claiming submission, handles immediate `NotQueued` resend on the same signed
 * approval, and reconciles on confirmation.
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
    const opCtx = await ctx.runQuery(
      internal.passkeyBackupStore.getBackupOpForFollowUp,
      { opId: args.opId }
    )
    if (opCtx) {
      const existing = existingApprovalResult(opCtx.op, {
        kind: args.kind,
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      })
      if (existing) return existing
    }
    if (sponsorSendingStopped()) {
      return {
        ok: false,
        stage: 'claim',
        code: 'SPONSOR_SENDING_STOPPED',
        detail: 'All sponsored sending is stopped.',
        feeStroops: '0',
      }
    }
    if (!opCtx) {
      return {
        ok: false,
        stage: 'claim',
        code: 'BACKUP_BAD_STATE',
        detail: 'Prepared removal operation not found.',
        feeStroops: '0',
      }
    }
    const isPreReservedContinuation = Boolean(
      opCtx.guard?.intakeState === 'closed_recovery' &&
      opCtx.guard.landedRemovalsInRecovery > 0 &&
      opCtx.guard.recoveryRuleReserves?.some(
        (e) => e.ruleId === args.targetRuleId
      )
    )
    if (!isPreReservedContinuation && !sponsorEnabled()) {
      return {
        ok: false,
        stage: 'claim',
        code: 'SPONSOR_DISABLED',
        detail: 'The fee sponsor is off.',
        feeStroops: '0',
      }
    }

    const {
      server,
      sponsor,
      deps,
      passphrase,
      tabContractId,
      verifierContractId,
      expectedWasmHash,
      ask,
    } = loadBackupSigningConfig({
      allowRecoveryWhileDisabled: isPreReservedContinuation,
    })

    // Right before each removal, verify the staying passkey is readable and
    // usable on the ledger past the approval's signatureExpirationLedger.
    const approver = opCtx.knownSigners.find(
      (s) => s.credentialId === opCtx.op.approverCredentialId
    )
    if (!approver) {
      return {
        ok: false,
        stage: 'claim',
        code: 'APPROVER_RULE_UNHEALTHY',
        detail: 'Staying passkey is not active.',
        feeStroops: '0',
      }
    }
    let preReading
    try {
      preReading = await readRules(ask, args.account)
    } catch {
      const existing = await readExistingApprovalResult(ctx, {
        opId: args.opId,
        kind: args.kind,
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      }).catch(() => null)
      if (existing) return existing
      return {
        ok: false,
        stage: 'claim',
        code: 'RULES_INCOMPLETE_OR_ARCHIVED',
        detail: 'Could not read account rules before removal.',
        feeStroops: '0',
      }
    }
    let usable
    try {
      usable = await isSurvivorUsableForLedger(server, {
        account: args.account,
        reading: preReading,
        expectedWasmHash: opCtx.wasmHash || expectedWasmHash,
        verifierContractId,
        approverCredentialId: approver.credentialId,
        approverPublicKeyRaw: approver.publicKeyRaw,
        approverRuleId: opCtx.op.approverRuleId,
        requiredLivePastLedger: opCtx.op.signatureExpirationLedger,
      })
    } catch (err) {
      const existing = await readExistingApprovalResult(ctx, {
        opId: args.opId,
        kind: args.kind,
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      }).catch(() => null)
      if (existing) return existing
      throw err
    }
    if (!usable.usable) {
      const existing = await readExistingApprovalResult(ctx, {
        opId: args.opId,
        kind: args.kind,
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      }).catch(() => null)
      if (existing) return existing
      return {
        ok: false,
        stage: 'claim',
        code: 'APPROVER_RULE_UNHEALTHY',
        detail: usable.reason,
        feeStroops: '0',
      }
    }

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
    const maxFeeCapStroops =
      !sponsorEnabled() && isPreReservedContinuation
        ? BigInt(opCtx.op.maxFeeStroops)
        : BACKUP_RECOVERY_MAX_FEE_STROOPS

    const turnRef = backupAsk(opCtx.op).ref
    let activeTurn: number | undefined
    let keepTurnAfterReturn = false
    let claimCommitted = false
    let claimedReadingLedger = 0
    let claimedMaxFee = maxFeeCapStroops
    let currentSendCount = 0
    try {
      const result = await sendInBackupSponsorLine({
        opId: String(args.opId),
        priority: 'recovery',
        firstSend: () =>
          submitSignedBackupCall(deps, {
            spec,
            signedEntryB64: args.signedEntryB64,
            maxTime: args.maxTime,
            maxFeeCapStroops,
            onClaimTurn: async ({ maxFeeStroops }) => {
              const [freshReading, sponsorBalanceStroops] = await Promise.all([
                readRules(ask, args.account),
                readSponsorBalanceStroops(server, sponsor.publicKey()),
              ])
              const claimed = await ctx.runMutation(
                internal.passkeyBackupStore.claimBackupRemovalSubmit,
                {
                  opId: args.opId,
                  userId: args.userId,
                  sessionId: args.sessionId,
                  signedEntryB64: args.signedEntryB64,
                  verifierContractId,
                  expectedWasmHash,
                  reading: freshReading,
                  submittedMaxFeeStroops: maxFeeStroops,
                  sponsorBalanceStroops,
                  now,
                }
              )
              claimCommitted = true
              claimedMaxFee = BigInt(claimed.maxFeeStroops)
              if (freshReading.state === 'complete') {
                claimedReadingLedger = freshReading.ledger
              }
              if (claimed.queued) {
                return {
                  sendNow: false,
                  code: claimed.waitingForOpId
                    ? 'BACKUP_QUEUED_AFTER_TAKEOVER'
                    : 'BACKUP_WAITING_TURN',
                }
              }
              activeTurn = claimed.held
            },
            onBeforeSend: async ({ txHash }) => {
              const marked = await ctx.runMutation(
                internal.passkeyBackupStore.markQueuedBackupRemovalSubmitted,
                {
                  opId: args.opId,
                  txHash,
                  readingLedger: claimedReadingLedger,
                  now: Date.now(),
                }
              )
              if (!marked.turn) {
                return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
              }
              activeTurn = marked.held
              currentSendCount = 1
            },
          }),
        canRetry: async () => {
          if (sponsorSendingStopped()) return { ok: false as const }
          const currentLedger = (await server.getLatestLedger()).sequence
          return currentLedger < opCtx.op.signatureExpirationLedger
            ? { ok: true as const, readingLedger: currentLedger }
            : { ok: false as const }
        },
        resendSameApproval: (previousTxHash, readingLedger) =>
          resendSignedBackupCall(deps, {
            spec,
            signedEntryB64: args.signedEntryB64,
            maxTime: freshBackupEnvelopeMaxTime({
              kind: opCtx.op.kind,
              signatureExpirationLedger: opCtx.op.signatureExpirationLedger,
              targetValidUntil: opCtx.op.targetValidUntil,
              readingLedger,
              nowMs: Date.now(),
            }),
            maxFeeCapStroops: claimedMaxFee,
            onBeforeResend: async ({ newTxHash }) => {
              const replaced = await ctx.runMutation(
                internal.passkeyBackupStore.replaceBackupOpTxHash,
                {
                  opId: args.opId,
                  expectedPreviousTxHash: previousTxHash,
                  expectedSendCount: currentSendCount,
                  newTxHash,
                  readingLedger,
                  now: Date.now(),
                }
              )
              if (!replaced.turn) {
                return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
              }
              activeTurn = replaced.held
              currentSendCount = replaced.sendCount
            },
          }),
      })

      if (result.ok || result.stage === 'failed') {
        try {
          const postReading = await readRules(ask, args.account)
          const rec = await ctx.runMutation(
            internal.passkeyBackupStore.reconcileBackupRemoval,
            {
              opId: args.opId,
              verifierContractId,
              expectedWasmHash,
              reading: postReading,
              actualFeeStroops: result.feeStroops,
              now: Date.now(),
            }
          )
          if (rec.state === 'awaiting_tab_cut_read' && tabContractId) {
            const tabRead = await readTabNextKeyIdAfterLedger(server, {
              tabContractId,
              passphrase,
              account: args.account,
              afterLedger: rec.afterLedger,
            })
            if (tabRead) {
              await ctx.runMutation(
                internal.passkeyBackupStore.reconcileBackupRemoval,
                {
                  opId: args.opId,
                  verifierContractId,
                  expectedWasmHash,
                  reading: postReading,
                  tabNextKeyId: tabRead,
                  now: Date.now(),
                }
              )
            }
          }
        } catch (err) {
          // Confirmed/failed send already has its network answer; follow-up
          // reconciles and books it if the immediate post-send read fails.
          console.warn('[passkeyBackup] POST_SEND_RECONCILE_DEFERRED', {
            kind: args.kind,
            opId: args.opId,
            detail: err instanceof Error ? err.message : String(err),
          })
        }
      } else if (result.stage === 'cap' && currentSendCount === 0) {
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
      } else if (result.stage === 'claim' || result.stage === 'simulate') {
        const existing = await readExistingApprovalResult(ctx, {
          opId: args.opId,
          kind: args.kind,
          userId: args.userId,
          sessionId: args.sessionId,
          account: args.account,
          signedEntryB64: args.signedEntryB64,
        })
        if (existing) return existing
      } else if (result.stage === 'pending' && !result.queued) {
        keepTurnAfterReturn = true
      }
      if (
        !result.ok &&
        currentSendCount > 0 &&
        result.stage !== 'failed' &&
        result.stage !== 'pending'
      ) {
        // Committed: follow-up continues with the operation even when this send
        // attempt was refused, stopped before retry, or hit a retry cap.
        return {
          ok: false,
          stage: 'pending',
          code: 'BACKUP_TX_PENDING',
          detail: result.code,
          ...(result.txHash ? { txHash: result.txHash } : {}),
          feeStroops: result.feeStroops,
        }
      }
      return result
    } catch (err) {
      if (claimCommitted) {
        return {
          ok: false,
          stage: 'pending',
          code:
            currentSendCount === 0
              ? 'BACKUP_WAITING_TURN'
              : 'BACKUP_TX_PENDING',
          ...(currentSendCount === 0 ? { queued: true } : {}),
          detail: err instanceof Error ? err.message : String(err),
          feeStroops: '0',
        }
      }
      const existing = await readExistingApprovalResult(ctx, {
        opId: args.opId,
        kind: args.kind,
        userId: args.userId,
        sessionId: args.sessionId,
        account: args.account,
        signedEntryB64: args.signedEntryB64,
      }).catch(() => null)
      if (existing) return existing
      throw err
    } finally {
      if (activeTurn !== undefined && !keepTurnAfterReturn) {
        await ctx
          .runMutation(internal.sendTurns.leave, {
            ref: turnRef,
            turn: activeTurn,
          })
          .catch(() => undefined)
      }
    }
  },
})

/**
 * Read-only reconciliation caller for a submitted `backup_add`. Needs neither
 * `SPONSOR_ENABLED` nor `SPONSOR_SECRET`.
 */
export const reconcileBackupAddAction = internalAction({
  args: {
    opId: v.id('passkeyBackupOps'),
    actualFeeStroops: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ state: string; ruleId?: number }> => {
    const now = args.now ?? Date.now()
    const opCtx = await ctx.runQuery(
      internal.passkeyBackupStore.getBackupOpForFollowUp,
      { opId: args.opId }
    )
    if (!opCtx || opCtx.op.kind !== 'backup_add') {
      return { state: 'noop' }
    }
    const { server, verifierContractId, expectedWasmHash, ask } =
      loadBackupReadConfig()
    const reading = await readRules(ask, opCtx.account)
    const txHashes =
      opCtx.op.txHashes && opCtx.op.txHashes.length > 0
        ? opCtx.op.txHashes
        : opCtx.op.txHash
          ? [opCtx.op.txHash]
          : []
    const probed =
      txHashes.length > 0
        ? await probeBackupTxHashes(server, {
            txHashes,
            preparedLedger: opCtx.op.preparedLedger,
            signatureExpirationLedger: opCtx.op.signatureExpirationLedger,
          })
        : {
            observedFeeStroops: null,
            observedFeeTxHashes: [],
            provenAbsentTxHashes: [],
            anyLanded: false,
          }
    const fee = args.actualFeeStroops ?? probed.observedFeeStroops ?? undefined
    return ctx.runMutation(internal.passkeyBackupStore.reconcileBackupAdd, {
      opId: args.opId,
      verifierContractId,
      expectedWasmHash,
      reading,
      ...(fee !== undefined ? { actualFeeStroops: fee } : {}),
      ...(args.actualFeeStroops === undefined
        ? { observedFeeTxHashes: probed.observedFeeTxHashes }
        : {}),
      provenAbsentTxHashes: probed.provenAbsentTxHashes,
      now,
    })
  },
})

/**
 * Read-only reconciliation caller for a submitted/landed `backup_remove` or
 * `backup_expire`. Needs neither `SPONSOR_ENABLED` nor `SPONSOR_SECRET`, and
 * fetches `Tab.account(reader).next_key_id` (0 when `None`) when ready to cut.
 */
export const reconcileBackupRemovalAction = internalAction({
  args: {
    opId: v.id('passkeyBackupOps'),
    actualFeeStroops: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ state: string; minKeyId?: number }> => {
    const now = args.now ?? Date.now()
    const opCtx = await ctx.runQuery(
      internal.passkeyBackupStore.getBackupOpForFollowUp,
      { opId: args.opId }
    )
    if (
      !opCtx ||
      (opCtx.op.kind !== 'backup_remove' && opCtx.op.kind !== 'backup_expire')
    ) {
      return { state: 'noop' }
    }
    const {
      server,
      passphrase,
      tabContractId,
      verifierContractId,
      expectedWasmHash,
      ask,
    } = loadBackupReadConfig()
    const reading = await readRules(ask, opCtx.account)
    const txHashes =
      opCtx.op.txHashes && opCtx.op.txHashes.length > 0
        ? opCtx.op.txHashes
        : opCtx.op.txHash
          ? [opCtx.op.txHash]
          : []
    const probed =
      txHashes.length > 0
        ? await probeBackupTxHashes(server, {
            txHashes,
            preparedLedger: opCtx.op.preparedLedger,
            signatureExpirationLedger: opCtx.op.signatureExpirationLedger,
          })
        : {
            observedFeeStroops: null,
            observedFeeTxHashes: [],
            provenAbsentTxHashes: [],
            anyLanded: false,
          }
    const fee = args.actualFeeStroops ?? probed.observedFeeStroops ?? undefined
    const first = await ctx.runMutation(
      internal.passkeyBackupStore.reconcileBackupRemoval,
      {
        opId: args.opId,
        verifierContractId,
        expectedWasmHash,
        reading,
        ...(fee !== undefined ? { actualFeeStroops: fee } : {}),
        ...(args.actualFeeStroops === undefined
          ? { observedFeeTxHashes: probed.observedFeeTxHashes }
          : {}),
        provenAbsentTxHashes: probed.provenAbsentTxHashes,
        now,
      }
    )
    if (first.state === 'awaiting_tab_cut_read' && tabContractId) {
      const tabRead = await readTabNextKeyIdAfterLedger(server, {
        tabContractId,
        passphrase,
        account: opCtx.account,
        afterLedger: first.afterLedger,
      })
      if (tabRead) {
        return ctx.runMutation(
          internal.passkeyBackupStore.reconcileBackupRemoval,
          {
            opId: args.opId,
            verifierContractId,
            expectedWasmHash,
            reading,
            tabNextKeyId: tabRead,
            now: Date.now(),
          }
        )
      }
    }
    return first
  },
})

/**
 * Read-only drift reconciliation caller. Needs neither `SPONSOR_ENABLED` nor
 * `SPONSOR_SECRET`, and fetches `Tab.account(reader).next_key_id` (0 when
 * `None`) when reopening a clean reading from `closed_drift` or completed
 * `closed_recovery`.
 */
export const reconcileDriftAction = internalAction({
  args: {
    userId: v.id('users'),
    attempt: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ state: string; minKeyId?: number }> => {
    const attempt = args.attempt ?? 0
    const now = args.now ?? Date.now()
    const accountCtx = await ctx.runQuery(
      internal.passkeyBackupStore.rentAccountContext,
      { userId: args.userId }
    )
    if (!accountCtx) return { state: 'no_account' }
    const {
      server,
      passphrase,
      tabContractId,
      verifierContractId,
      expectedWasmHash,
      ask,
    } = loadBackupReadConfig()

    // Schedule a backstop look BEFORE touching the network while the account
    // is closed (up to 40 looks, after which the daily job is the net) so a
    // thrown read, `incomplete`, or `stale_reading` never strands `wait`.
    let nextJobId: Id<'_scheduled_functions'> | null =
      accountCtx.intakeClosed && attempt < 40
        ? await ctx.scheduler.runAfter(
            15_000,
            internal.passkeyBackup.reconcileDriftAction,
            { userId: args.userId, attempt: attempt + 1 }
          )
        : null
    const cancelNext = async () => {
      if (!nextJobId) return
      await ctx.runMutation(
        internal.passkeyBackupStore.cancelPendingFollowUpJob,
        { jobId: nextJobId }
      )
      nextJobId = null
    }
    const rescheduleNext = async (delayMs: number) => {
      await cancelNext()
      if (attempt >= 40) return
      nextJobId = await ctx.scheduler.runAfter(
        delayMs,
        internal.passkeyBackup.reconcileDriftAction,
        { userId: args.userId, attempt: attempt + 1 }
      )
    }

    const reading = await readRules(ask, accountCtx.account)
    const first = await ctx.runMutation(
      internal.passkeyBackupStore.reconcileDrift,
      {
        userId: args.userId,
        verifierContractId,
        expectedWasmHash,
        reading,
        now,
      }
    )
    if (
      first.state === 'incomplete' ||
      first.state === 'stale_reading' ||
      first.state === 'waiting_practice_grants'
    ) {
      return first
    }
    if (first.state === 'awaiting_tab_cut_read' && tabContractId) {
      const tabRead = await readTabNextKeyIdAfterLedger(server, {
        tabContractId,
        passphrase,
        account: accountCtx.account,
        afterLedger: first.afterLedger,
      })
      if (tabRead) {
        const second = await ctx.runMutation(
          internal.passkeyBackupStore.reconcileDrift,
          {
            userId: args.userId,
            verifierContractId,
            expectedWasmHash,
            reading,
            tabNextKeyId: tabRead,
            now: Date.now(),
          }
        )
        if (second.state === 'awaiting_tab_cut_read') {
          await rescheduleNext(FOLLOW_UP_TAB_NEXT_LEDGER_MS)
        } else if (
          second.state !== 'waiting_practice_grants' &&
          second.state !== 'incomplete' &&
          second.state !== 'stale_reading'
        ) {
          await cancelNext()
        }
        return second
      }
      await rescheduleNext(FOLLOW_UP_TAB_NEXT_LEDGER_MS)
      return first
    }
    await cancelNext()
    return first
  },
})

/**
 * Self-scheduled follow-up worker started in the exact same write that claims
 * submission of a backup add or recovery removal.
 *
 * Always plans the next look BEFORE asking the network when the op is still
 * active, so a thrown RPC request can never terminate the follow-up chain.
 * - While `< signatureExpirationLedger`: reconciles landed ops, and for
 *   claimed removals whose envelope was not queued, resends the same signed
 *   approval (even when `SPONSOR_ENABLED` is off, unless `SPONSOR_SEND_STOP`
 *   is on), after verifying survivor usability.
 * - Past `signatureExpirationLedger`: books fees across every submitted hash
 *   and reopens the account cleanly via read-only config with no sponsor
 *   secret or switch required.
 */
export const followUpBackupOp = internalAction({
  args: {
    opId: v.id('passkeyBackupOps'),
    /** The turn that started it, in the line of sends (`lib/sponsor/turns`):
     * given back by `sendTurns.leave` when it ends without a send. */
    turn: v.optional(v.number()),
    attempt: v.optional(v.number()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ state: string }> => {
    const attempt = args.attempt ?? 0
    const now = args.now ?? Date.now()
    let turnRef = backupAsk({
      _id: args.opId,
      parentId: '' as Id<'passkeyCredentials'>,
      kind: 'backup_remove',
    }).ref
    let activeTurn: number | undefined = args.turn
    let keepTurnAfterReturn = false
    try {
      const opCtx = await ctx.runQuery(
        internal.passkeyBackupStore.getBackupOpForFollowUp,
        { opId: args.opId }
      )
      if (!opCtx) return { state: 'noop' }
      turnRef = backupAsk(opCtx.op).ref

      const { op, guard, waitingForOp } = opCtx
      const stillNeedsWork =
        op.status === 'submitted' ||
        op.status === 'queued' ||
        (op.status === 'landed' &&
          (op.kind === 'backup_remove' || op.kind === 'backup_expire') &&
          guard !== null &&
          guard.intakeState !== 'open' &&
          guard.closedByRecoveryId === op.recoveryId)
      if (!stillNeedsWork) return { state: 'noop' }

      const isSuperseded =
        op.recoveryListSeq !== undefined &&
        guard?.recoveryListSeq !== undefined &&
        op.recoveryListSeq !== guard.recoveryListSeq

      // Plan the next look BEFORE asking the network so a thrown RPC request can
      // never break the follow-up chain; cancel it if this pass finishes cleanly.
      // Queued ops and superseded ops stay capped at 15 s so a missed read near
      // expiry never backs off to 5 minutes.
      const nextJobId =
        attempt < FOLLOW_UP_MAX_ATTEMPTS
          ? await ctx.scheduler.runAfter(
              followUpDelayMs(attempt, {
                queuedOrSuperseded: op.status === 'queued' || isSuperseded,
              }),
              internal.passkeyBackup.followUpBackupOp,
              { opId: args.opId, attempt: attempt + 1 }
            )
          : null
      const cancelNext = async () => {
        if (!nextJobId) return
        await ctx.runMutation(
          internal.passkeyBackupStore.cancelPendingFollowUpJob,
          { jobId: nextJobId }
        )
      }

      const {
        server,
        passphrase,
        tabContractId,
        verifierContractId,
        expectedWasmHash,
        ask,
      } = loadBackupReadConfig()
      const reading = await readRules(ask, opCtx.account)
      if (reading.state !== 'complete') {
        return { state: 'incomplete' }
      }

      // Queued add or removal waiting for its sponsor turn (or for a superseded
      // prior change to settle): send once its turn is held, or settle past expiry.
      if (op.status === 'queued') {
        if (op.kind === 'backup_add') {
          if (reading.ledger > op.signatureExpirationLedger) {
            const expired = await ctx.runMutation(
              internal.passkeyBackupStore.reconcileBackupAdd,
              {
                opId: args.opId,
                verifierContractId,
                expectedWasmHash,
                reading,
                now,
              }
            )
            await cancelNext()
            return { state: expired.state }
          }
          if (guard && guard.intakeState !== 'open') {
            return { state: 'queued_waiting' }
          }
          if (
            sponsorEnabled() &&
            !sponsorSendingStopped() &&
            op.signedEntryB64 &&
            process.env.SPONSOR_SECRET?.trim()
          ) {
            const spec = buildSpecForOp({
              op,
              verifierContractId,
              enrollmentCandidate: opCtx.enrollmentCandidate,
            })
            if (spec) {
              const signCfg = loadBackupSigningConfig()
              let currentSendCount = 0
              const sent = await sendInBackupSponsorLine({
                opId: String(args.opId),
                priority: 'normal',
                firstSend: () =>
                  submitSignedBackupCall(signCfg.deps, {
                    spec,
                    signedEntryB64: op.signedEntryB64!,
                    maxTime: freshBackupEnvelopeMaxTime({
                      kind: 'backup_add',
                      signatureExpirationLedger: op.signatureExpirationLedger,
                      readingLedger: reading.ledger,
                      nowMs: Date.now(),
                    }),
                    maxFeeCapStroops: BigInt(op.maxFeeStroops),
                    onClaimTurn:
                      activeTurn === undefined
                        ? async () => {
                            const claimedTurn = await ctx.runMutation(
                              internal.passkeyBackupStore
                                .claimQueuedBackupOpTurn,
                              {
                                opId: args.opId,
                                readingLedger: reading.ledger,
                              }
                            )
                            if (!claimedTurn.turn) {
                              return {
                                sendNow: false,
                                code: 'BACKUP_WAITING_TURN',
                              }
                            }
                            activeTurn = claimedTurn.held
                          }
                        : undefined,
                    onBeforeSend: async ({ txHash }) => {
                      const marked = await ctx.runMutation(
                        internal.passkeyBackupStore.markQueuedBackupOpSubmitted,
                        {
                          opId: args.opId,
                          txHash,
                          readingLedger: reading.ledger,
                          now: Date.now(),
                        }
                      )
                      if (!marked.turn) {
                        return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
                      }
                      activeTurn = marked.held
                      currentSendCount = 1
                    },
                  }),
                canRetry: async () => {
                  if (sponsorSendingStopped() || !sponsorEnabled()) {
                    return { ok: false as const }
                  }
                  const currentLedger = (await server.getLatestLedger())
                    .sequence
                  return currentLedger < op.signatureExpirationLedger
                    ? { ok: true as const, readingLedger: currentLedger }
                    : { ok: false as const }
                },
                resendSameApproval: (previousTxHash, readingLedger) =>
                  resendSignedBackupCall(signCfg.deps, {
                    spec,
                    signedEntryB64: op.signedEntryB64!,
                    maxTime: freshBackupEnvelopeMaxTime({
                      kind: 'backup_add',
                      signatureExpirationLedger: op.signatureExpirationLedger,
                      readingLedger,
                      nowMs: Date.now(),
                    }),
                    maxFeeCapStroops: BigInt(op.maxFeeStroops),
                    onBeforeResend: async ({ newTxHash }) => {
                      const replaced = await ctx.runMutation(
                        internal.passkeyBackupStore.replaceBackupOpTxHash,
                        {
                          opId: args.opId,
                          expectedPreviousTxHash: previousTxHash,
                          expectedSendCount: currentSendCount,
                          newTxHash,
                          readingLedger,
                          now: Date.now(),
                        }
                      )
                      if (!replaced.turn) {
                        return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
                      }
                      activeTurn = replaced.held
                      currentSendCount = replaced.sendCount
                    },
                  }),
              })
              if (sent.ok || sent.stage === 'failed') {
                const postReading = await readRules(ask, opCtx.account)
                const afterSend = await ctx.runMutation(
                  internal.passkeyBackupStore.reconcileBackupAdd,
                  {
                    opId: args.opId,
                    verifierContractId,
                    expectedWasmHash,
                    reading: postReading,
                    actualFeeStroops: sent.feeStroops,
                    now: Date.now(),
                  }
                )
                if (
                  afterSend.state !== 'waiting_signature_expiry' &&
                  afterSend.state !== 'incomplete'
                ) {
                  await cancelNext()
                }
                return { state: afterSend.state }
              }
              if (!sent.ok && sent.stage === 'pending' && !sent.queued) {
                keepTurnAfterReturn = true
              }
            }
          }
          return { state: 'queued_waiting' }
        }

        if (waitingForOp && waitingForOp.status === 'submitted') {
          const waitLedgers = Math.max(
            1,
            waitingForOp.signatureExpirationLedger - reading.ledger + 1
          )
          const delayMs = Math.max(5_000, Math.min(30_000, waitLedgers * 5_000))
          await cancelNext()
          if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
            await ctx.scheduler.runAfter(
              delayMs,
              internal.passkeyBackup.followUpBackupOp,
              { opId: args.opId, attempt: attempt + 1 }
            )
          }
          return { state: 'waiting_prior_op' }
        }
        if (reading.ledger > op.signatureExpirationLedger) {
          const expired = await ctx.runMutation(
            internal.passkeyBackupStore.reconcileBackupRemoval,
            {
              opId: args.opId,
              verifierContractId,
              expectedWasmHash,
              reading,
              now,
            }
          )
          if (expired.state === 'not_landed_drift') {
            await ctx.scheduler.runAfter(
              0,
              internal.passkeyBackup.reconcileDriftAction,
              { userId: op.userId }
            )
          }
          await cancelNext()
          return { state: expired.state }
        }
        if (
          !sponsorSendingStopped() &&
          op.signedEntryB64 &&
          process.env.SPONSOR_SECRET?.trim()
        ) {
          if (
            op.kind === 'backup_expire' &&
            op.targetValidUntil !== undefined
          ) {
            const targetNow = reading.rules.find(
              (r) => r.id === op.targetRuleId
            )
            if (
              !targetNow ||
              (targetNow.validUntil !== null &&
                targetNow.validUntil <= op.targetValidUntil)
            ) {
              return { state: 'waiting_rule_expiry' }
            }
          }
          const spec = buildSpecForOp({
            op,
            verifierContractId,
            enrollmentCandidate: opCtx.enrollmentCandidate,
          })
          const approver = opCtx.knownSigners.find(
            (s) => s.credentialId === op.approverCredentialId
          )
          if (spec && approver) {
            const usable = await isSurvivorUsableForLedger(server, {
              account: opCtx.account,
              reading,
              expectedWasmHash: opCtx.wasmHash || expectedWasmHash,
              verifierContractId,
              approverCredentialId: approver.credentialId,
              approverPublicKeyRaw: approver.publicKeyRaw,
              approverRuleId: op.approverRuleId,
              requiredLivePastLedger: op.signatureExpirationLedger,
            })
            if (usable.usable) {
              const signCfg = loadBackupSigningConfig({
                allowRecoveryWhileDisabled: true,
              })
              let currentSendCount = 0
              const sent = await sendInBackupSponsorLine({
                opId: String(args.opId),
                priority: 'recovery',
                firstSend: () =>
                  submitSignedBackupCall(signCfg.deps, {
                    spec,
                    signedEntryB64: op.signedEntryB64!,
                    maxTime: freshBackupEnvelopeMaxTime({
                      kind: op.kind,
                      signatureExpirationLedger: op.signatureExpirationLedger,
                      targetValidUntil: op.targetValidUntil,
                      readingLedger: reading.ledger,
                      nowMs: Date.now(),
                    }),
                    maxFeeCapStroops: BigInt(op.maxFeeStroops),
                    onClaimTurn:
                      activeTurn === undefined
                        ? async () => {
                            const claimedTurn = await ctx.runMutation(
                              internal.passkeyBackupStore
                                .claimQueuedBackupOpTurn,
                              {
                                opId: args.opId,
                                readingLedger: reading.ledger,
                              }
                            )
                            if (!claimedTurn.turn) {
                              return {
                                sendNow: false,
                                code: 'BACKUP_WAITING_TURN',
                              }
                            }
                            activeTurn = claimedTurn.held
                          }
                        : undefined,
                    onBeforeSend: async ({ txHash }) => {
                      const marked = await ctx.runMutation(
                        internal.passkeyBackupStore
                          .markQueuedBackupRemovalSubmitted,
                        {
                          opId: args.opId,
                          txHash,
                          readingLedger: reading.ledger,
                          now: Date.now(),
                        }
                      )
                      if (!marked.turn) {
                        return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
                      }
                      activeTurn = marked.held
                      currentSendCount = 1
                    },
                  }),
                canRetry: async () => {
                  if (sponsorSendingStopped()) return { ok: false as const }
                  const currentLedger = (await server.getLatestLedger())
                    .sequence
                  return currentLedger < op.signatureExpirationLedger
                    ? { ok: true as const, readingLedger: currentLedger }
                    : { ok: false as const }
                },
                resendSameApproval: (previousTxHash, readingLedger) =>
                  resendSignedBackupCall(signCfg.deps, {
                    spec,
                    signedEntryB64: op.signedEntryB64!,
                    maxTime: freshBackupEnvelopeMaxTime({
                      kind: op.kind,
                      signatureExpirationLedger: op.signatureExpirationLedger,
                      targetValidUntil: op.targetValidUntil,
                      readingLedger,
                      nowMs: Date.now(),
                    }),
                    maxFeeCapStroops: BigInt(op.maxFeeStroops),
                    onBeforeResend: async ({ newTxHash }) => {
                      const replaced = await ctx.runMutation(
                        internal.passkeyBackupStore.replaceBackupOpTxHash,
                        {
                          opId: args.opId,
                          expectedPreviousTxHash: previousTxHash,
                          expectedSendCount: currentSendCount,
                          newTxHash,
                          readingLedger,
                          now: Date.now(),
                        }
                      )
                      if (!replaced.turn) {
                        return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
                      }
                      activeTurn = replaced.held
                      currentSendCount = replaced.sendCount
                    },
                  }),
              })
              if (sent.ok || sent.stage === 'failed') {
                const postReading = await readRules(ask, opCtx.account)
                const afterSend = await ctx.runMutation(
                  internal.passkeyBackupStore.reconcileBackupRemoval,
                  {
                    opId: args.opId,
                    verifierContractId,
                    expectedWasmHash,
                    reading: postReading,
                    actualFeeStroops: sent.feeStroops,
                    now: Date.now(),
                  }
                )
                if (
                  afterSend.state === 'awaiting_tab_cut_read' &&
                  tabContractId
                ) {
                  const tabRead = await readTabNextKeyIdAfterLedger(server, {
                    tabContractId,
                    passphrase,
                    account: opCtx.account,
                    afterLedger: afterSend.afterLedger,
                  })
                  if (tabRead) {
                    const reopened = await ctx.runMutation(
                      internal.passkeyBackupStore.reconcileBackupRemoval,
                      {
                        opId: args.opId,
                        verifierContractId,
                        expectedWasmHash,
                        reading: postReading,
                        tabNextKeyId: tabRead,
                        now: Date.now(),
                      }
                    )
                    if (reopened.state === 'completed_and_reopened') {
                      await cancelNext()
                    }
                    return { state: reopened.state }
                  }
                  await cancelNext()
                  if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
                    await ctx.scheduler.runAfter(
                      FOLLOW_UP_TAB_NEXT_LEDGER_MS,
                      internal.passkeyBackup.followUpBackupOp,
                      { opId: args.opId, attempt: attempt + 1 }
                    )
                  }
                  return { state: 'awaiting_tab_cut_read' }
                }
                if (
                  afterSend.state === 'more_rules_remain' &&
                  afterSend.nextExpiryLedger !== undefined
                ) {
                  await cancelNext()
                  if (
                    !afterSend.scheduledExpiryLook &&
                    attempt < FOLLOW_UP_MAX_ATTEMPTS &&
                    postReading.state === 'complete'
                  ) {
                    const waitLedgers = Math.max(
                      1,
                      afterSend.nextExpiryLedger - postReading.ledger + 1
                    )
                    await ctx.scheduler.runAfter(
                      waitLedgers * 5_000,
                      internal.passkeyBackup.followUpBackupOp,
                      { opId: args.opId, attempt: attempt + 1 }
                    )
                  }
                  return { state: afterSend.state }
                }
                if (
                  afterSend.state !== 'waiting_signature_expiry' &&
                  afterSend.state !== 'waiting_rule_expiry' &&
                  afterSend.state !== 'waiting_practice_grants' &&
                  afterSend.state !== 'incomplete'
                ) {
                  await cancelNext()
                }
                return { state: afterSend.state }
              }
              if (!sent.ok && sent.stage === 'pending' && !sent.queued) {
                keepTurnAfterReturn = true
              }
            }
          }
        }
        return { state: 'queued_waiting' }
      }

      const txHashes =
        op.txHashes && op.txHashes.length > 0
          ? op.txHashes
          : op.txHash
            ? [op.txHash]
            : []
      const probed =
        op.status !== 'landed' && txHashes.length > 0
          ? await probeBackupTxHashes(server, {
              txHashes,
              preparedLedger: op.preparedLedger,
              signatureExpirationLedger: op.signatureExpirationLedger,
            })
          : {
              observedFeeStroops: null,
              observedFeeTxHashes: [],
              provenAbsentTxHashes: [],
              anyLanded: false,
            }

      if (op.kind === 'backup_add') {
        const rec = await ctx.runMutation(
          internal.passkeyBackupStore.reconcileBackupAdd,
          {
            opId: args.opId,
            verifierContractId,
            expectedWasmHash,
            reading,
            ...(probed.observedFeeStroops !== null
              ? { actualFeeStroops: probed.observedFeeStroops }
              : {}),
            observedFeeTxHashes: probed.observedFeeTxHashes,
            provenAbsentTxHashes: probed.provenAbsentTxHashes,
            now,
          }
        )
        if (rec.state === 'waiting_signature_expiry') {
          const latestHash = op.txHash
          if (
            !probed.anyLanded &&
            probed.observedFeeStroops === null &&
            op.signedEntryB64 &&
            latestHash &&
            sponsorEnabled() &&
            !sponsorSendingStopped() &&
            (!guard || guard.intakeState === 'open') &&
            reading.ledger < op.signatureExpirationLedger
          ) {
            const latestGot = await server
              .getTransaction(latestHash)
              .catch(() => null)
            if (latestGot && latestGot.status === 'NOT_FOUND') {
              const resendInMs = op.updatedAt + FOLLOW_UP_RESEND_AFTER_MS - now
              if (resendInMs > 0) {
                await cancelNext()
                if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
                  await ctx.scheduler.runAfter(
                    resendInMs,
                    internal.passkeyBackup.followUpBackupOp,
                    { opId: args.opId, attempt: attempt + 1 }
                  )
                }
                return { state: 'waiting_ledger' }
              }
              const spec = buildSpecForOp({
                op,
                verifierContractId,
                enrollmentCandidate: opCtx.enrollmentCandidate,
              })
              if (spec && process.env.SPONSOR_SECRET?.trim()) {
                const signCfg = loadBackupSigningConfig()
                let currentSendCount = op.sendCount ?? txHashes.length
                const resendOnce = (
                  expectedPreviousTxHash: string,
                  readingLedger: number
                ) =>
                  resendSignedBackupCall(signCfg.deps, {
                    spec,
                    signedEntryB64: op.signedEntryB64!,
                    maxTime: freshBackupEnvelopeMaxTime({
                      kind: 'backup_add',
                      signatureExpirationLedger: op.signatureExpirationLedger,
                      readingLedger,
                      nowMs: Date.now(),
                    }),
                    maxFeeCapStroops: BigInt(op.maxFeeStroops),
                    onBeforeResend: async ({ newTxHash }) => {
                      const replaced = await ctx.runMutation(
                        internal.passkeyBackupStore.replaceBackupOpTxHash,
                        {
                          opId: args.opId,
                          expectedPreviousTxHash,
                          expectedSendCount: currentSendCount,
                          newTxHash,
                          readingLedger,
                          now: Date.now(),
                        }
                      )
                      if (!replaced.turn) {
                        return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
                      }
                      activeTurn = replaced.held
                      currentSendCount = replaced.sendCount
                    },
                  })
                const resent = await sendInBackupSponsorLine({
                  opId: String(args.opId),
                  priority: 'normal',
                  firstSend: () => resendOnce(latestHash, reading.ledger),
                  canRetry: async () => {
                    if (sponsorSendingStopped() || !sponsorEnabled()) {
                      return { ok: false as const }
                    }
                    const currentLedger = (await server.getLatestLedger())
                      .sequence
                    return currentLedger < op.signatureExpirationLedger
                      ? { ok: true as const, readingLedger: currentLedger }
                      : { ok: false as const }
                  },
                  resendSameApproval: (previousTxHash, readingLedger) =>
                    resendOnce(previousTxHash, readingLedger),
                })
                if (resent.ok || resent.stage === 'failed') {
                  const postReading = await readRules(ask, opCtx.account)
                  const afterResend = await ctx.runMutation(
                    internal.passkeyBackupStore.reconcileBackupAdd,
                    {
                      opId: args.opId,
                      verifierContractId,
                      expectedWasmHash,
                      reading: postReading,
                      actualFeeStroops: resent.feeStroops,
                      now: Date.now(),
                    }
                  )
                  if (
                    afterResend.state !== 'waiting_signature_expiry' &&
                    afterResend.state !== 'incomplete'
                  ) {
                    await cancelNext()
                  }
                  return { state: afterResend.state }
                }
                if (
                  !resent.ok &&
                  resent.stage === 'pending' &&
                  !resent.queued
                ) {
                  keepTurnAfterReturn = true
                }
              }
            }
          }
          return { state: 'waiting_signature_expiry' }
        }
        if (rec.state !== 'incomplete') {
          await cancelNext()
        }
        return { state: rec.state }
      }

      if (op.kind !== 'backup_remove' && op.kind !== 'backup_expire') {
        await cancelNext()
        return { state: 'noop' }
      }

      const rec = await ctx.runMutation(
        internal.passkeyBackupStore.reconcileBackupRemoval,
        {
          opId: args.opId,
          verifierContractId,
          expectedWasmHash,
          reading,
          ...(probed.observedFeeStroops !== null
            ? { actualFeeStroops: probed.observedFeeStroops }
            : {}),
          observedFeeTxHashes: probed.observedFeeTxHashes,
          provenAbsentTxHashes: probed.provenAbsentTxHashes,
          now,
        }
      )

      if (rec.state === 'awaiting_tab_cut_read' && tabContractId) {
        const tabRead = await readTabNextKeyIdAfterLedger(server, {
          tabContractId,
          passphrase,
          account: opCtx.account,
          afterLedger: rec.afterLedger,
        })
        if (tabRead) {
          const reopened = await ctx.runMutation(
            internal.passkeyBackupStore.reconcileBackupRemoval,
            {
              opId: args.opId,
              verifierContractId,
              expectedWasmHash,
              reading,
              tabNextKeyId: tabRead,
              now: Date.now(),
            }
          )
          if (reopened.state === 'completed_and_reopened') {
            await cancelNext()
          }
          return { state: reopened.state }
        }
        // Need a strictly later ledger than `reading.ledger`: reschedule quickly.
        await cancelNext()
        if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
          await ctx.scheduler.runAfter(
            FOLLOW_UP_TAB_NEXT_LEDGER_MS,
            internal.passkeyBackup.followUpBackupOp,
            { opId: args.opId, attempt: attempt + 1 }
          )
        }
        return { state: 'awaiting_tab_cut_read' }
      }

      if (rec.state === 'waiting_signature_expiry') {
        // A superseded old op is only read and booked, never sent again; set the
        // next look straight at its expiry ledger so a queued take-over op is
        // not delayed behind five-minute backoff.
        if (isSuperseded) {
          const waitLedgers = Math.max(
            1,
            op.signatureExpirationLedger - reading.ledger + 1
          )
          const delayMs = Math.max(5_000, Math.min(30_000, waitLedgers * 5_000))
          await cancelNext()
          if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
            await ctx.scheduler.runAfter(
              delayMs,
              internal.passkeyBackup.followUpBackupOp,
              { opId: args.opId, attempt: attempt + 1 }
            )
          }
          return { state: 'waiting_signature_expiry' }
        }
        // Claimed removal not yet landed before signature expiry: if the latest
        // envelope is NOT_FOUND and sending is not globally stopped, resend the
        // exact same signed approval with a fresh sponsor sequence number (works
        // even when SPONSOR_ENABLED is off) after confirming survivor usability.
        const latestHash = op.txHash
        if (
          !probed.anyLanded &&
          probed.observedFeeStroops === null &&
          op.signedEntryB64 &&
          latestHash &&
          !sponsorSendingStopped() &&
          reading.ledger < op.signatureExpirationLedger
        ) {
          const latestGot = await server
            .getTransaction(latestHash)
            .catch(() => null)
          if (latestGot && latestGot.status === 'NOT_FOUND') {
            // The action or another look may have sent it a moment ago: look
            // again when its ledger can have closed, before sending it twice.
            const resendInMs = op.updatedAt + FOLLOW_UP_RESEND_AFTER_MS - now
            if (resendInMs > 0) {
              await cancelNext()
              if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
                await ctx.scheduler.runAfter(
                  resendInMs,
                  internal.passkeyBackup.followUpBackupOp,
                  { opId: args.opId, attempt: attempt + 1 }
                )
              }
              return { state: 'waiting_ledger' }
            }
            const spec = buildSpecForOp({
              op,
              verifierContractId,
              enrollmentCandidate: opCtx.enrollmentCandidate,
            })
            const approver = opCtx.knownSigners.find(
              (s) => s.credentialId === op.approverCredentialId
            )
            if (spec && approver && process.env.SPONSOR_SECRET?.trim()) {
              const usable = await isSurvivorUsableForLedger(server, {
                account: opCtx.account,
                reading,
                expectedWasmHash: opCtx.wasmHash || expectedWasmHash,
                verifierContractId,
                approverCredentialId: approver.credentialId,
                approverPublicKeyRaw: approver.publicKeyRaw,
                approverRuleId: op.approverRuleId,
                requiredLivePastLedger: op.signatureExpirationLedger,
              })
              if (usable.usable) {
                const signCfg = loadBackupSigningConfig({
                  allowRecoveryWhileDisabled: true,
                })
                let currentSendCount = op.sendCount ?? txHashes.length
                const resendOnce = (
                  expectedPreviousTxHash: string,
                  readingLedger: number
                ) =>
                  resendSignedBackupCall(signCfg.deps, {
                    spec,
                    signedEntryB64: op.signedEntryB64!,
                    maxTime: freshBackupEnvelopeMaxTime({
                      kind: op.kind,
                      signatureExpirationLedger: op.signatureExpirationLedger,
                      targetValidUntil: op.targetValidUntil,
                      readingLedger,
                      nowMs: Date.now(),
                    }),
                    maxFeeCapStroops: BigInt(op.maxFeeStroops),
                    onBeforeResend: async ({ newTxHash }) => {
                      const replaced = await ctx.runMutation(
                        internal.passkeyBackupStore.replaceBackupOpTxHash,
                        {
                          opId: args.opId,
                          expectedPreviousTxHash,
                          expectedSendCount: currentSendCount,
                          newTxHash,
                          readingLedger,
                          now: Date.now(),
                        }
                      )
                      if (!replaced.turn) {
                        return { sendNow: false, code: 'BACKUP_WAITING_TURN' }
                      }
                      activeTurn = replaced.held
                      currentSendCount = replaced.sendCount
                    },
                  })
                const resent = await sendInBackupSponsorLine({
                  opId: String(args.opId),
                  priority: 'recovery',
                  firstSend: () => resendOnce(latestHash, reading.ledger),
                  canRetry: async () => {
                    if (sponsorSendingStopped()) return { ok: false as const }
                    const currentLedger = (await server.getLatestLedger())
                      .sequence
                    return currentLedger < op.signatureExpirationLedger
                      ? { ok: true as const, readingLedger: currentLedger }
                      : { ok: false as const }
                  },
                  resendSameApproval: (previousTxHash, readingLedger) =>
                    resendOnce(previousTxHash, readingLedger),
                })
                if (resent.ok || resent.stage === 'failed') {
                  const postReading = await readRules(ask, opCtx.account)
                  const afterResend = await ctx.runMutation(
                    internal.passkeyBackupStore.reconcileBackupRemoval,
                    {
                      opId: args.opId,
                      verifierContractId,
                      expectedWasmHash,
                      reading: postReading,
                      actualFeeStroops: resent.feeStroops,
                      now: Date.now(),
                    }
                  )
                  if (
                    afterResend.state === 'awaiting_tab_cut_read' &&
                    tabContractId
                  ) {
                    const tabRead = await readTabNextKeyIdAfterLedger(server, {
                      tabContractId,
                      passphrase,
                      account: opCtx.account,
                      afterLedger: afterResend.afterLedger,
                    })
                    if (tabRead) {
                      const reopened = await ctx.runMutation(
                        internal.passkeyBackupStore.reconcileBackupRemoval,
                        {
                          opId: args.opId,
                          verifierContractId,
                          expectedWasmHash,
                          reading: postReading,
                          tabNextKeyId: tabRead,
                          now: Date.now(),
                        }
                      )
                      if (reopened.state === 'completed_and_reopened') {
                        await cancelNext()
                      }
                      return { state: reopened.state }
                    }
                    await cancelNext()
                    if (attempt < FOLLOW_UP_MAX_ATTEMPTS) {
                      await ctx.scheduler.runAfter(
                        FOLLOW_UP_TAB_NEXT_LEDGER_MS,
                        internal.passkeyBackup.followUpBackupOp,
                        { opId: args.opId, attempt: attempt + 1 }
                      )
                    }
                    return { state: 'awaiting_tab_cut_read' }
                  }
                  if (
                    afterResend.state === 'more_rules_remain' &&
                    afterResend.nextExpiryLedger !== undefined
                  ) {
                    await cancelNext()
                    if (
                      !afterResend.scheduledExpiryLook &&
                      attempt < FOLLOW_UP_MAX_ATTEMPTS &&
                      postReading.state === 'complete'
                    ) {
                      const waitLedgers = Math.max(
                        1,
                        afterResend.nextExpiryLedger - postReading.ledger + 1
                      )
                      await ctx.scheduler.runAfter(
                        waitLedgers * 5_000,
                        internal.passkeyBackup.followUpBackupOp,
                        { opId: args.opId, attempt: attempt + 1 }
                      )
                    }
                    return { state: afterResend.state }
                  }
                  if (
                    afterResend.state !== 'waiting_signature_expiry' &&
                    afterResend.state !== 'waiting_rule_expiry' &&
                    afterResend.state !== 'waiting_practice_grants' &&
                    afterResend.state !== 'incomplete'
                  ) {
                    await cancelNext()
                  }
                  return { state: afterResend.state }
                }
                if (
                  !resent.ok &&
                  resent.stage === 'pending' &&
                  !resent.queued
                ) {
                  keepTurnAfterReturn = true
                }
              }
            }
          }
        }
        return { state: 'waiting_signature_expiry' }
      }

      if (
        rec.state === 'more_rules_remain' &&
        rec.nextExpiryLedger !== undefined
      ) {
        await cancelNext()
        if (!rec.scheduledExpiryLook && attempt < FOLLOW_UP_MAX_ATTEMPTS) {
          const waitLedgers = Math.max(
            1,
            rec.nextExpiryLedger - reading.ledger + 1
          )
          await ctx.scheduler.runAfter(
            waitLedgers * 5_000,
            internal.passkeyBackup.followUpBackupOp,
            { opId: args.opId, attempt: attempt + 1 }
          )
        }
        return { state: rec.state }
      }

      if (rec.state === 'not_landed_drift') {
        await ctx.scheduler.runAfter(
          0,
          internal.passkeyBackup.reconcileDriftAction,
          { userId: op.userId }
        )
      }
      if (
        rec.state !== 'waiting_rule_expiry' &&
        rec.state !== 'waiting_practice_grants' &&
        rec.state !== 'incomplete'
      ) {
        await cancelNext()
      }
      return { state: rec.state }
    } finally {
      if (activeTurn !== undefined && !keepTurnAfterReturn) {
        await ctx
          .runMutation(internal.sendTurns.leave, {
            ref: turnRef,
            turn: activeTurn,
          })
          .catch(() => undefined)
      }
    }
  },
})
