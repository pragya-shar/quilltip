/**
 * Payments v2 chain configuration (docs/architecture/v2/06-app-integration.md,
 * section 6.3).
 *
 * `getChainConfig` is public: network, contract IDs, minimum tip and pause
 * state. `refreshChainConfig` reads the contract views through RPC simulation
 * and caches them in `chainConfig` (hourly cron).
 */
import { needsAttention } from '../lib/sponsor/fundingQueue'
import { tipsNeedAttention } from '../lib/chain/tipAlerts'
import { backupNeedsAttention } from '../lib/passkey/backupAlerts'
import { lookedUntil } from '../lib/lookMark'
import { ConvexError, v } from 'convex/values'
import {
  Account,
  Address,
  Contract,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import { internal } from '../_generated/api'
import {
  evaluateTabReadiness,
  readinessLogCode,
} from '../lib/chain/tabReadiness'
import {
  internalAction,
  internalMutation,
  query,
  type ActionCtx,
} from '../_generated/server'
import { readChainEnv, type ChainEnv } from '../lib/chain/env'
import { createBackendRpcClient, type RpcClient } from '../lib/chain/rpc'
import { bytesToHex } from '../lib/chain/ids'
import { acceptorPublicKeyHex, loadAcceptor } from '../lib/chain/voucher'
import { assertBackendTestnet } from '../lib/networkGuard'
import {
  mergeContractRead,
  refreshTargets,
  type ContractRead,
  type RefreshTarget,
  type TabContractState,
} from '../lib/chain/tokenTabState'

/** Any valid account works as the source of a view simulation. */
const VIEW_SOURCE = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'

/** One alarm is enough, and an unknown never hides it or reads as "none". */
function anySignal(...signals: Array<boolean | null>): boolean | null {
  if (signals.some((s) => s === true)) return true
  return signals.some((s) => s === null) ? null : false
}

export const getChainConfig = query({
  args: { health: v.optional(v.boolean()) },
  handler: async (ctx, { health }) => {
    const chain = readChainEnv()
    const cached = await ctx.db
      .query('chainConfig')
      .withIndex('by_network', (q) => q.eq('network', chain.network))
      .first()
    return {
      network: chain.network,
      chainEpoch: chain.chainEpoch,
      v2Enabled: chain.v2Enabled,
      coreContractId: chain.coreContractId,
      tabContractId: chain.tabContractId,
      nftContractId: chain.nftContractId,
      tokenContractId: chain.tokenContractId,
      // Cached values are used only when they describe the configured set.
      minTip:
        cached && cached.coreContractId === chain.coreContractId
          ? (cached.minTip ?? null)
          : null,
      feeBps: cached?.feeBps ?? null,
      nftThreshold: cached?.nftThreshold ?? null,
      paused: cached?.paused ?? {},
      refreshedAt: cached?.refreshedAt ?? null,
      // Keys and settlement ready (`tabReadiness.ts`). One boolean: which
      // check failed is for operators only (`chain/tabReadiness`).
      tabReady: evaluateTabReadiness(process.env, cached).ready,
      // Do not subscribe ordinary readers to changes in the work queue,
      // backup alert tables, or the look's marks.
      ...(health
        ? {
            needsAttention: anySignal(
              await needsAttention(ctx),
              await tipsNeedAttention(ctx),
              await backupNeedsAttention(ctx)
            ),
            lookedUntil: await lookedUntil(ctx),
          }
        : {}),
    }
  },
})

export const storeChainConfig = internalMutation({
  args: {
    network: v.union(v.literal('TESTNET'), v.literal('MAINNET')),
    chainEpoch: v.string(),
    coreContractId: v.optional(v.string()),
    tabContractId: v.optional(v.string()),
    nftContractId: v.optional(v.string()),
    tokenContractId: v.optional(v.string()),
    minTip: v.optional(v.string()),
    feeBps: v.optional(v.number()),
    nftThreshold: v.optional(v.string()),
    nftThresholdToken: v.optional(v.string()),
    tabAcceptorKeys: v.optional(v.array(v.string())),
    tabSettlers: v.optional(v.array(v.string())),
    tabTokenContractId: v.optional(v.string()),
    tabStateReadAt: v.optional(v.number()),
    paused: v.object({
      core: v.optional(v.boolean()),
      tab: v.optional(v.boolean()),
      nft: v.optional(v.boolean()),
    }),
    lastError: v.optional(v.string()),
    /**
     * When the refresh began its reads. Stored as `refreshedAt`, so rows are
     * ordered by when their values were read, not by when they arrived.
     * Without it the store time is used. A time that is not a number, or is
     * later than now, counts as now: no refresh began in the future.
     */
    startedAt: v.optional(v.number()),
  },
  /**
   * `stored`: the refresh became the row. `tabStateMerged`: it began before
   * the stored one and was not stored, but its whole read of the Tab was
   * combined into the row (see the handler).
   */
  returns: v.object({ stored: v.boolean(), tabStateMerged: v.boolean() }),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query('chainConfig')
      .withIndex('by_network', (q) => q.eq('network', args.network))
      .first()
    const now = Date.now()
    /** A stored time is never in the future and always a number. */
    const pastTime = (value: number | undefined): number | undefined =>
      value === undefined || !Number.isFinite(value)
        ? undefined
        : Math.min(value, now)
    const { startedAt, tabStateReadAt: givenReadAt, ...values } = args
    const tabStateReadAt = pastTime(givenReadAt)
    const row = {
      ...values,
      ...(tabStateReadAt === undefined ? {} : { tabStateReadAt }),
      refreshedAt: pastTime(startedAt) ?? now,
    }
    // Two refreshes can overlap (the hourly one and one started by hand),
    // and the one that began first can arrive last. It never replaces the
    // stored one.
    if (existing && row.refreshedAt < existing.refreshedAt) {
      // Its read of the Tab can still be the newest whole one: the stored
      // refresh may have failed its Tab reads and kept parts from an older
      // refresh. Such a read is not thrown away. It is combined into the
      // row toward "not ready", because some stored parts may be newer than
      // it: paused if either says so, only the keys and role holders both
      // list, and the Tab's state counts as read when this refresh began.
      const wholeTabRead =
        tabStateReadAt !== undefined &&
        args.tabAcceptorKeys !== undefined &&
        args.tabSettlers !== undefined &&
        args.paused.tab !== undefined
      const sameSet =
        existing.chainEpoch === args.chainEpoch &&
        existing.coreContractId === args.coreContractId &&
        existing.tabContractId === args.tabContractId
      if (
        wholeTabRead &&
        sameSet &&
        (existing.tabStateReadAt === undefined ||
          tabStateReadAt > existing.tabStateReadAt)
      ) {
        const inBoth = (stored: string[] | undefined, read: string[]) =>
          stored === undefined
            ? read
            : read.filter((value) => stored.includes(value))
        await ctx.db.patch(existing._id, {
          tabAcceptorKeys: inBoth(
            existing.tabAcceptorKeys,
            args.tabAcceptorKeys!
          ),
          tabSettlers: inBoth(existing.tabSettlers, args.tabSettlers!),
          tabStateReadAt,
          paused: {
            ...existing.paused,
            tab: existing.paused.tab === true || args.paused.tab === true,
          },
        })
        return { stored: false, tabStateMerged: true }
      }
      return { stored: false, tabStateMerged: false }
    }
    if (!existing) {
      await ctx.db.insert('chainConfig', row)
    } else if (
      existing.coreContractId !== args.coreContractId ||
      existing.tabContractId !== args.tabContractId ||
      existing.chainEpoch !== args.chainEpoch
    ) {
      // A new contract set, or a new Tab: drop values read from the previous
      // one, so another Tab's keys or role holders never count.
      await ctx.db.replace(existing._id, row)
    } else {
      // Same set: a view that failed this time keeps its previous value.
      await ctx.db.patch(existing._id, {
        ...row,
        paused: { ...existing.paused, ...args.paused },
        lastError: args.lastError,
      })
    }
    return { stored: true, tabStateMerged: false }
  },
})

