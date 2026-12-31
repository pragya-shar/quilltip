'use node'
/**
 * The tab settler (docs/architecture/v2/05-flows-and-admin.md, section
 * 5.7; 06-app-integration.md, section 6.3). An acceptance schedules a run
 * (`settleDue`); one starts within a minute while anything still waits. Every
 * ten minutes `settleFallback` looks after the rest.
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
import { createBackendRpcClient, type RpcClient } from './lib/chain/rpc'
import {
  EXTRA_CALL_MS,
  HOLD_DUE_RULE,
  dueRuleFromEnv,
  errorText,
  newRun,
  noteIncluded,
  readBalance,
  runSettlementCycle,
  type ContractCycle,
  type CycleResult,
  type DueRule,
  type RunState,
  type SettlementLedger,
  type SettlementSubmitter,
} from './lib/chain/settler'
import { nextRun, settleAfterAcceptMs } from './lib/chain/settleSchedule'
import { extraRpc, localKeySubmitter } from './lib/chain/settlementSubmitter'
import { extraBalanceContracts } from './lib/chain/tokens'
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

/** The network and the settler's account, for `TAB_CONTRACT_ID`. */
function connect(
  chain: ReturnType<typeof readChainEnv> & { tabContractId: string }
) {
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
  return { keypair, rpcClient, server, submitter }
}

/**
 * The ledger side of a run. `tabContractId` names the listed contract it
 * works on; without it, every call is for `TAB_CONTRACT_ID`.
 */
export function convexSettlementLedger(
  ctx: ActionCtx,
  source?: string,
  tabContractId?: string
): SettlementLedger {
  const t = internal.tabSettlement
  const of = tabContractId ? { tabContractId } : {}
  let acquired:
    | {
        holder: string
        scope: {
          network: 'TESTNET' | 'MAINNET'
          chainEpoch: string
          tabContractId: string
        }
      }
    | undefined
  return {
    acquireLease: async (holder) => {
      const { network, chainEpoch, tabContractId: primary } = readChainEnv()
      const ok = await ctx.runMutation(t.acquireSettlerLease, { holder })
      acquired =
        ok && primary && !tabContractId
          ? { holder, scope: { network, chainEpoch, tabContractId: primary } }
          : undefined
      return ok
    },
    releaseLease: async (holder) => {
      await ctx.runMutation(t.releaseSettlerLease, { holder })
    },
    openSettlements: () => ctx.runQuery(t.listOpenSettlements, {}),
    sweepExpired: (ledger) =>
      ctx.runMutation(t.sweepExpired, { ledger, ...of }),
    returnParked: (now) => ctx.runMutation(t.returnParked, { now, ...of }),
    select: (args) => ctx.runQuery(t.selectCandidates, { ...args, ...of }),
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
        ...of,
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
    endHold: async (settlementId, closeTime) => {
      await ctx.runMutation(t.endHold, {
        settlementId: settlementId as Id<'tabSettlements'>,
        closeTime,
      })
    },
    recordRun: async (at) => {
      if (acquired)
        await ctx.runMutation(t.recordSettlerRun, { at, ...acquired })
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
 * The cycle of a balance contract other than `TAB_CONTRACT_ID`: its own view
 * of the ledger, and a submitter that signs for that contract alone, from the
 * same Stellar account. Each RPC request has the limits of `extraRequest`.
 */
function extraCycle(
  ctx: ActionCtx,
  args: {
    keypair: Keypair
    passphrase: string
    rpcUrl: string
    rpcClient: RpcClient
    run: RunState
  }
): (tabContractId: string) => ContractCycle {
  const { keypair, passphrase, run } = args
  return (tabContractId) => {
    const { server, rpcClient } = extraRpc({
      // Its own limit ends the connection of a request that gets no answer.
      server: new rpc.Server(args.rpcUrl, { timeout: EXTRA_CALL_MS }),
      rpcClient: args.rpcClient,
      run,
      now: () => Date.now(),
    })
    return {
      tabContractId,
      ledger: convexSettlementLedger(ctx, keypair.publicKey(), tabContractId),
      submitter: localKeySubmitter({
        keypair,
        passphrase,
        tabContractId,
        server,
        rpcClient,
      }),
      latestLedger: async () => {
        const health = await rpcClient.getHealth()
        return {
          sequence: health.latestLedger,
          closeTime: health.latestLedgerCloseTime,
        }
      },
    }
  }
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
 * Whether a settlement confirmed in this run paid a pair, on any contract. The
 * status does not tell: a run can confirm the settlement of an earlier run and
 * leave its own open, and one can confirm with every voucher in it skipped.
 */
const paidAnyone = ({ settled, extras = [] }: CycleResult) =>
  settled > 0 || extras.some((contract) => contract.settled > 0)

/**
 * Cron: the fallback run (`settleSchedule.ts`). While nothing waits it costs
 * one call beside its own (`tabSettlement.fallbackRun`): it reads the network
 * and the settler's balance, as a run of `settleDue` does. Anything that waits
 * is work for `settleDue`, which is started for it.
 */
export const settleFallback = internalAction({
  args: {},
  handler: async (ctx): Promise<{ status: string; reason?: string }> => {
    const config = settlerConfig()
    if (!config.enabled) return { status: 'disabled', reason: config.reason }
    const { rpcClient, submitter } = connect(config.chain)
    try {
      const { latestLedger: ledger } = await rpcClient.getHealth()
      const { status, uncovered } = await ctx.runMutation(
        internal.tabSettlement.fallbackRun,
        {
          ledger,
          scope: {
            network: config.chain.network,
            chainEpoch: config.chain.chainEpoch,
            tabContractId: config.chain.tabContractId,
          },
        }
      )
      for (const { tabContractId, count } of uncovered) {
        log('TAB_SETTLER_PAIRS_UNCOVERED', { tabContractId, count })
      }
      if (status === 'nothing_due') await readBalance({ submitter, log })
      return { status }
    } catch (error) {
      log('TAB_SETTLER_RUN_FAILED', { message: errorText(error) })
      throw error
    }
  },
})

/**
 * The run an acceptance schedules, and the one that starts while something
 * waits. Does nothing unless settlement is enabled.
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
    const { keypair, rpcClient, server, submitter } = connect(chain)
    const holder = `settler-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const source = keypair.publicKey()
    const run = newRun()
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
      included: (envelopeXdr) => noteIncluded(run, envelopeXdr),
    })
    const cycleOf = extraCycle(ctx, {
      keypair,
      passphrase: chain.passphrase,
      rpcUrl: chain.rpcUrl,
      rpcClient,
      run,
    })
    const { contracts, listed } = extraBalanceContracts()
    const result = await runSettlementCycle({
      holder,
      run,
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
      ...(listed ? { extras: contracts.map(cycleOf) } : {}),
      recover: cycleOf,
      // The fallback run, while settlement is not held.
      returnParked:
        !requested &&
        args.withdrawalWake !== true &&
        settleAfterAcceptMs() !== null,
    })
    // The run has ended and released its lease. A payment it confirmed counts
    // as arrived once the index has read it: ask the index now rather than at
    // its next minute, which stays the fallback.
    if (paidAnyone(result)) {
      await ctx.scheduler
        .runAfter(0, internal.chain.indexer.pollEvents, {})
        .catch((error) =>
          log('TAB_SETTLER_INDEX_NOT_ASKED', {
            message: error instanceof Error ? error.message : String(error),
          })
        )
    }
    // A full batch that left pairs due starts the next run at once; a
    // requested run that met another run asks again after the delay
    // (`nextRun`).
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
