/**
 * Deploys a balance contract for one more token of a contract set, from the
 * Tab Wasm the set already uploaded, and reads it back.
 *
 *   QUILLTIP_NETWORK_GUARD_OPT_IN=testnet NEXT_PUBLIC_STELLAR_NETWORK=TESTNET \
 *   NEXT_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org \
 *   NEXT_PUBLIC_NETWORK_PASSPHRASE='Test SDF Network ; September 2015' \
 *   bun scripts/contracts/deploy-token-tab.ts --set v3 --token usdc \
 *     --live-tab <contract id> --wasm-hash <code hash> \
 *     --keys-dir <directory outside the repo> [--submit]
 *
 * - `--live-tab` names the set's live XLM balance contract and is required.
 *   It must be the one in the set's record, so a wrong record file stops the
 *   tool. The plan prints it with the network and the class of the RPC
 *   setting (testnet or loopback), never its host.
 * - `--wasm-hash` names the code to deploy and is required. Before anything
 *   else touches the network or a key, a read-only check confirms it is the
 *   code the set's live XLM balance contract runs, and that the code lives
 *   more than 2,000,000 ledgers. A mismatch, a short lifetime or a failed
 *   read stops the tool, with or without `--submit`. The set's recorded
 *   upload is never used: the XLM balance contract may run newer code.
 * - Without `--submit` it sends nothing and is keyless: every read runs as a
 *   simulation with the deployer's public address (from the set's record)
 *   and an empty CLI configuration, so no identity or key file is reached.
 *   It prints the check, checks the token contract, prints the address the
 *   contract will have and its constructor values, and stops.
 * - With `--submit`, the same keyless checks run first. Only then does the
 *   tool touch the key directory: it confirms the deployer identity is the
 *   recorded deployer address, signs the deploy with it (one transaction),
 *   reads the contract back keylessly, and records it.
 * - Same guard as the main deployment tool: testnet or a local network
 *   only, and every submission first confirms the RPC server's passphrase.
 *   `--submit` also refuses a loopback RPC host. A dry run may read one, and
 *   its plan says so.
 * - A refusal about a record names the file and the field, never the value.
 * - The constructor values come from the token's registry entry
 *   (`lib/tokens/registry.ts`) and the set's deployment record: the same
 *   roles, treasury and acceptor key as the set's first balance contract.
 * - The record is `token-tabs.json` in the set's key directory. Only
 *   `--submit` writes it. It holds public data only, and its code hash is
 *   read from the new contract's own instance. A set has one balance
 *   contract per token: a record that holds another address refuses. A rerun
 *   finds a deployed contract by its address and deploys nothing twice. With
 *   `--submit`, an earlier pass is marked unread before any check, and is a
 *   pass again only when that run confirms it.
 * - A value from the RPC server or the CLI is stored or shown only when it
 *   fits the shape its call must answer with (`deploy-v2/replies.ts`).
 * - It prints the `BALANCE_CONTRACTS` value for the set. It sets nothing on
 *   any deployment and changes no app environment.
 *
 * Not done here: a trustline for the treasury (and for any wallet writer)
 * to an issued asset, which a first `claim` in that asset needs; and the
 * tipping contract's allowlist entry for the token.
 */
import { execFileSync } from 'child_process'

import { Address, StrKey, xdr } from '@stellar/stellar-sdk'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'fs'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'