/** A contract read as the per-contract store takes it. */
const contractReadValidator = v.object({
  tabContractId: v.string(),
  tokenContractId: v.optional(v.string()),
  acceptorKeys: v.optional(v.array(v.string())),
  settlers: v.optional(v.array(v.string())),
  paused: v.optional(v.boolean()),
  lastError: v.optional(v.string()),
})

/**
 * Stores one refresh's reads of every balance contract
 * (`tabContractStates`), each by `mergeContractRead`: a refresh that began
 * before the stored one leaves it as it is, a failed read keeps its previous
 * value, and the state counts as read only when every part was read.
 * `startedAt` is when the refresh began its reads; a later or non-finite
 * time counts as now.
 */
export const storeTabContractStates = internalMutation({
  args: {
    network: v.union(v.literal('TESTNET'), v.literal('MAINNET')),
    chainEpoch: v.string(),
    startedAt: v.number(),
    reads: v.array(contractReadValidator),
  },
  returns: v.object({ stored: v.number() }),
  handler: async (ctx, args) => {
    const now = Date.now()
    const startedAt = Number.isFinite(args.startedAt)
      ? Math.min(args.startedAt, now)
      : now
    let stored = 0
    for (const read of args.reads) {
      const previous = await ctx.db
        .query('tabContractStates')
        .withIndex('by_contract', (q) =>
          q.eq('network', args.network).eq('tabContractId', read.tabContractId)
        )
        .unique()
      const kept: TabContractState | null = previous
        ? {
            network: previous.network,
            chainEpoch: previous.chainEpoch,
            tabContractId: previous.tabContractId,
            ...(previous.tokenContractId === undefined
              ? {}
              : { tokenContractId: previous.tokenContractId }),
            ...(previous.acceptorKeys === undefined
              ? {}
              : { acceptorKeys: previous.acceptorKeys }),
            ...(previous.settlers === undefined
              ? {}
              : { settlers: previous.settlers }),
            ...(previous.paused === undefined
              ? {}
              : { paused: previous.paused }),
            ...(previous.stateReadAt === undefined
              ? {}
              : { stateReadAt: previous.stateReadAt }),
            refreshedAt: previous.refreshedAt,
            ...(previous.lastError === undefined
              ? {}
              : { lastError: previous.lastError }),
          }
        : null
      // A refresh that began before the stored one never replaces it,
      // whatever epoch either was read for.
      if (previous && startedAt < previous.refreshedAt) continue
      const next = mergeContractRead(
        kept,
        { tabContractId: read.tabContractId },
        { network: args.network, chainEpoch: args.chainEpoch },
        read,
        startedAt
      )
      // An older refresh: the stored row stands.
      if (next === kept) continue
      if (previous) await ctx.db.replace(previous._id, next)
      else await ctx.db.insert('tabContractStates', next)
      stored++
    }
    return { stored }
  },
})

