/**
 * Guarded access to the Stellar network for the v2 deployment tool.
 *
 * - Every CLI call goes through scripts/lib/stellar-cli.ts with the
 *   Stellar-only guard, so the network, RPC URL and passphrase are always
 *   explicit and mainnet is always refused.
 * - Before every submission, `confirmNetwork` asks the RPC server for its
 *   passphrase and refuses unless it is the guarded one (testnet, or the local
 *   standalone network). A testnet-looking URL that serves another network
 *   is caught here.
 */
import { spawnSync } from 'child_process'
import { xdr } from '@stellar/stellar-sdk'

import { NetworkGuardError } from '../../lib/network-guard'
import { buildStellarCliCommand, runStellarCli } from '../../lib/stellar-cli'
import { resolveScriptStellarOnlyNetwork } from '../../lib/network-guard'
import { rpcErrorCode, txHash, txRecord } from './replies'

export const OPERATION = 'deploy-v2-testnet'

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015'
export const LOCAL_PASSPHRASE = 'Standalone Network ; February 2017'
const MAINNET_PASSPHRASE =
  'Public Global Stellar Network ; September 2015'.toLowerCase()

type EnvLike = Record<string, string | undefined>

export type DeployNetwork = {
  /** Guard operation name; the CLI wrapper runs the guard under it. */
  operation?: string
  network: 'TESTNET' | 'LOCAL'
  passphrase: string
  rpcUrl: string
  /** stellar.expert segment, or null on a local network. */
  explorer: 'testnet' | null
}

/** Runs the Stellar-only guard and returns the network to use. */
export function resolveDeployNetwork(
  env: EnvLike = process.env,
  operation: string = OPERATION
): DeployNetwork {
  const resolved = resolveScriptStellarOnlyNetwork(operation, env)
  const network = resolved.guard.network
  const expected = network === 'LOCAL' ? LOCAL_PASSPHRASE : TESTNET_PASSPHRASE
  if (resolved.passphrase !== expected) {
    throw new NetworkGuardError(operation, [
      {
        code: 'UNKNOWN_PASSPHRASE',
        message: `The resolved passphrase is not "${expected}".`,
      },
    ])
  }
  return {
    operation,
    network,
    passphrase: resolved.passphrase,
    rpcUrl: resolved.rpcUrl,
    explorer: network === 'TESTNET' ? 'testnet' : null,
  }
}

type RpcFetch = (url: string, init: RequestInit) => Promise<Response>

/** Guard operation name for a network context. */
export function operationOf(net: DeployNetwork): string {
  return net.operation ?? OPERATION
}

/**
 * A failed RPC read, as the method and a fixed category only: `transport`,
 * `http <status>`, `malformed` or `rpc error`, with its code only when JSON-RPC
 * reserves it. The fetch client and the
 * server can quote the RPC URL in any form, so their text is never kept.
 */
export class RpcError extends Error {
  constructor(method: string, category: string) {
    super(`${method}: ${category}`)
    this.name = 'RpcError'
  }
}

/**
 * One JSON-RPC call to the guarded RPC URL. A redirect and a reply that is
 * not HTTP 2xx are failures, whatever the body says. Throws only `RpcError`.
 */
export async function rpc<T>(
  net: DeployNetwork,
  method: string,
  params: unknown,
  fetcher: RpcFetch = fetch
): Promise<T> {
  let response: Response
  try {
    response = await fetcher(net.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      // Only the guarded host answers: a redirect is never followed.
      redirect: 'error',
    })
  } catch {
    throw new RpcError(method, 'transport')
  }
  if (!response.ok) throw new RpcError(method, `http ${response.status}`)
  let body: { result?: T | null; error?: { code?: unknown } } | null
  try {
    body = await response.json()
  } catch {
    throw new RpcError(method, 'malformed')
  }
  if (body?.error) {
    const code = rpcErrorCode(body.error.code)
    throw new RpcError(
      method,
      code === undefined ? 'rpc error' : `rpc error ${code}`
    )
  }
  if (body?.result === undefined || body.result === null)
    throw new RpcError(method, 'malformed')
  return body.result
}

/**
 * Asks the RPC server which network it serves. Refuses the mainnet
 * passphrase in any spelling, and any passphrase other than the guarded one.
 */
