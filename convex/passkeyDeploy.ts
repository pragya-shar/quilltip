'use node'
/**
 * Deploys a verified passkey's account (scheduled by `passkeys.createAccount`
 * and `passkeys.attachPasskey`, by a retry, by the check of a first attempt
 * run inside the first grant's request, and by the sweep of attempts that
 * died; or run by that first grant itself, `practice.grantFirst`). The
 * decisions are in `lib/passkey/deploy.ts`; this file wires testnet RPC and
 * the sponsor.
 *
 * Settings, shared with the sponsor: `SPONSOR_ACCOUNT_WASM_HASH` (the
 * allowlisted account code), `SPONSOR_ACCOUNT_VERIFIER` (the verifier
 * contract the signer names), and `SPONSOR_PUBLIC_KEY` (the sponsor, which
 * is the deployer).
 */
import {
  Contract,
  StrKey,
  TransactionBuilder,
  hash,
  rpc,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from '@stellar/stellar-sdk'
import { v } from 'convex/values'
import { internal } from './_generated/api'
import { internalAction, type ActionCtx } from './_generated/server'
import type { Id } from './_generated/dataModel'
import { readChainEnv } from './lib/chain/env'
import { sponsorAccountDeploy, type AskBounds } from './sponsor'
import { noteStage } from './lib/firstTipStages'
import { freshProcess } from './lib/nodeProcess'
import {
  constructorArgsHash,
  newAccountSalt,
  type AccountCode,
} from './lib/passkey/account'
import { pause, stoppable } from './lib/sponsor/run'
import { NOT_QUEUED_PAUSE_MS } from './lib/sponsor/turns'
import {
  lookAtDeploy,
  runAccountDeploy,
  type Creation,
  type DeployChain,
  type DeployOutcome,
  LAND_MARGIN_MS,
  NOT_LANDED,
  NOT_QUEUED,
} from './lib/passkey/deploy'

class ConfigError extends Error {
  code = 'PASSKEY_CONFIG_INVALID'
}

/** Transactions per page when the node's history is searched by ledger. */
const PAGE = 200
/** Pages searched for one ledger before giving up (a ledger holds fewer). */
const MAX_PAGES = 10
/** Sends of one attempt while the node does not queue them, about as long as
 * it keeps the transaction that is in the way. */
const MAX_SENDS = 8

function accountCode(passphrase: string): AccountCode {
  const wasmHash = process.env.SPONSOR_ACCOUNT_WASM_HASH?.trim().toLowerCase()
  const verifier = process.env.SPONSOR_ACCOUNT_VERIFIER?.trim()
  const deployer = process.env.SPONSOR_PUBLIC_KEY?.trim()
  if (!wasmHash || !/^[0-9a-f]{64}$/.test(wasmHash)) {
    throw new ConfigError('SPONSOR_ACCOUNT_WASM_HASH is not set.')
  }
  if (!verifier || !StrKey.isValidContract(verifier)) {
    throw new ConfigError('SPONSOR_ACCOUNT_VERIFIER is not a contract.')
  }
  if (!deployer || !StrKey.isValidEd25519PublicKey(deployer)) {
    throw new ConfigError('SPONSOR_PUBLIC_KEY is not an account address.')
  }
  return { wasmHash, verifier, passphrase, deployer }
}

/** The `CreateContractV2` of `contractId` in a transaction envelope, if any. */
function creationIn(
  envelopeXdr: string,
  contractId: string,
  passphrase: string
): xdr.HostFunction | null {
  let tx: Transaction | FeeBumpTransaction
  try {
    tx = TransactionBuilder.fromXDR(envelopeXdr, passphrase)
  } catch {
    return null
  }
  const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx
  for (const op of inner.operations) {
    if (op.type !== 'invokeHostFunction') continue
    const u = op.func as unknown as {
      type: string
      value: { contractIdPreimage: xdr.ContractIdPreimage }
    }
    if (u.type !== 'hostFunctionTypeCreateContractV2') continue
    const id = xdr.HashIdPreimage.envelopeTypeContractId(
      new xdr.HashIdPreimageContractId({
        networkId: hash(Buffer.from(passphrase)),
        contractIdPreimage: u.value.contractIdPreimage,
      } as never)
    )
    if (StrKey.encodeContract(hash(Buffer.from(id.toXDR()))) === contractId) {
      return op.func
    }
  }
  return null
}

function rpcChain(
  server: rpc.Server,
  passphrase: string,
  ourHashes: (contractId: string) => Promise<string[]>,
  landing: (
    contractId: string
  ) => Promise<{ until: number; hashes: string[] } | null>,
  deploy: DeployChain['sponsorDeploy']
): DeployChain {
  const envelope = (t: unknown) =>
    String((t as { envelopeXdr: unknown }).envelopeXdr)
  return {
    async instanceLedger(contractId) {
      // The instance entry is the contract's footprint; none = not deployed.
      const res = await server.getLedgerEntries(
        new Contract(contractId).getFootprint()
      )
      return res.entries[0]?.lastModifiedLedgerSeq ?? null
    },
    async ourCreation(contractId) {
      let unavailable = false
      for (const txHash of await ourHashes(contractId)) {
        const got = await server.getTransaction(txHash)
        if (got.status === rpc.Api.GetTransactionStatus.NOT_FOUND) {
          unavailable = true
          continue
        }
        if (got.status !== rpc.Api.GetTransactionStatus.SUCCESS) continue
        const func = creationIn(envelope(got), contractId, passphrase)
        if (func) return { hash: txHash, ledger: got.ledger, func }
      }
      return unavailable ? 'unavailable' : null
    },
    async creationsOf(contractId, ledger) {
      const out: Creation[] = []
      let cursor: string | undefined
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await server.getTransactions(
          cursor
            ? { pagination: { cursor, limit: PAGE } }
            : { startLedger: ledger, pagination: { limit: PAGE } }
        )
        let past = false
        for (const t of res.transactions) {
          if (t.ledger > ledger) {
            past = true
            break
          }
          if (t.ledger !== ledger || t.status !== 'SUCCESS') continue
          const func = creationIn(envelope(t), contractId, passphrase)
          if (func) out.push({ hash: t.txHash, ledger: t.ledger, func })
        }
        if (past || res.transactions.length < PAGE || !res.cursor) break
        cursor = res.cursor
      }
      return out
    },
    async landingUntil(contractId) {
      return (await landing(contractId))?.until ?? null
    },
    async landedFailed(contractId) {
      const hashes = (await landing(contractId))?.hashes ?? []
      if (!hashes.length) return false
      for (const txHash of hashes) {
        try {
          const got = await server.getTransaction(txHash)
          if (got.status !== rpc.Api.GetTransactionStatus.FAILED) return false
        } catch {
          return false
        }
      }
      return true
    },
    sponsorDeploy: deploy,
  }
}