/**
 * Reads every balance contract that `BALANCE_CONTRACTS` lists
 * (`refreshTargets`) and stores one state per contract. Called only while
 * that setting is set. The contract named by `TAB_CONTRACT_ID`
 * takes the values the refresh already read for `chainConfig`; every other
 * contract is read here: `config()` (acceptor keys and token), its
 * `settler` role holders and its pause. Settings that disagree with
 * themselves store nothing and log one fixed line. Nothing on the tip path
 * reads these rows yet.
 */
async function refreshTokenContracts(
  ctx: ActionCtx,
  rpc: RpcClient,
  chain: ChainEnv,
  startedAt: number,
  first: {
    tabConfig: { acceptorKeys: string[]; token: string | undefined } | undefined
    tabSettlers: string[] | undefined
    pausedTab: boolean | undefined
    errors: string[]
  }
): Promise<void> {
  let targets: RefreshTarget[]
  try {
    targets = refreshTargets()
  } catch (error) {
    // The registry's messages name a token id or a setting, never a value.
    const data =
      error instanceof ConvexError
        ? (error.data as { message?: unknown } | undefined)
        : undefined
    console.error(
      JSON.stringify({
        code: 'CHAIN_BALANCE_CONTRACTS_INVALID',
        message: 'The balance contract settings disagree; nothing stored.',
        ...(typeof data?.message === 'string' ? { cause: data.message } : {}),
      })
    )
    return
  }
  if (targets.length === 0) return
  const reads: ContractRead[] = []
  for (const target of targets) {
    if (target.tabContractId === chain.tabContractId) {
      reads.push({
        tabContractId: target.tabContractId,
        ...(first.tabConfig?.token === undefined
          ? {}
          : { tokenContractId: first.tabConfig.token }),
        ...(first.tabConfig === undefined
          ? {}
          : { acceptorKeys: first.tabConfig.acceptorKeys }),
        ...(first.tabSettlers === undefined
          ? {}
          : { settlers: first.tabSettlers }),
        ...(first.pausedTab === undefined ? {} : { paused: first.pausedTab }),
        ...(first.errors.length ? { lastError: first.errors.join('; ') } : {}),
      })
      continue
    }
    const errors: string[] = []
    const attempt = async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn()
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error))
        return undefined
      }
    }
    const id = target.tabContractId
    const config = await attempt(() => readTabConfig(rpc, chain, id))
    if (config && config.token === undefined) {
      errors.push('config: token is not a contract address')
    }
    const settlers = await attempt(() =>
      readRoleMembers(rpc, chain, id, 'settler')
    )
    const paused = await attempt(async () =>
      Boolean(await readView(rpc, chain, id, 'paused'))
    )
    reads.push({
      tabContractId: id,
      ...(config?.token === undefined ? {} : { tokenContractId: config.token }),
      ...(config === undefined ? {} : { acceptorKeys: config.acceptorKeys }),
      ...(settlers === undefined ? {} : { settlers }),
      ...(paused === undefined ? {} : { paused }),
      ...(errors.length ? { lastError: errors.join('; ') } : {}),
    })
  }
  await ctx.runMutation(internal.chain.config.storeTabContractStates, {
    network: chain.network,
    chainEpoch: chain.chainEpoch,
    startedAt,
    reads,
  })
  if (chain.v2Enabled) {
    // One line per token and cause; the first contract's own lines above
    // stay as they were.
    const readiness = await ctx.runQuery(internal.chain.tokenReadiness.read, {})
    for (const token of readiness.tokens) {
      for (const cause of token.causes) {
        console.error(
          JSON.stringify({
            code: readinessLogCode(cause),
            source: 'refresh',
            tokenId: token.tokenId,
          })
        )
      }
    }
  }
}

