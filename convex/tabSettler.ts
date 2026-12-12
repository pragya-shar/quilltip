'use node'
/**
 * The tab settler (docs/architecture/v2/05-flows-and-admin.md, section
 * 5.7; 06-app-integration.md, section 6.3). An acceptance schedules a run;
 * the cron runs every minute as the fallback.
 *
 * Order of checks: `assertBackendTestnet()` (through `readChainEnv`), then
 * `SETTLEMENT_ENABLED=true` and `TAB_CONTRACT_ID`, and only then is
 * `TAB_SETTLER_SECRET` read. It does not call `assertNonProductionBackend`:
 * settlement runs wherever tab tips are accepted.
 */
import { Keypair, StrKey, rpc } from '@stellar/stellar-sdk'
import { ConvexError, v } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction, type ActionCtx } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import { createBackendRpcClient } from './lib/chain/rpc'
import {
  HOLD_DUE_RULE,
  dueRuleFromEnv,
  runSettlementCycle,
  type DueRule,
  type SettlementLedger,
  type SettlementSubmitter,
} from './lib/chain/settler'
import { nextRun, settleAfterAcceptMs } from './lib/chain/settleSchedule'
import { localKeySubmitter } from './lib/chain/settlementSubmitter'
import { withdrawalWorker } from './lib/chain/withdrawalWorker'

type EnvLike = Record<string, string | undefined>

/** The guarded settler settings, or why settlement is off. */
export function settlerConfig(env: EnvLike = process.env):
  | { enabled: false; reason: string }
  | {
      enabled: true
      chain: ReturnType<typeof readChainEnv> & { tabContractId: string }
    } {
  const chain = readChainEnv(env)
  if (env.SETTLEMENT_ENABLED?.trim() !== 'true') {
    return { enabled: false, reason: 'SETTLEMENT_ENABLED is not true' }
  }
  if (!chain.tabContractId) {
    return { enabled: false, reason: 'TAB_CONTRACT_ID is not set' }
  }
  return {
    enabled: true,
    chain: { ...chain, tabContractId: chain.tabContractId },
  }
}

/** Reads `TAB_SETTLER_SECRET`. Call only after `settlerConfig` passed. */
export function settlerKeypair(env: EnvLike = process.env): Keypair {
  const secret = env.TAB_SETTLER_SECRET?.trim()
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) {
    throw new ConvexError({
      code: 'TAB_SETTLER_UNAVAILABLE',
      message: 'TAB_SETTLER_SECRET is not a valid Stellar secret.',
    })
  }
  return Keypair.fromSecret(secret)
}

export function convexSettlementLedger(
  ctx: ActionCtx,
  source?: string
): SettlementLedger {
  const t = internal.tabSettlement
  return {
    acquireLease: (holder) =>
      ctx.runMutation(t.acquireSettlerLease, { holder }),
    releaseLease: async (holder) => {
      await ctx.runMutation(t.releaseSettlerLease, { holder })
    },
    openSettlements: () => ctx.runQuery(t.listOpenSettlements, {}),
    sweepExpired: (ledger) => ctx.runMutation(t.sweepExpired, { ledger }),
    returnParked: (now) => ctx.runMutation(t.returnParked, { now }),
    select: (args) => ctx.runQuery(t.selectCandidates, args),
    reject: async (items) => {
      await ctx.runMutation(t.rejectSettlementVouchers, {
        items: items.map((i) => ({
          voucherId: i.voucherId as Id<'tabVouchers'>,
          reason: i.reason,
        })),
      })
    },
    begin: (args) =>
      ctx.runMutation(t.begin, {
        ...args,
        ...(source ? { source } : {}),
        voucherIds: args.voucherIds as Id<'tabVouchers'>[],
      }),
    recordPrepared: async (settlementId, p) => {
      await ctx.runMutation(t.recordPrepared, {
        settlementId: settlementId as Id<'tabSettlements'>,
        reference: p.reference,
        txHash: p.txHash,
        envelopeXdr: p.envelopeXdr,
      })
    },
    noteAttempt: async (settlementId, error) => {
      await ctx.runMutation(t.noteAttempt, {
        settlementId: settlementId as Id<'tabSettlements'>,
        error,
      })
    },
    recordRun: async (at) => {
      await ctx.runMutation(t.recordSettlerRun, { at })
    },
    finish: async (settlementId, result) => {
      await ctx.runMutation(t.finish, {
        settlementId: settlementId as Id<'tabSettlements'>,
        result,
      })
    },
  }
}

