'use node'
/**
 * The automatic collectible (docs/architecture/v2/06-app-integration.md,
 * section 6.3): the cron's run, and the minter key.
 *
 * Order of checks: `NFT_AUTO_MINT_ENABLED` is exactly `true`, then the testnet
 * guard and the contract IDs (`autoMintConfig`), and only then is
 * `NFT_MINTER_SECRET` read. The store reads all of them again before each
 * signature, before it stores an envelope and before each send, and compares the
 * minter with every other signing key. With the switch absent the run returns
 * before any other setting, lease, read, write or RPC call.
 */
import { Keypair, StrKey, rpc } from '@stellar/stellar-sdk'
import { ConvexError } from 'convex/values'
import { internal } from './_generated/api'
import type { Id } from './_generated/dataModel'
import { internalAction, type ActionCtx } from './_generated/server'
import { CHECK_RUN_MS, autoMintConfig } from './lib/chain/mintPolicy'
import { mintWorker } from './lib/chain/mintWorker'
import { createBackendRpcClient } from './lib/chain/rpc'
import { localKeySubmitter } from './lib/chain/settlementSubmitter'

type EnvLike = Record<string, string | undefined>

/** Reads `NFT_MINTER_SECRET`. Call only after `autoMintConfig` passed. */
export function minterKeypair(env: EnvLike = process.env): Keypair {
  const secret = env.NFT_MINTER_SECRET?.trim()
  if (!secret || !StrKey.isValidEd25519SecretSeed(secret)) {
    throw new ConvexError({
      code: 'NFT_MINTER_UNAVAILABLE',
      message: 'NFT_MINTER_SECRET is not a valid Stellar secret.',
    })
  }
  return Keypair.fromSecret(secret)
}

/**
 * Runs the checks asked for, each job once, until none is left or the time is
 * up. Returns how many ran. A check that throws is passed over, and the next
 * one runs.
 */
async function runChecks(ctx: ActionCtx, holder: string): Promise<number> {
  const store = internal.nftAutoMintStore
  const deadline = Date.now() + CHECK_RUN_MS
  const seen = new Set<Id<'nftAutoMints'>>()
  let checked = 0
  for (;;) {
    const listed = await ctx.runQuery(store.dueChecks, {})
    const due = listed.filter((jobId) => !seen.has(jobId))
    if (due.length === 0) return checked
    for (const jobId of due) {
      if (Date.now() >= deadline) return checked
      seen.add(jobId)
      let mayGoOn: boolean
      try {
        mayGoOn = await ctx.runMutation(store.check, { holder, jobId })
        if (mayGoOn) checked++
      } catch {
        mayGoOn = await ctx.runMutation(store.passOver, { holder, jobId })
      }
      if (!mayGoOn) return checked
    }
  }
}

type RunResult =
  | { status: 'disabled'; reason: string }
  | { status: 'skipped'; reason: string }
  | {
      status: 'ran'
      feed: string
      checked: number
      mint: 'sent' | 'waiting' | 'idle'
    }

export const run = internalAction({
  args: {},
  handler: async (ctx): Promise<RunResult> => {
    const config = autoMintConfig()
    if (!config.enabled) return { status: 'disabled', reason: config.reason }
    const { chain } = config
    const keypair = minterKeypair()
    const source = keypair.publicKey()
    const store = internal.nftAutoMintStore

    const holder = `minter-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const begun = await ctx.runMutation(store.begin, { holder, source })
    if (begun !== 'acquired') return { status: 'skipped', reason: begun }
    try {
      const rpcClient = createBackendRpcClient()
      const server = new rpc.Server(chain.rpcUrl)
      const { send, balance } = localKeySubmitter({
        keypair,
        passphrase: chain.passphrase,
        tabContractId: chain.tabContractId,
        server,
        rpcClient,
      })
      const worker = mintWorker({
        keypair,
        passphrase: chain.passphrase,
        server,
        rpcClient,
        submitter: { send, balance },
        work: () => ctx.runQuery(store.work, {}),
        advance: (jobId, change) =>
          ctx
            .runMutation(store.advance, { jobId, source, holder, change })
            .catch(() => {
              // The arguments hold a signed envelope: keep them out of logs.
              throw new Error('Automatic collectible update failed')
            }),
        maySend: (jobId, envelope) =>
          ctx.runMutation(store.maySend, {
            jobId,
            source,
            holder,
            ...envelope,
          }),
      })

      await worker.recover()
      const feed = await ctx.runMutation(store.feed, { holder })
      const checked = feed === 'read' ? await runChecks(ctx, holder) : 0
      return { status: 'ran', feed, checked, mint: await worker.dispatch() }
    } finally {
      await ctx.runMutation(store.end, { holder })
    }
  },
})