/** Holders of an OpenZeppelin role, by `get_role_member_count` and index. */
async function readRoleMembers(
  rpc: RpcClient,
  chain: Pick<ChainEnv, 'passphrase'>,
  contractId: string,
  role: string
): Promise<string[]> {
  const symbol = xdr.ScVal.scvSymbol(role)
  const count = Number(
    await readView(rpc, chain, contractId, 'get_role_member_count', [symbol])
  )
  if (!Number.isInteger(count) || count < 0 || count > 50) {
    throw new Error(`get_role_member_count: ${count}`)
  }
  const members: string[] = []
  for (let i = 0; i < count; i++) {
    members.push(
      String(
        await readView(rpc, chain, contractId, 'get_role_member', [
          symbol,
          nativeToScVal(i, { type: 'u32' }),
        ])
      )
    )
  }
  return members
}

/** Simulates a read-only call and returns the native return value. */
export async function readView(
  rpc: RpcClient,
  chain: Pick<ChainEnv, 'passphrase'>,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = []
): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(VIEW_SOURCE, '0'), {
    fee: '100',
    networkPassphrase: chain.passphrase,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build()
  const result = await rpc.simulateTransaction(tx.toXdr())
  if (result.error || !result.retvalXdr) {
    throw new Error(`${method}: ${result.error ?? 'no return value'}`)
  }
  return scValToNative(xdr.ScVal.fromXdr(result.retvalXdr, 'base64'))
}