function log(code: string, details: Record<string, unknown>) {
  console.error(JSON.stringify({ code, ...details }))
}

/**
 * The due rule of a run. The cron applies `TAB_SETTLE_DUE_AGE_MS` and
 * `TAB_SETTLE_DUE_AMOUNT` (defaults 30 s and 5 XLM). A run requested by an
 * acceptance or by a run that left pairs due settles every ready pair.
 * While settlement is held (`TAB_SETTLE_AFTER_ACCEPT_MS=off`) every run
 * applies `HOLD_DUE_RULE`, whatever asked for it.
 */
export function runDueRule(
  requested: boolean,
  env: EnvLike = process.env
): DueRule {
  if (settleAfterAcceptMs(env) === null) return HOLD_DUE_RULE
  const rule = dueRuleFromEnv(env)
  return requested ? { ...rule, ageMs: 0 } : rule
}

/**
 * The fallback cron, every minute, and the run an acceptance schedules.
 * Does nothing unless settlement is enabled.
 */
export const settleDue = internalAction({
  args: {
    requested: v.optional(v.boolean()),
    followUp: v.optional(v.number()),
    withdrawalWake: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const config = settlerConfig()
    if (!config.enabled) return { status: 'disabled', reason: config.reason }
    const requested = args.requested === true
    const { chain } = config
    const keypair = settlerKeypair()
    const rpcClient = createBackendRpcClient()
    const server = new rpc.Server(chain.rpcUrl)
    const submitter: SettlementSubmitter = localKeySubmitter({
      keypair,
      passphrase: chain.passphrase,
      tabContractId: chain.tabContractId,
      server,
      rpcClient,
    })
    const holder = `settler-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const source = keypair.publicKey()
    const withdrawal = withdrawalWorker({
      keypair,
      passphrase: chain.passphrase,
      server,
      rpcClient,
      submitter,
      work: () => ctx.runQuery(internal.tabWithdraw.work, { source }),
      advance: (jobId, change) =>
        ctx
          .runMutation(internal.tabWithdraw.advance, {
            jobId,
            source,
            holder,
            change,
          })
          .catch(() => {
            throw new Error('Withdrawal ledger update failed')
          }),
    })
    const result = await runSettlementCycle({
      holder,
      withdrawal,
      passphrase: chain.passphrase,
      tabContractId: chain.tabContractId,
      ledger: convexSettlementLedger(ctx, source),
      latestLedger: async () => {
        const health = await rpcClient.getHealth()
        return {
          sequence: health.latestLedger,
          closeTime: health.latestLedgerCloseTime,
          healthy: health.status === 'healthy',
        }
      },
      submitter,
      now: () => Date.now(),
      log,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      due: runDueRule(requested),
      // The fallback run, while settlement is not held.
      returnParked:
        !requested &&
        args.withdrawalWake !== true &&
        settleAfterAcceptMs() !== null,
    })
    // The run has ended and released its lease. A full batch that left
    // pairs due starts the next run at once; a requested run that met
    // another run asks again after the delay (`nextRun`).
    const followUp = args.followUp ?? 0
    const next = nextRun(result, { requested, followUp })
    if (next === 'drain') {
      await ctx.runMutation(internal.tabSettlement.requestDrain, {
        followUp: followUp + 1,
      })
    } else if (next === 'follow-up') {
      await ctx.runMutation(internal.tabSettlement.requestFollowUp, {
        followUp: followUp + 1,
      })
    }
    return result
  },
})