export async function confirmNetwork(
  net: DeployNetwork,
  fetcher: RpcFetch = fetch
): Promise<void> {
  const { passphrase } = await rpc<{ passphrase: string }>(
    net,
    'getNetwork',
    {},
    fetcher
  )
  if (typeof passphrase !== 'string')
    throw new RpcError('getNetwork', 'malformed')
  const loose = passphrase.normalize('NFKC').replace(/\s+/g, ' ').trim()
  if (loose.toLowerCase() === MAINNET_PASSPHRASE) {
    throw new NetworkGuardError(operationOf(net), [
      {
        code: 'MAINNET_PASSPHRASE',
        message:
          'The RPC server serves Stellar mainnet. Nothing was submitted.',
      },
    ])
  }
  if (passphrase !== net.passphrase) {
    throw new NetworkGuardError(operationOf(net), [
      {
        code: 'UNKNOWN_PASSPHRASE',
        message: `The RPC server does not serve "${net.passphrase}". Nothing was submitted.`,
      },
    ])
  }
}

export async function latestLedger(net: DeployNetwork): Promise<number> {
  const result = await rpc<{ sequence: number }>(net, 'getLatestLedger', {})
  return result.sequence
}

export type TxRecord = {
  hash: string
  ledger: number
  /** Fee charged, in stroops. */
  feeCharged: string
}

/** A submitted transaction that failed, or whose outcome was not read. */
export class TransactionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TransactionError'
  }
}

const RECEIPT_TRIES = 20

/** The results of a transaction that succeeded, alone or in a fee bump. */
const SUCCESS_RESULTS = ['txSuccess', 'txFeeBumpInnerSuccess']

/** What a result XDR says; undefined when it does not decode. */
export function resultOf(
  resultXdr: unknown
): { succeeded: boolean; feeCharged: string } | undefined {
  if (typeof resultXdr !== 'string') return undefined
  try {
    // SDK 17 decodes an XDR union to `{ type, value }`.
    const { feeCharged, result } = xdr.TransactionResult.fromXDR(
      resultXdr,
      'base64'
    ) as unknown as { feeCharged: unknown; result: { type: string } }
    return {
      succeeded: SUCCESS_RESULTS.includes(result.type),
      feeCharged: String(feeCharged),
    }
  } catch {
    return undefined
  }
}

/**
 * Status, ledger and charged fee of a submitted transaction. The transaction
 * is already sent, so a refused reply, a receipt with a field that is not what
 * it must be, or a status that its own result contradicts counts as "not yet",
 * like a receipt the server does not hold. At the bound the error gives the
 * hash.
 */
