'use node'
/**
 * Deploys a verified passkey's account (scheduled by `passkeys.createAccount`
 * and `passkeys.attachPasskey`). The decisions are in
 * `lib/passkey/deploy.ts`; this file wires testnet RPC and the sponsor.
 *
 * Settings, shared with the sponsor: `SPONSOR_ACCOUNT_WASM_HASH` (the
 * allowlisted account code), `SPONSOR_ACCOUNT_DEPLOYER` (must be the kit's
 * shared deployer), and `SPONSOR_ACCOUNT_VERIFIER` (the verifier contract
 * the signer names).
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
import { internalAction } from './_generated/server'
import { readChainEnv } from './lib/chain/env'
import {
  constructorArgsHash,
  kitDeployer,
  newAccountSalt,
  type AccountCode,
} from './lib/passkey/account'
import {
  runAccountDeploy,
  type Creation,
  type DeployChain,
} from './lib/passkey/deploy'

class ConfigError extends Error {
  code = 'PASSKEY_CONFIG_INVALID'
}

function accountCode(passphrase: string): AccountCode {
  const wasmHash = process.env.SPONSOR_ACCOUNT_WASM_HASH?.trim().toLowerCase()
  const verifier = process.env.SPONSOR_ACCOUNT_VERIFIER?.trim()
  const deployer = process.env.SPONSOR_ACCOUNT_DEPLOYER?.trim()
  if (!wasmHash || !/^[0-9a-f]{64}$/.test(wasmHash)) {
    throw new ConfigError('SPONSOR_ACCOUNT_WASM_HASH is not set.')
  }
  if (!verifier || !StrKey.isValidContract(verifier)) {
    throw new ConfigError('SPONSOR_ACCOUNT_VERIFIER is not a contract.')
  }
  if (deployer !== kitDeployer().publicKey()) {
    throw new ConfigError('SPONSOR_ACCOUNT_DEPLOYER is not the kit deployer.')
  }
  return { wasmHash, verifier, passphrase }
}

function rpcChain(
  server: rpc.Server,
  passphrase: string,
  deploy: DeployChain['sponsorDeploy']
): DeployChain {
  return {
    async latestLedger() {
      return (await server.getLatestLedger()).sequence
    },
    async instanceLedger(contractId) {
      // The instance entry is the contract's footprint; none = not deployed.
      const res = await server.getLedgerEntries(
        new Contract(contractId).getFootprint()
      )
      return res.entries[0]?.lastModifiedLedgerSeq ?? null
    },
    async creationsOf(contractId, ledger) {
      const out: Creation[] = []
      const res = await server.getTransactions({
        startLedger: ledger,
        pagination: { limit: 200 },
      })
      for (const t of res.transactions) {
        if (t.ledger !== ledger || t.status !== 'SUCCESS') continue
        let tx: Transaction | FeeBumpTransaction
        try {
          tx = TransactionBuilder.fromXDR(t.envelopeXdr, passphrase)
        } catch {
          continue
        }
        const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx
        for (const op of inner.operations) {
          if (op.type !== 'invokeHostFunction') continue
          const func = op.func
          const u = func as unknown as {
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
          const digest = hash(Buffer.from(id.toXDR()))
          if (StrKey.encodeContract(digest) === contractId) {
            out.push({ hash: t.txHash, ledger: t.ledger, func })
          }
        }
      }
      return out
    },
    sponsorDeploy: deploy,
  }
}

export const deploy = internalAction({
  args: { rowId: v.id('passkeyCredentials') },
  handler: async (ctx, args) => {
    const target = await ctx.runQuery(internal.passkeyAccountStore.target, {
      rowId: args.rowId,
    })
    if (!target || target.stage === 'deployed' || target.stage === 'conflict') {
      return
    }
    const claimed = await ctx.runMutation(
      internal.passkeyAccountStore.markDeploying,
      { rowId: args.rowId }
    )
    if (!claimed) return
    let outcome
    let code: AccountCode | null = null
    try {
      const chain = readChainEnv()
      if (chain.passphrase !== target.network) {
        throw new ConfigError('The account was made for another network.')
      }
      code = accountCode(chain.passphrase)
      const server = new rpc.Server(chain.rpcUrl, {
        allowHttp: chain.rpcUrl.startsWith('http://'),
      })
      outcome = await runAccountDeploy(
        rpcChain(server, chain.passphrase, (payload) =>
          ctx.runAction(internal.sponsor.deployAccount, payload)
        ),
        target,
        code
      )
    } catch (error) {
      const reason = error instanceof ConfigError ? error.code : 'DEPLOY_FAILED'
      outcome = { kind: 'failed' as const, error: reason, retry: false }
      console.warn('[passkeyDeploy] not deployed', { code: reason })
    }
    if (outcome.kind === 'deployed') {
      const recorded = await ctx.runMutation(
        internal.passkeyAccountStore.markDeployed,
        {
          rowId: args.rowId,
          txHash: outcome.txHash,
          ledger: outcome.ledger,
          birthWasmHash: code!.wasmHash,
          birthConstructorArgsHash: constructorArgsHash(
            target.credentialId,
            target.publicKeyRaw,
            code!.verifier
          ),
        }
      )
      if (recorded === 'address_in_use') {
        await ctx.runMutation(internal.passkeyAccountStore.replaceAddress, {
          rowId: args.rowId,
          salt: newAccountSalt(),
          reason: 'address_in_use',
        })
      }
      return
    }
    // A proven conflict costs the reader nothing: the same passkey gets a
    // new salt and a new address (at most MAX_ACCOUNT_ADDRESSES in all).
    if (
      outcome.kind === 'conflict' &&
      (await ctx.runMutation(internal.passkeyAccountStore.replaceAddress, {
        rowId: args.rowId,
        salt: newAccountSalt(),
        reason: outcome.reason,
      }))
    ) {
      return
    }
    await ctx.runMutation(internal.passkeyAccountStore.markFailed, {
      rowId: args.rowId,
      stage: outcome.kind === 'conflict' ? 'conflict' : 'failed',
      error: outcome.kind === 'conflict' ? outcome.reason : outcome.error,
      retry: outcome.kind === 'failed' && outcome.retry,
    })
  },
})