import {
  LIVE_BACKEND_APPROVAL_ENV,
  LIVE_WINDOW_APPROVAL_ENV,
  NETWORK_GUARD_OPT_IN_ENV,
  isLocalUrl,
} from '../../convex/lib/networkGuard'
import { activeTokens, registryFor, tokenById } from '../../lib/tokens/registry'
import {
  NetworkGuardError,
  SCRIPT_PASSPHRASE_VARIABLES,
  SCRIPT_RPC_URL_VARIABLES,
} from '../lib/network-guard'
import {
  CONTRACT_ROLES,
  ROLE_SYMBOLS,
  SCHEMA_VERSION,
  SETS,
  identityName,
  type ContractSet,
} from './deploy-v2/config'
import {
  address,
  assertKeysDirOutsideRepo,
  restrictKeyFiles,
} from './deploy-v2/keys'
import {
  cli,
  confirmNetwork,
  resolveDeployNetwork,
  rpc,
  submit,
  view,
  RpcError,
  TransactionError,
  type CliContext,
  type DeployNetwork,
} from './deploy-v2/network'
import {
  UNREAD,
  Unread,
  bool,
  commitHash,
  fit,
  publicAddress,
  txRecord,
  u32,
  wasmHash as wasmHashShape,
  wordsOf,
  type Shape,
} from './deploy-v2/replies'
import { loadState, readRecord, type CheckRecord } from './deploy-v2/state'
import {
  balanceContractsValue,
  checkLiveTabCode,
  configCheck,
  constructorArgs,
  feeLine,
  isWasmHash,
  planTokenTab,
  record,
  summary,
  tokenContractChecks,
  type LiveTabCode,
  type TokenTabPlan,
  type TokenTabRecord,
  type TokenTabsState,
} from './token-tab/plan'

export type TokenTabOptions = {
  set: ContractSet
  token: string
  liveTab: string
  wasmHash: string
  keysDir: string
  submit: boolean
  stateFile?: string
}

const USAGE = `Usage: bun scripts/contracts/deploy-token-tab.ts --set ${SETS.join('|')} --token <registry id> --live-tab <contract id> --wasm-hash <code hash> --keys-dir <dir> [--submit] [--state-file <path>]`

const OPTIONS = [
  'set',
  'token',
  'live-tab',
  'wasm-hash',
  'keys-dir',
  'state-file',
]

export function parseArgs(argv: string[]): TokenTabOptions {
  const values = new Map<string, string>()
  let send = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === '--submit') {
      send = true
      continue
    }
    if (!arg.startsWith('--'))
      throw new Error(`Unexpected argument ${arg}\n${USAGE}`)
    const at = arg.indexOf('=')
    const name = arg.slice(2, at === -1 ? undefined : at)
    const inline = at === -1 ? undefined : arg.slice(at + 1)
    // Never cut a value short: one with a second `=` is refused whole.
    if (inline?.includes('='))
      throw new Error(`--${name} has more than one value\n${USAGE}`)
    const value = inline ?? argv[++i]
    if (value === undefined || value.startsWith('--'))
      throw new Error(`--${name} needs a value\n${USAGE}`)
    values.set(name, value)
  }
  const set = values.get('set')
  if (!set || !(SETS as readonly string[]).includes(set))
    throw new Error(`--set must be one of ${SETS.join(', ')}\n${USAGE}`)
  const token = values.get('token')
  if (!token || !/^[a-z][a-z0-9-]{0,23}$/.test(token))
    throw new Error(`--token must be a registry id\n${USAGE}`)
  const liveTab = values.get('live-tab')
  if (!liveTab)
    throw new Error(
      `--live-tab is required: the contract id of the set's live XLM balance contract\n${USAGE}`
    )
  if (!StrKey.isValidContract(liveTab))
    throw new Error(`--live-tab must be a contract id\n${USAGE}`)
  const wasmHash = values.get('wasm-hash')
  if (!wasmHash)
    throw new Error(
      `--wasm-hash is required: the hash of the code the live XLM balance contract runs\n${USAGE}`
    )
  if (!isWasmHash(wasmHash))
    throw new Error(`--wasm-hash must be 64 lowercase hex digits\n${USAGE}`)
  const keysDir = values.get('keys-dir')
  if (!keysDir) throw new Error(`--keys-dir is required\n${USAGE}`)
  for (const name of values.keys()) {
    if (!OPTIONS.includes(name))
      throw new Error(`Unknown option --${name}\n${USAGE}`)
  }
  return {
    set: set as ContractSet,
    token,
    liveTab,
    wasmHash,
    keysDir,
    submit: send,
    stateFile: values.get('state-file'),
  }
}