/**
 * Hourly cron. Does nothing until `CORE_CONTRACT_ID` is set. A failed view
 * keeps the previous value and records `lastError`.
 *
 * `stored` is false when a refresh that began later was stored first: this
 * one's values are not the row. `tabStateMerged` says its whole read of the
 * Tab was still combined into the row.
 */
export const refreshChainConfig = internalAction({
  args: {},
  handler: async (
    ctx
  ): Promise<{
    refreshed: boolean
    stored?: boolean
    tabStateMerged?: boolean
    errors?: string[]
  }> => {
    const chain = readChainEnv()
    if (!chain.coreContractId) return { refreshed: false }
    // Every value below is read at or after this moment. The store orders
    // refreshes by it, and it is the time the Tab's state counts as read.
    const startedAt = Date.now()
    const rpc = createBackendRpcClient()
    const errors: string[] = []
    // The errors of the Tab contract's own reads, for its per-contract row.
    const tabErrors: string[] = []
    const attempt = async <T>(
      fn: () => Promise<T>,
      own?: string[]
    ): Promise<T | undefined> => {
      try {
        return await fn()
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        errors.push(message)
        own?.push(message)
        return undefined
      }
    }

    const core = chain.coreContractId
    const minTip = chain.tokenContractId
      ? await attempt(async () =>
          String(
            await readView(rpc, chain, core, 'min_tip', [
              new Address(chain.tokenContractId!).toScVal(),
            ])
          )
        )
      : undefined
    const feeBps = await attempt(async () =>
      Number(await readView(rpc, chain, core, 'fee_bps'))
    )
    const paused = {
      core: await attempt(async () =>
        Boolean(await readView(rpc, chain, core, 'paused'))
      ),
      ...(chain.tabContractId
        ? {
            tab: await attempt(
              async () =>
                Boolean(
                  await readView(rpc, chain, chain.tabContractId!, 'paused')
                ),
              tabErrors
            ),
          }
        : {}),
      ...(chain.nftContractId
        ? {
            nft: await attempt(async () =>
              Boolean(
                await readView(rpc, chain, chain.nftContractId!, 'paused')
              )
            ),
          }
        : {}),
    }
    // Tab tip readiness compares TAB_SETTLER_SECRET with these.
    const tabSettlers = chain.tabContractId
      ? await attempt(
          () => readRoleMembers(rpc, chain, chain.tabContractId!, 'settler'),
          tabErrors
        )
      : undefined
    const threshold = chain.nftContractId
      ? await attempt(async () => {
          const value = await readView(
            rpc,
            chain,
            chain.nftContractId!,
            'threshold'
          )
          return Array.isArray(value)
            ? { token: String(value[0]), amount: String(value[1]) }
            : { token: undefined, amount: String(value) }
        })
      : undefined
    const nftThreshold = threshold?.amount
    const nftThresholdToken = threshold?.token

    const tabConfig = chain.tabContractId
      ? await attempt(
          () => readTabConfig(rpc, chain, chain.tabContractId!),
          tabErrors
        )
      : undefined
    const tabAcceptorKeys = tabConfig?.acceptorKeys
    // What the Tab holds, from its own config. Readiness compares it with
    // TOKEN_CONTRACT_ID (cause `token_mismatch`, logged below with the other
    // causes), and so does the per-token check (`stateFromChainConfig`).
    // A view that failed, or answered with a token that is not a contract
    // address, keeps the stored token. Such a refresh does not count as a
    // whole read of the Tab (`tabStateReadAt` below), so a kept mismatch
    // keeps refusing and a kept good token ages out to `config_missing`.
    const tabTokenContractId = tabConfig?.token
    const tokenUnread =
      tabConfig !== undefined && tabTokenContractId === undefined
    if (tokenUnread) {
      errors.push('config: token is not a contract address')
      tabErrors.push('config: token is not a contract address')
    }
    // Every part of the Tab's state that readiness uses was read in this
    // refresh: it counts as read when the refresh began.
    const tabStateReadAt =
      tabAcceptorKeys !== undefined &&
      !tokenUnread &&
      tabSettlers !== undefined &&
      paused.tab !== undefined
        ? startedAt
        : undefined
    // Acceptance refuses on a mismatch (tabs.submitTip); this makes it visible.
    if (tabAcceptorKeys) {
      let acceptor: string | null = null
      try {
        acceptor = loadAcceptor().publicKey
      } catch (error) {
        // With settlement off, acceptance is off and there is nothing to
        // check. With it on, a missing or malformed secret refuses every tab
        // tip (TAB_ACCEPTOR_UNAVAILABLE), so report it here too. The message
        // is fixed text: it never holds the secret.
        if (process.env.SETTLEMENT_ENABLED?.trim() === 'true') {
          const message = acceptorErrorMessage(error)
          console.error(
            JSON.stringify({ code: 'TAB_ACCEPTOR_UNAVAILABLE', message })
          )
          errors.push(`TAB_ACCEPTOR_UNAVAILABLE: ${message}`)
        }
      }
      if (acceptor && !tabAcceptorKeys.includes(acceptor)) {
        console.error(
          JSON.stringify({
            code: 'TAB_ACCEPTOR_MISMATCH',
            acceptor,
            tabAcceptorKeys,
          })
        )
      }
    }

    const defined = <T extends Record<string, unknown>>(o: T) =>
      Object.fromEntries(
        Object.entries(o).filter(([, value]) => value !== undefined)
      ) as Partial<T>
    const outcome: { stored: boolean; tabStateMerged: boolean } =
      await ctx.runMutation(internal.chain.config.storeChainConfig, {
        network: chain.network,
        chainEpoch: chain.chainEpoch,
        ...defined({
          coreContractId: chain.coreContractId ?? undefined,
          tabContractId: chain.tabContractId ?? undefined,
          nftContractId: chain.nftContractId ?? undefined,
          tokenContractId: chain.tokenContractId ?? undefined,
          minTip,
          feeBps,
          nftThreshold,
          nftThresholdToken,
          tabAcceptorKeys,
          tabSettlers,
          tabTokenContractId,
          tabStateReadAt,
          lastError: errors.length
            ? errors.join('; ').slice(0, 500)
            : undefined,
        }),
        paused: defined(paused),
        startedAt,
      })
    if (chain.v2Enabled) {
      // One line per cause, with its own code; never a secret or a key.
      const readiness = await ctx.runQuery(internal.chain.tabReadiness.read, {})
      for (const cause of readiness.causes) {
        console.error(
          JSON.stringify({ code: readinessLogCode(cause), source: 'refresh' })
        )
      }
    }
    // Only a deployment that lists its balance contracts keeps a state per
    // contract: without BALANCE_CONTRACTS nothing more is read or written.
    // Last, and contained: a fault here never stops the lines above or the
    // refresh of chainConfig.
    if (process.env.BALANCE_CONTRACTS?.trim()) {
      try {
        // The first contract's values are the ones just read; no view is
        // read twice.
        await refreshTokenContracts(ctx, rpc, chain, startedAt, {
          tabConfig,
          tabSettlers,
          pausedTab: paused.tab,
          errors: tabErrors,
        })
      } catch {
        console.error(
          JSON.stringify({
            code: 'CHAIN_CONTRACT_STATES_FAILED',
            message: 'The per-contract Tab states were not stored.',
          })
        )
      }
    }
    return { refreshed: true, ...outcome, errors }
  },
})