/**
 * `firstOnly`: the run scheduled for a new address, which claims the first
 * attempt only. `takeover`: the attempt a stopped run inside a request left
 * (`passkeyAccountStore.checkInlineDeploy`). `after`: the sweep's hourly one
 * for an account that had this many attempts. None: a retry, the sweep, or
 * the person's own retry.
 */
export const deploy = internalAction({
  args: {
    rowId: v.id('passkeyCredentials'),
    firstOnly: v.optional(v.boolean()),
    takeover: v.optional(v.number()),
    /** With `takeover`: the address that attempt held. */
    contractId: v.optional(v.string()),
    after: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const fresh = freshProcess()
    await deployAccount(ctx, args.rowId, {
      fresh,
      firstOnly: args.firstOnly,
      after: args.after,
      ...(args.takeover !== undefined
        ? { takeover: { attempt: args.takeover, contractId: args.contractId } }
        : {}),
    })
  },
})

/**
 * A look at the deploy an attempt waits for (scheduled by
 * `passkeyAccountStore.finishDeploy`): it sends nothing and is no attempt.
 * Landed: recorded for that attempt. Still able to land: another look.
 * Its time bound passed: the attempt fails with `NOT_LANDED`, and a new
 * one sends again at once. A read that fails is a look that saw nothing.
 */