export async function transactionRecord(
  net: DeployNetwork,
  hash: string
): Promise<TxRecord> {
  for (let attempt = 0; attempt < RECEIPT_TRIES; attempt++) {
    const tx = await rpc<{
      status?: unknown
      ledger?: unknown
      resultXdr?: unknown
    }>(net, 'getTransaction', { hash }).catch((error: unknown) => {
      if (error instanceof RpcError) return null
      throw error
    })
    const result = resultOf(tx?.resultXdr)
    const record = txRecord({
      hash,
      ledger: tx?.ledger,
      feeCharged: result?.feeCharged,
    })
    if (record && result) {
      if (tx?.status === 'SUCCESS' && result.succeeded) return record
      if (tx?.status === 'FAILED' && !result.succeeded)
        throw new TransactionError(`Transaction ${hash} failed`)
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new TransactionError(
    `Transaction ${hash} was submitted, but its outcome is unread: no receipt in ${RECEIPT_TRIES} tries. Look it up by its hash before sending anything again.`
  )
}

export type CliResult = { stdout: string; txHash: string | null }

/** Arguments the CLI needs to find identities in the set's key directory. */
export type CliContext = { net: DeployNetwork; configDir: string; env: EnvLike }

const SIGNING_LINE = /Signing transaction:(.*)/g

/**
 * The hash on the CLI's signing line; null when it signed nothing. The line's
 * whole text must be the hash: a longer one is never cut to fit.
 */
function signedHash(command: string, stderr: string): string | null {
  const hashes = [...stderr.matchAll(SIGNING_LINE)].map((m) => m[1]!.trim())
  if (hashes.some((hash) => txHash(hash) === undefined))
    throw new TransactionError(
      `${command}: submission outcome uncertain: the CLI signed a transaction but gave no valid hash for it. Check the network before sending anything again.`
    )
  return hashes[0] ?? null
}

/** Builds the guarded command without running it (tests and dry runs). */
export function cliCommand(ctx: CliContext, args: string[]) {
  return buildStellarCliCommand(
    operationOf(ctx.net),
    withConfigDir(args, ctx.configDir),
    ctx.env,
    'stellar-only'
  )
}

function withConfigDir(args: string[], configDir: string): string[] {
  const end = args.indexOf('--')
  const options = end === -1 ? args : args.slice(0, end)
  const rest = end === -1 ? [] : args.slice(end)
  return [...options, '--config-dir', configDir, ...rest]
}

/**
 * Runs a guarded CLI command. Output is returned, never printed, so a command
 * that shows a secret (`keys show`) cannot leak it into logs. Only a call that
 * submits reads the signing line: what a read writes to stderr never decides
 * whether its answer counts, and its `txHash` is null.
 */
export function cli(ctx: CliContext, args: string[]): CliResult {
  return runCli(ctx, args, false)
}

function runCli(ctx: CliContext, args: string[], submits: boolean): CliResult {
  const command = `stellar ${args.slice(0, 2).join(' ')}`
  const result = runStellarCli(
    operationOf(ctx.net),
    withConfigDir(args, ctx.configDir),
    {
      env: ctx.env,
      scope: 'stellar-only',
    }
  )
  if (result.error) throw result.error
  // Before the exit code: a failed command can have sent what it signed.
  const hash = submits ? signedHash(command, result.stderr ?? '') : null
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').split('\n').slice(-6).join('\n')
    throw new Error(`${command} failed:\n${stderr}`)
  }
  return { stdout: (result.stdout ?? '').trim(), txHash: hash }
}

/** Key subcommands that read the local key store and never use a network. */
const OFFLINE_KEY_COMMANDS = new Set(['address', 'show'])

/**
 * Runs `stellar keys address|show` against the set's config directory. These
 * subcommands take no network flags and contact no server. Output is returned,
 * never printed.
 */
export function cliOffline(ctx: CliContext, args: string[]): string {
  if (args[0] !== 'keys' || !OFFLINE_KEY_COMMANDS.has(args[1] ?? '')) {
    throw new Error(
      `stellar ${args.slice(0, 2).join(' ')} is not an offline key command`
    )
  }
  const result = spawnSync(
    'stellar',
    [...args, '--config-dir', ctx.configDir],
    {
      encoding: 'utf8',
      env: { ...ctx.env, NO_COLOR: '1' } as unknown as NodeJS.ProcessEnv,
    }
  )
  if (result.error) throw result.error
  if (result.status !== 0)
    throw new Error(`stellar ${args.slice(0, 2).join(' ')} failed`)
  return (result.stdout ?? '').trim()
}

/**
 * Submits a transaction through the CLI after confirming the RPC network, and
 * returns its record.
 */
export async function submit(
  ctx: CliContext,
  args: string[]
): Promise<CliResult & { tx: TxRecord }> {
  await confirmNetwork(ctx.net)
  const result = runCli(ctx, args, true)
  if (!result.txHash) {
    throw new Error(
      `stellar ${args.slice(0, 2).join(' ')} reported no transaction`
    )
  }
  return { ...result, tx: await transactionRecord(ctx.net, result.txHash) }
}

/**
 * Like `submit`, for commands the CLI may finish without a transaction
 * (`contract upload` of a Wasm that is already installed). Returns `tx: null`
 * in that case.
 */
export async function submitIfNeeded(
  ctx: CliContext,
  args: string[]
): Promise<CliResult & { tx: TxRecord | null }> {
  await confirmNetwork(ctx.net)
  const result = runCli(ctx, args, true)
  return {
    ...result,
    tx: result.txHash ? await transactionRecord(ctx.net, result.txHash) : null,
  }
}

/** Simulates a contract call (no submission) and parses its JSON result. */
export function view<T = unknown>(
  ctx: CliContext,
  contractId: string,
  source: string,
  fn: string,
  args: string[] = []
): T {
  const { stdout } = cli(ctx, [
    'contract',
    'invoke',
    '--id',
    contractId,
    '--source',
    source,
    '--send=no',
    '--',
    fn,
    ...args,
  ])
  return (stdout === '' ? null : JSON.parse(stdout)) as T
}

export function explorerTx(net: DeployNetwork, hash: string): string | null {
  return net.explorer
    ? `https://stellar.expert/explorer/${net.explorer}/tx/${hash}`
    : null
}

export function explorerContract(
  net: DeployNetwork,
  id: string
): string | null {
  return net.explorer
    ? `https://stellar.expert/explorer/${net.explorer}/contract/${id}`
    : null
}