/**
 * Tab `config()`: `acceptor_keys` as lowercase hex (current first), and
 * `token`, the token contract the Tab holds.
 */
async function readTabConfig(
  rpc: RpcClient,
  chain: Pick<ChainEnv, 'passphrase'>,
  tabContractId: string
): Promise<{ acceptorKeys: string[]; token: string | undefined }> {
  const config = (await readView(rpc, chain, tabContractId, 'config')) as {
    acceptor_keys?: unknown
    token?: unknown
  }
  if (!Array.isArray(config.acceptor_keys)) {
    throw new Error('config: acceptor_keys is not a list')
  }
  const acceptorKeys = config.acceptor_keys.map((key) => {
    if (!(key instanceof Uint8Array) || key.length !== 32) {
      throw new Error('config: acceptor key is not 32 bytes')
    }
    return bytesToHex(key)
  })
  // A token that does not read as a contract address is left unread. The
  // refresh then keeps the stored token and does not count the Tab as read
  // whole.
  const token =
    typeof config.token === 'string' && StrKey.isValidContract(config.token)
      ? config.token
      : undefined
  return { acceptorKeys, token }
}

/** The fixed message of an acceptor refusal; never the secret. */
function acceptorErrorMessage(error: unknown): string {
  if (error instanceof ConvexError) {
    const data = error.data as { message?: unknown } | undefined
    if (typeof data?.message === 'string') return data.message
  }
  return error instanceof Error ? error.message : 'acceptor unavailable'
}