type EnvLike = Record<string, string | undefined>

const NETWORK_SETTINGS = ['NEXT_PUBLIC_STELLAR_NETWORK', 'STELLAR_NETWORK']
const URL_SETTINGS = [
  ...SCRIPT_RPC_URL_VARIABLES,
  'NEXT_PUBLIC_HORIZON_URL',
  'HORIZON_URL',
]
/** The settings each refusal of the network guard is about. */
const SETTINGS_OF: Record<string, readonly string[]> = {
  MISSING_OPT_IN: [NETWORK_GUARD_OPT_IN_ENV],
  OPT_IN_MISMATCH: [NETWORK_GUARD_OPT_IN_ENV],
  MISSING_NETWORK: NETWORK_SETTINGS,
  CONFLICTING_NETWORK: NETWORK_SETTINGS,
  NOT_TESTNET: NETWORK_SETTINGS,
  CONFLICTING_PASSPHRASE: SCRIPT_PASSPHRASE_VARIABLES,
  MAINNET_PASSPHRASE: SCRIPT_PASSPHRASE_VARIABLES,
  UNKNOWN_PASSPHRASE: SCRIPT_PASSPHRASE_VARIABLES,
  INVALID_URL: URL_SETTINGS,
  MAINNET_URL: URL_SETTINGS,
  LOCAL_REMOTE_URL: URL_SETTINGS,
  UNTRUSTED_URL: URL_SETTINGS,
  CONFLICTING_URL: URL_SETTINGS,
  CONVEX_KEY_FOR_STELLAR_ONLY: ['CONVEX_DEPLOY_KEY', 'CONVEX_DEPLOYMENT_TOKEN'],
  APPROVAL_NOT_FOR_DEPLOY: [LIVE_BACKEND_APPROVAL_ENV],
  LIVE_WINDOW_NOT_FOR_TOOL: [LIVE_WINDOW_APPROVAL_ENV],
}

function guardCodes(error: unknown): string[] {
  // The guard's only other refusal: two RPC URL settings that differ.
  return error instanceof NetworkGuardError ? error.codes : ['CONFLICTING_URL']
}

/** The settings at fault for one refusal: by name, never by value. */
function settingsAtFault(code: string, env: EnvLike): string[] {
  const names = SETTINGS_OF[code] ?? []
  const set = names.filter((name) => env[name]?.trim())
  if (set.length === 0) return names.slice(0, 1)
  // Of several, those the guard refuses with the others unset.
  const alone = set.filter((name) => {
    const others = set.filter((other) => other !== name)
    try {
      resolveDeployNetwork({
        ...env,
        ...Object.fromEntries(others.map((other) => [other, undefined])),
      })
      return false
    } catch (error) {
      return guardCodes(error).includes(code)
    }
  })
  return alone.length > 0 ? alone : set
}

/**
 * The guarded network. The guard's own message can quote a setting, so a
 * refusal is reported by the code and the setting's name only.
 */
function guardedNetwork(env: EnvLike): DeployNetwork {
  try {
    return resolveDeployNetwork(env)
  } catch (error) {
    const faults = [...new Set(guardCodes(error))].map(
      (code) => `  ${code}: ${settingsAtFault(code, env).join(', ')}`
    )
    throw new Error(
      `The network guard refused these settings (values are not shown). Nothing was deployed.\n${faults.join('\n')}`
    )
  }
}