export const look = internalAction({
  args: {
    rowId: v.id('passkeyCredentials'),
    contractId: v.string(),
    attempt: v.number(),
  },
  handler: async (ctx, args) => {
    const target = await ctx.runQuery(
      internal.passkeyAccountStore.waitingTarget,
      args
    )
    if (!target) return
    let outcome: DeployOutcome
    let code: AccountCode | null = null
    try {
      const chain = readChainEnv()
      code = accountCode(chain.passphrase)
      const server = new rpc.Server(chain.rpcUrl, {
        allowHttp: chain.rpcUrl.startsWith('http://'),
        timeout: LOOK_READ_MS,
      })
      outcome = await lookAtDeploy(
        chainFor(ctx, server, chain.passphrase, async () => {
          throw new Error('A look sends nothing.')
        }),
        target,
        code
      )
    } catch {
      outcome =
        Date.now() < target.waitingUntil + LAND_MARGIN_MS
          ? { kind: 'waiting', until: target.waitingUntil }
          : { kind: 'failed', error: NOT_LANDED, retry: true }
    }
    await finish(ctx, args.rowId, target, outcome, code)
  },
})

/**
 * One deploy attempt of a passkey's account, in the caller's action: the
 * scheduled `deploy`, or the first grant beside its gift with `ask`
 * (`practice.grantFirst`, when no run has claimed the first attempt yet).
 * The claim lets one run hold the row; a run that finds it held does
 * nothing. Never throws for a deploy that fails: the outcome is recorded on
 * the row, with its retry.
 *
 * With `ask`, the run claims the first attempt only, is bounded by the
 * request that waits for it (`AskBounds`), and its claim schedules the
 * check that takes it over if it stops before recording its outcome.
 */
export async function deployAccount(
  ctx: ActionCtx,
  rowId: Id<'passkeyCredentials'>,
  opts: {
    firstOnly?: boolean
    takeover?: { attempt: number; contractId?: string }
    after?: number
    ask?: AskBounds
    /** A scheduled run: whether it is its process's first call. */
    fresh?: boolean
  } = {}
): Promise<void> {
  // The request ended before this run began: the scheduled run claims it.
  if (opts.ask?.stop.aborted) return
  // Read and claim in one step: this attempt now holds the row at exactly
  // this address, and every write below names it.
  const target = await ctx.runMutation(
    internal.passkeyAccountStore.claimDeploy,
    {
      rowId,
      ...(opts.ask ? { firstOnly: true, inline: true } : {}),
      ...(opts.firstOnly ? { firstOnly: true } : {}),
      ...(opts.takeover
        ? {
            takeover: opts.takeover.attempt,
            contractId: opts.takeover.contractId,
          }
        : {}),
      ...(opts.after !== undefined ? { after: opts.after } : {}),
    }
  )
  if (!target) {
    // The scheduled first run found the attempt taken (by the first grant's
    // ask, which starts it at once), or the row gone or linked to a wallet.
    // Its time shows when that run began, its cold start included.
    if (opts.firstOnly) noteStage('deploy_claim_lost')
    return
  }
  noteStage('deploy_start', opts.fresh)
  let outcome: DeployOutcome
  let code: AccountCode | null = null
  try {
    const chain = readChainEnv()
    if (chain.passphrase !== target.network) {
      throw new ConfigError('The account was made for another network.')
    }
    code = accountCode(chain.passphrase)
    const server = new rpc.Server(chain.rpcUrl, {
      allowHttp: chain.rpcUrl.startsWith('http://'),
      ...(opts.ask ? { timeout: opts.ask.readTimeoutMs } : {}),
    })
    const deployChain = chainFor(
      ctx,
      opts.ask ? stoppable(server, opts.ask.stop) : server,
      chain.passphrase,
      (payload) => sponsorAccountDeploy(ctx, payload, opts.ask)
    )
    for (let sends = 1; ; sends++) {
      outcome = await runAccountDeploy(deployChain, target, code)
      // Not queued: another transaction of the sponsor's is in the way until
      // the next ledger, one that takes no turn (`lib/sponsor/turns.ts`).
      const again =
        outcome.kind === 'failed' &&
        outcome.error === NOT_QUEUED &&
        sends < MAX_SENDS &&
        !(opts.ask && Date.now() + NOT_QUEUED_PAUSE_MS >= opts.ask.signBy)
      if (!again) break
      await pause(NOT_QUEUED_PAUSE_MS, opts.ask?.stop)
      // Nothing is sent for a request that has ended: the next one in the
      // line does not wait for this pause.
      if (opts.ask?.stop.aborted) break
    }
  } catch (error) {
    // A setting no retry can fix stops; anything else (the network, the
    // node) is tried again, under the attempt ceiling.
    const config = error instanceof ConfigError
    outcome = {
      kind: 'failed',
      error: config ? error.code : 'DEPLOY_FAILED',
      retry: !config,
    }
  }
  // A first attempt that the request's end stopped before it signed is given
  // back, so the scheduled run starts it again at once with no retry delay.
  // The mutation gives it back only while no deploy of ours to this address
  // was signed; otherwise the outcome is recorded as usual.
  if (
    opts.ask &&
    outcome.kind === 'failed' &&
    outcome.retry &&
    (opts.ask.stop.aborted || Date.now() >= opts.ask.signBy) &&
    (await ctx.runMutation(internal.passkeyAccountStore.giveBackInline, {
      rowId,
      contractId: target.contractId,
    }))
  ) {
    noteStage('deploy_given_back')
    return
  }
  await finish(ctx, rowId, target, outcome, code)
}

