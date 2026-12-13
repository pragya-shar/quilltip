'use node'
/**
 * The automatic collectible (docs/architecture/v2/06-app-integration.md,
 * section 6.3): the cron's run, and the minter key.
 *
 * Order of checks: the testnet guard, `NFT_AUTO_MINT_ENABLED=true` and the
 * contract IDs (`autoMintConfig`), and only then is `NFT_MINTER_SECRET` read.
 * With the switch absent the run returns before any lease, read, write or
 * RPC call.
 */
import { Keypair, StrKey, rpc } from '@stellar/stellar-sdk'
import { ConvexError } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction } from './_generated/server'
import { CHECK_RUN_MS, autoMintConfig, mintAlert } from './lib/chain/mintPolicy'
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
    if (begun !== 'acquired') {
      if (begun === 'minter_is_settler') mintAlert('NFT_MINTER_IS_SETTLER', {})
      return { status: 'skipped', reason: begun }
    }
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
        work: () => ctx.runQuery(store.work, { source }),
        advance: (jobId, change) =>
          ctx
            .runMutation(store.advance, { jobId, source, holder, change })
            .catch(() => {
              // The arguments hold a signed envelope: keep them out of logs.
              throw new Error('Automatic collectible update failed')
            }),
      })

      await worker.recover()
      const feed = await ctx.runMutation(store.feed, { holder })
      if (feed === 'token_mismatch') {
        mintAlert('NFT_AUTO_MINT_TOKEN_MISMATCH', {
          tabContractId: chain.tabContractId,
          nftContractId: chain.nftContractId,
        })
      }
      const deadline = Date.now() + CHECK_RUN_MS
      let checked = 0
      let more = feed === 'read'
      while (more && Date.now() < deadline) {
        const result = await ctx.runMutation(store.check, { holder })
        checked += result.checked
        more = result.more
      }
      return { status: 'ran', feed, checked, mint: await worker.dispatch() }
    } finally {
      await ctx.runMutation(store.end, { holder })
    }
  },
})