/**
 * Check of the saved acceptor secret before v2 is switched on. It derives the public key from `TAB_ACCEPTOR_SECRET`
 * exactly as acceptance does (`acceptorPublicKeyHex`), reads the Tab contract's
 * `acceptor_keys` now, and compares them. It works with settlement on or
 * off. It returns the public key and the listed keys only, never the secret,
 * and writes nothing.
 *
 * `status`: `listed` (ready), `not_listed` (a valid seed of another key),
 * `malformed` (acceptance would refuse with `TAB_ACCEPTOR_UNAVAILABLE`),
 * `unset`, or `keys_unread` (no Tab contract set, or the view failed).
 * `whitespace` is true when the saved value has white space around it;
 * acceptance trims it, but the runbook's field check does not allow it.
 */
export const checkAcceptor = internalAction({
  args: {},
  returns: v.object({
    status: v.union(
      v.literal('listed'),
      v.literal('not_listed'),
      v.literal('malformed'),
      v.literal('unset'),
      v.literal('keys_unread')
    ),
    publicKey: v.union(v.string(), v.null()),
    acceptorKeys: v.union(v.array(v.string()), v.null()),
    whitespace: v.boolean(),
    error: v.optional(v.string()),
  }),
  handler: async () => {
    assertBackendTestnet()
    const secret = process.env.TAB_ACCEPTOR_SECRET ?? ''
    const whitespace = secret !== secret.trim()
    if (!secret.trim()) {
      return {
        status: 'unset' as const,
        publicKey: null,
        acceptorKeys: null,
        whitespace,
      }
    }
    let publicKey: string
    try {
      publicKey = acceptorPublicKeyHex(secret)
    } catch (error) {
      return {
        status: 'malformed' as const,
        publicKey: null,
        acceptorKeys: null,
        whitespace,
        error: acceptorErrorMessage(error),
      }
    }
    const chain = readChainEnv()
    if (!chain.tabContractId) {
      return {
        status: 'keys_unread' as const,
        publicKey,
        acceptorKeys: null,
        whitespace,
        error: 'TAB_CONTRACT_ID is not set',
      }
    }
    let acceptorKeys: string[]
    try {
      acceptorKeys = (
        await readTabConfig(
          createBackendRpcClient(),
          chain,
          chain.tabContractId
        )
      ).acceptorKeys
    } catch (error) {
      return {
        status: 'keys_unread' as const,
        publicKey,
        acceptorKeys: null,
        whitespace,
        error: error instanceof Error ? error.message : String(error),
      }
    }
    return {
      status: acceptorKeys.includes(publicKey)
        ? ('listed' as const)
        : ('not_listed' as const),
      publicKey,
      acceptorKeys,
      whitespace,
    }
  },
})