function loadTokenTabs(
  path: string,
  init: Pick<TokenTabsState, 'set' | 'network'>
): TokenTabsState {
  if (!existsSync(path)) return { version: 1, ...init, tokens: {} }
  const { tokens } = readRecord<TokenTabsState>(path, init)
  const malformed = () =>
    new Error(`${path} holds a malformed record in its field "tokens".`)
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens))
    throw malformed()
  const registry = registryFor(init.network)
  const known = Object.entries(tokens).map(([id, earlier]) => {
    // Refused, not left out: a write must not lose a token's record.
    if (!tokenById(registry, id) || !earlier || typeof earlier !== 'object')
      throw malformed()
    return [id, knownRecord(id, earlier)] as const
  })
  return {
    version: 1,
    set: init.set,
    network: init.network,
    tokens: Object.fromEntries(known),
  }
}

/**
 * An earlier record, rebuilt from the properties this tool writes, so nothing
 * else in the file is written again. A value that does not fit is replaced; a
 * transaction that does not fit is left out.
 */
function knownRecord(id: string, earlier: TokenTabRecord): TokenTabRecord {
  const text = (shape: Shape, value: unknown) => fit(shape, value) as string
  const { at, checks, ok } = earlier.verify ?? {}
  return {
    tokenId: id,
    tokenContract: text(publicAddress, earlier.tokenContract),
    id: text(publicAddress, earlier.id),
    salt: text(wasmHashShape, earlier.salt),
    wasmHash:
      earlier.wasmHash === null ? null : text(wasmHashShape, earlier.wasmHash),
    commit: text(commitHash, earlier.commit),
    tx: txRecord(earlier.tx) ?? null,
    verify: {
      at: String(at),
      checks: (Array.isArray(checks) ? checks : []).map((c) => ({
        name: String(c?.name),
        expected: String(c?.expected),
        actual: String(c?.actual),
        ok: c?.ok === true,
      })),
      ok: Boolean(ok),
    },
  }
}

/**
 * Makes the folder when only --state-file named the set. No mode of an
 * existing folder or key file changes here. A failed write stops the run.
 */