/** A look's bound per read. */
const LOOK_READ_MS = 5_000

/** The chain as a deploy or a look sees it, with the sponsor's own records. */
function chainFor(
  ctx: ActionCtx,
  server: rpc.Server,
  passphrase: string,
  deploy: DeployChain['sponsorDeploy']
): DeployChain {
  const ours = (contractId: string) =>
    ctx.runQuery(internal.passkeyAccountStore.ourDeploys, { contractId })
  return rpcChain(
    server,
    passphrase,
    async (contractId) => (await ours(contractId)).map((d) => d.txHash),
    async (contractId) => {
      const now = Date.now()
      const open = (await ours(contractId)).filter(
        (d) =>
          (d.status === 'pending' || d.status === 'sent') &&
          d.maxTime !== null &&
          d.maxTime * 1000 + LAND_MARGIN_MS > now
      )
      if (!open.length) return null
      return {
        until: Math.max(...open.map((d) => d.maxTime! * 1000)),
        hashes: open.map((d) => d.txHash),
      }
    },
    deploy
  )
}

/** One mutation applies the outcome, for this attempt only. */
async function finish(
  ctx: ActionCtx,
  rowId: Id<'passkeyCredentials'>,
  target: {
    contractId: string
    attempts: number
    credentialId: string
    publicKeyRaw: string
  },
  outcome: DeployOutcome,
  code: AccountCode | null
): Promise<void> {
  await ctx.runMutation(internal.passkeyAccountStore.finishDeploy, {
    rowId: rowId,
    contractId: target.contractId,
    attempt: target.attempts,
    outcome:
      outcome.kind === 'deployed'
        ? {
            ...outcome,
            birthWasmHash: code!.wasmHash,
            birthConstructorArgsHash: constructorArgsHash(
              target.credentialId,
              target.publicKeyRaw,
              code!.verifier
            ),
          }
        : outcome,
    salt: newAccountSalt(),
    deployer: code?.deployer ?? null,
  })
  if (outcome.kind === 'deployed') noteStage('deploy_recorded')
}