function saveTokenTabs(path: string, state: TokenTabsState): void {
  const tmp = `${path}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, path)
  } catch {
    throw new Error(`Could not write the record ${path}. The run stopped.`)
  }
}

/** A refused reply, in this tool's own fixed words. */
class ReadError extends Error {}

/**
 * What is shown or recorded of a failure of the RPC client or the CLI: the
 * operation and a fixed category. Their own text can quote the RPC URL
 * setting in any form, so only errors whose text is fixed are passed on.
 */
function failureOf(operation: string, error: unknown, other = 'cli'): string {
  if (
    error instanceof ReadError ||
    error instanceof RpcError ||
    error instanceof TransactionError
  )
    return error.message
  if (error instanceof NetworkGuardError)
    return `getNetwork: ${error.codes.join(', ')}`
  return `${operation}: ${error instanceof SyntaxError ? 'malformed' : other}`
}

type LedgerEntry = { xdr: string; liveUntilLedgerSeq?: unknown }

/** A ledger number from an RPC reply, which can hold any JSON there. */
function ledgerNumber(field: string, value: unknown): number {
  const ledger = u32(value)
  if (ledger === undefined)
    throw new ReadError(`${field} in the reply is not a ledger number`)
  return ledger
}

/** SDK 17 decodes an XDR union to `{ type, value }`. */
type Union<T> = { type: string; value: T }

/** The ledger key an entry belongs to, rebuilt from the entry itself. */
function keyOfEntry(data: Union<unknown>): xdr.LedgerKey | null {
  if (data.type === 'contractData') {
    const { contract, key, durability } = data.value as xdr.ContractDataEntry
    return xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({ contract, key, durability } as never)
    )
  }
  if (data.type === 'contractCode') {
    const { hash } = data.value as xdr.ContractCodeEntry
    return xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash } as never)
    )
  }
  return null
}

/**
 * Decodes an entry of a reply and refuses it unless it is the entry that was
 * asked for: the server's answer is never taken as that entry on its word.
 */
function entryFor<T>(
  key: xdr.LedgerKey,
  entry: LedgerEntry,
  what: string
): Union<T> {
  let data: Union<T>
  try {
    data = xdr.LedgerEntryData.fromXDR(
      entry.xdr,
      'base64'
    ) as unknown as Union<T>
  } catch {
    throw new ReadError(`the ${what} in the reply does not decode`)
  }
  if (keyOfEntry(data)?.toXDR('base64') !== key.toXDR('base64'))
    throw new ReadError(
      `the reply holds another entry, not the ${what} asked for`
    )
  return data
}

/**
 * Reads, with no key and no signature, the code hash the contract's
 * instance runs and how long that code lives. Both returned entries must be
 * the ones asked for. Any failure is returned as a failed read, which the
 * check refuses.
 */
export async function readLiveTabCode(
  net: DeployNetwork,
  contractId: string,
  fetcher: typeof fetch = fetch
): Promise<LiveTabCode> {
  const read = (key: xdr.LedgerKey) =>
    rpc<{ entries?: LedgerEntry[] | null; latestLedger?: unknown }>(
      net,
      'getLedgerEntries',
      { keys: [key.toXDR('base64')] },
      fetcher
    )
  try {
    if (!StrKey.isValidContract(contractId))
      throw new ReadError('not a contract address')
    await confirmNetwork(net, fetcher)
    const instanceKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        // SDK 17: enum members are values, not factories.
        durability: xdr.ContractDataDurability.persistent,
      } as never)
    )
    const instance = await read(instanceKey)
    const entry = instance.entries?.[0]
    if (!entry) throw new ReadError('no contract instance on the network')
    const { val } = entryFor<{
      val: Union<{ executable: Union<{ toXDR(): Uint8Array }> }>
    }>(instanceKey, entry, 'contract instance').value
    if (val.type !== 'scvContractInstance')
      throw new ReadError('the entry is not a contract instance')
    const executable = val.value.executable
    if (executable.type !== 'contractExecutableWasm')
      throw new ReadError('the instance runs no Wasm code')
    const wasmHash = Buffer.from(executable.value.toXDR()).toString('hex')
    const codeKey = xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') })
    )
    const code = await read(codeKey)
    const codeEntry = code.entries?.[0]
    if (!codeEntry) throw new ReadError('no live code entry on the network')
    entryFor(codeKey, codeEntry, 'code entry')
    return {
      ok: true,
      contractId,
      wasmHash,
      codeLiveUntil: ledgerNumber(
        'liveUntilLedgerSeq',
        codeEntry.liveUntilLedgerSeq
      ),
      latestLedger: ledgerNumber('latestLedger', code.latestLedger),
    }
  } catch (error) {
    return {
      ok: false,
      contractId,
      error: failureOf('getLedgerEntries', error, 'malformed'),
    }
  }
}

/** What the tool reaches the network with; tests replace them. */
export type TokenTabDeps = {
  readLiveTabCode: typeof readLiveTabCode
  view: typeof view
  cli: typeof cli
  submit: typeof submit
  /** The G address of an identity in the key directory: an identity use. */
  keyAddress: typeof address
  /** Permissions of the key directory's files: touches the key directory. */
  restrictKeyFiles: typeof restrictKeyFiles
}

const realDeps: TokenTabDeps = {
  readLiveTabCode,
  view,
  cli,
  submit,
  keyAddress: address,
  restrictKeyFiles,
}

/**
 * The whole error of a `view` of a contract the network does not hold, byte
 * for byte: the line `cli` adds, then everything stellar-cli 30.0.1 (the
 * version `build-reproducible.sh` pins) writes to stderr.
 */
export function notDeployedError(contractId: string): string {
  return `stellar contract invoke failed:\n❌ error: Contract not found: ${contractId}\n`
}

/**
 * Whether the balance contract is deployed. Only that one error, for this
 * address and with nothing before or after it, means it is not. Any other
 * failure (an RPC fault, a timeout, an error that quotes the phrase) and any
 * answer that is not a version number refuse.
 */
export function isLive(
  ctx: CliContext,
  contractId: string,
  source: string,
  deps: Pick<TokenTabDeps, 'view'>
): boolean {
  let problem: string
  try {
    const version = deps.view(ctx, contractId, source, 'schema_version')
    if (u32(version) !== undefined) return true
    problem = 'schema_version did not answer with a number'
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === notDeployedError(contractId)
    )
      return false
    problem = failureOf('schema_version', error)
  }
  throw new Error(
    `Could not tell whether the balance contract ${contractId} is deployed: ${problem}. Nothing was deployed.`
  )
}

/**
 * Reads the deployed contract back against the plan. A read that fails is a
 * failed check, so the result is always recorded. `record` keeps of each
 * answer only what fits the shape that read must have.
 */
function readBack(
  ctx: CliContext,
  plan: TokenTabPlan,
  contractId: string,
  source: string,
  deps: TokenTabDeps
): CheckRecord[] {
  const v = (fn: string, args: string[] = []): unknown => {
    try {
      return deps.view(ctx, contractId, source, fn, args)
    } catch (error) {
      return new Unread(failureOf(fn, error))
    }
  }
  const holder = {
    pauser: plan.roles.pauser,
    upgrader: plan.roles.upgrader,
    settler: plan.roles.settler,
  }
  const roles = CONTRACT_ROLES.tab
  const checks: CheckRecord[] = [
    configCheck(plan, v('config')),
    record('schema_version', SCHEMA_VERSION, u32, v('schema_version')),
    record('get_admin', plan.roles.admin, publicAddress, v('get_admin')),
    record('paused', false, bool, v('paused')),
    record(
      'get_existing_roles',
      [...roles].map((r) => ROLE_SYMBOLS[r]).sort(),
      wordsOf(Object.values(ROLE_SYMBOLS)),
      v('get_existing_roles')
    ),
  ]
  for (const role of roles) {
    checks.push(
      record(
        `role ${role} holder`,
        holder[role],
        publicAddress,
        v('get_role_member', ['--role', ROLE_SYMBOLS[role], '--index', '0'])
      ),
      record(
        `role ${role} count`,
        1,
        u32,
        v('get_role_member_count', ['--role', ROLE_SYMBOLS[role]])
      )
    )
  }
  return checks
}

function failed(checks: CheckRecord[]): string {
  return checks
    .filter((c) => !c.ok)
    .map((c) => `  ${c.name}: expected ${c.expected}, read ${c.actual}`)
    .join('\n')
}

export async function main(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  deps: TokenTabDeps = realDeps
): Promise<void> {
  const { view, cli, submit } = deps
  const options = parseArgs(argv)
  // The guard runs before anything else, including any key read.
  const net = guardedNetwork(env)
  const loopback = isLocalUrl(net.rpcUrl)
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim()
  const keysRoot = assertKeysDirOutsideRepo(options.keysDir, repoRoot)
  const setDir = join(keysRoot, options.set)
  const log = (line: string) =>
    console.log(`[token-tab ${options.set} ${net.network}] ${line}`)

  const registry = registryFor(net.network)
  const token = tokenById(registry, options.token)
  if (!token) {
    throw new Error(
      `${options.token} is not a ${net.network} token in lib/tokens/registry.ts.`
    )
  }
  const tabsPath = join(setDir, 'token-tabs.json')
  const tabs = loadTokenTabs(tabsPath, {
    set: options.set,
    network: net.network,
  })
  const save = () => saveTokenTabs(tabsPath, tabs)
  // Before any check: an earlier pass counts again only when this run
  // confirms it. Until then the record says unread, whatever stops the run.
  const earlier = tabs.tokens[token.id]
  if (options.submit && earlier?.verify.ok) {
    tabs.tokens[token.id] = {
      ...earlier,
      wasmHash: null,
      verify: {
        at: new Date().toISOString(),
        checks: [
          {
            name: 'code hash',
            expected: JSON.stringify(options.wasmHash),
            actual: JSON.stringify(UNREAD),
            ok: false,
          },
        ],
        ok: false,
      },
    }
    save()
  }
  if (options.submit && loopback) {
    throw new Error(
      '--submit refuses a loopback RPC host: it is not the public network. Nothing was deployed.'
    )
  }

  const state = loadState(
    resolve(options.stateFile ?? join(setDir, 'deploy-state.json')),
    { set: options.set, network: net.network, passphrase: net.passphrase }
  )
  const plan = planTokenTab({
    state,
    token,
    wasmHash: options.wasmHash,
    liveTab: options.liveTab,
  })
  // Reads are simulations from the deployer's public address, with an empty
  // CLI configuration: no identity and no key file can be reached by them.
  const source = state.keys?.deployer ?? ''
  if (!StrKey.isValidEd25519PublicKey(source)) {
    throw new Error(
      `The set's record holds no deployer address (keys.deployer). Nothing was deployed.`
    )
  }
  let readDir: string
  try {
    readDir = mkdtempSync(join(tmpdir(), 'token-tab-read-'))
  } catch {
    // The system's own text quotes the TMPDIR setting.
    throw new Error(
      'Could not make a temporary folder (TMPDIR). Nothing was deployed.'
    )
  }
  const readCtx: CliContext = { net, configDir: readDir, env }
  try {
    await run()
  } finally {
    rmSync(readDir, { recursive: true, force: true })
  }

  /** A keyless read before any deploy step: a failure refuses. */
  function before<T>(operation: string, read: () => T): T {
    try {
      return read()
    } catch (error) {
      throw new Error(
        `Could not read ${failureOf(operation, error)}. Nothing was deployed.`
      )
    }
  }

  async function run() {
    log(`network: ${net.network}`)
    log(
      `RPC setting: ${loopback ? 'loopback (not the public network, --submit refuses it)' : 'testnet'}`
    )
    log(`live XLM balance contract: ${plan.first.contractId}`)

    // Before any other read, and with or without --submit: the named code is
    // what the live XLM balance contract runs, and it lives.
    for (const line of checkLiveTabCode(
      plan,
      await deps.readLiveTabCode(net, plan.first.contractId)
    )) {
      log(line)
    }

    // The token contract must be the asset the registry says it is.
    const tokenChecks = tokenContractChecks(token!, {
      decimals: before('decimals', () =>
        view(readCtx, token!.sac, source, 'decimals')
      ),
      name: before('name', () => view(readCtx, token!.sac, source, 'name')),
    })
    if (tokenChecks.some((c) => !c.ok)) {
      throw new Error(
        `The token contract does not match the registry:\n${failed(tokenChecks)}`
      )
    }

    const expectedId = before('contract id', () =>
      cli(readCtx, [
        'contract',
        'id',
        'wasm',
        '--salt',
        plan.salt,
        '--source',
        source,
      ])
    ).stdout
    if (!StrKey.isValidContract(expectedId)) {
      throw new Error(
        'The address the balance contract will have could not be computed: the answer is not a contract id. Nothing was deployed.'
      )
    }
    log(`token ${token!.id}: contract ${token!.sac}`)
    log(`balance contract address: ${expectedId}`)
    log(`constructor: ${constructorArgs(plan).join(' ')}`)
    log(feeLine(plan))

    // One balance contract per set and token. The address moves with the
    // record's commit, so a recorded one at another address refuses.
    const recorded = tabs.tokens[token!.id]
    if (recorded && recorded.id !== expectedId) {
      throw new Error(
        `Set ${options.set} already has a ${token!.id} balance contract in token-tabs.json at another address (tokens.${token!.id}.id), not ${expectedId}. Nothing was deployed.`
      )
    }
    // The code at the address, from its own instance: never assumed to be
    // the code the plan names. A code read is proof the contract is there;
    // without one, only the CLI's exact answer says it is not.
    let own = await deps.readLiveTabCode(net, expectedId)
    const live = own.ok || isLive(readCtx, expectedId, source, deps)
    // The recorded transaction is this address's own: checked above.
    let tx = recorded?.tx ?? null
    if (!live) {
      if (!options.submit) {
        log('not deployed. Nothing was sent; pass --submit to deploy.')
        return
      }
      // Every check passed. Only now is the key directory used: the
      // deployer identity must be the recorded deployer, which the address
      // above was computed from.
      deps.restrictKeyFiles(setDir)
      const ctx: CliContext = { net, configDir: setDir, env }
      const deployer = identityName(options.set, 'deployer')
      const signer = before('keys address', () =>
        deps.keyAddress(ctx, deployer)
      )
      if (signer !== source) {
        throw new Error(
          `The identity ${deployer} is ${StrKey.isValidEd25519PublicKey(signer) ? signer : 'not a public address'}, not the recorded deployer (keys.deployer). Nothing was deployed.`
        )
      }
      const result = await submit(ctx, [
        'contract',
        'deploy',
        '--wasm-hash',
        plan.wasmHash,
        '--salt',
        plan.salt,
        '--source',
        deployer,
        '--',
        ...constructorArgs(plan),
      ]).catch((error: unknown) => {
        const failure = failureOf('contract deploy', error)
        // The submitter checks the network first; only then is it sent.
        if (error instanceof RpcError || error instanceof NetworkGuardError)
          throw new Error(`${failure}. Nothing was deployed.`)
        if (error instanceof TransactionError) throw new Error(failure)
        throw new Error(
          `${failure}. The deploy may have been sent: run again without --submit to see whether ${expectedId} exists.`
        )
      })
      if (result.stdout !== expectedId) {
        throw new Error(
          `Deployed at ${StrKey.isValidContract(result.stdout) ? result.stdout : 'an unreadable address'}, expected ${expectedId}.`
        )
      }
      tx = result.tx
      log(`deployed in ledger ${result.tx.ledger}`)
      own = await deps.readLiveTabCode(net, expectedId)
    } else {
      log('already deployed; reading it back.')
    }

    const codeChecks = [
      ...tokenChecks,
      record(
        'code hash',
        plan.wasmHash,
        wasmHashShape,
        own.ok ? own.wasmHash : new Unread(own.error)
      ),
    ]
    const wasmHash = own.ok ? own.wasmHash : null
    const keep = (checks: CheckRecord[]): boolean => {
      const ok = checks.every((c) => c.ok)
      tabs.tokens[token!.id] = {
        tokenId: token!.id,
        tokenContract: token!.sac,
        id: expectedId,
        salt: plan.salt,
        wasmHash,
        commit: plan.commit,
        tx,
        verify: { at: new Date().toISOString(), checks, ok },
      }
      // A dry run writes nothing.
      if (options.submit) save()
      return ok
    }
    // Other code may not answer the reads below. Its failed check is recorded
    // first, so an earlier passing record never outlives it.
    if (codeChecks.some((c) => !c.ok)) keep(codeChecks)
    const checks = [
      ...codeChecks,
      ...readBack(readCtx, plan, expectedId, source, deps),
    ]
    const ok = keep(checks)
    if (!ok) {
      throw new Error(
        `The read-back does not match the plan:\n${failed(checks)}`
      )
    }
    log(`read-back: ${checks.length} of ${checks.length} checks pass`)

    const value = balanceContractsValue({
      registry,
      first: plan.first,
      recorded: tabs.tokens,
    })
    log(`BALANCE_CONTRACTS=${value}`)
    for (const line of summary(
      activeTokens({ network: net.network, balanceContracts: value })
    )) {
      log(line)
    }
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
