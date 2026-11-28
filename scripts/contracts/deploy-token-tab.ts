/**
 * Deploys a balance contract for one more token of a contract set, from the
 * Tab Wasm the set already uploaded, and reads it back.
 *
 *   QUILLTIP_NETWORK_GUARD_OPT_IN=testnet NEXT_PUBLIC_STELLAR_NETWORK=TESTNET \
 *   NEXT_PUBLIC_SOROBAN_RPC_URL=https://soroban-testnet.stellar.org \
 *   NEXT_PUBLIC_NETWORK_PASSPHRASE='Test SDF Network ; September 2015' \
 *   bun scripts/contracts/deploy-token-tab.ts --set v3 --token usdc \
 *     --keys-dir <directory outside the repo> [--submit]
 *
 * - Without `--submit` it sends nothing: it checks the token contract,
 *   prints the address the contract will have and its constructor values,
 *   and stops. With `--submit` it deploys (one transaction, signed by the
 *   set's deployer), reads the contract back, and records it.
 * - Same guard as the main deployment tool: testnet or a local network
 *   only, and every submission first confirms the RPC server's passphrase.
 * - The constructor values come from the token's registry entry
 *   (`lib/tokens/registry.ts`) and the set's deployment record: the same
 *   roles, treasury and acceptor key as the set's first balance contract.
 * - The record is `token-tabs.json` in the set's key directory. It holds
 *   public data only. A rerun finds a deployed contract by its address and
 *   deploys nothing twice.
 * - It prints the `BALANCE_CONTRACTS` value for the set. It sets nothing on
 *   any deployment and changes no app environment.
 *
 * Not done here: a trustline for the treasury (and for any wallet writer)
 * to an issued asset, which a first `claim` in that asset needs; and the
 * tipping contract's allowlist entry for the token.
 */
import { execFileSync } from 'child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'

import { activeTokens, registryFor, tokenById } from '../../lib/tokens/registry'
import {
  CONTRACT_ROLES,
  ROLE_SYMBOLS,
  SCHEMA_VERSION,
  SETS,
  identityName,
  type ContractSet,
} from './deploy-v2/config'
import { assertKeysDirOutsideRepo, restrictKeyFiles } from './deploy-v2/keys'
import {
  cli,
  resolveDeployNetwork,
  submit,
  view,
  type CliContext,
} from './deploy-v2/network'
import { loadState, type CheckRecord } from './deploy-v2/state'
import {
  balanceContractsValue,
  configCheck,
  constructorArgs,
  planTokenTab,
  record,
  summary,
  tokenContractChecks,
  type TokenTabPlan,
  type TokenTabsState,
} from './token-tab/plan'

export type TokenTabOptions = {
  set: ContractSet
  token: string
  keysDir: string
  submit: boolean
  stateFile?: string
}

const USAGE = `Usage: bun scripts/contracts/deploy-token-tab.ts --set ${SETS.join('|')} --token <registry id> --keys-dir <dir> [--submit] [--state-file <path>]`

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
    const [name, inline] = arg.slice(2).split('=', 2)
    const value = inline ?? argv[++i]
    if (value === undefined || value.startsWith('--'))
      throw new Error(`--${name} needs a value\n${USAGE}`)
    values.set(name!, value)
  }
  const set = values.get('set')
  if (!set || !(SETS as readonly string[]).includes(set))
    throw new Error(`--set must be one of ${SETS.join(', ')}\n${USAGE}`)
  const token = values.get('token')
  if (!token || !/^[a-z][a-z0-9-]{0,23}$/.test(token))
    throw new Error(`--token must be a registry id\n${USAGE}`)
  const keysDir = values.get('keys-dir')
  if (!keysDir) throw new Error(`--keys-dir is required\n${USAGE}`)
  for (const name of values.keys()) {
    if (!['set', 'token', 'keys-dir', 'state-file'].includes(name))
      throw new Error(`Unknown option --${name}\n${USAGE}`)
  }
  return {
    set: set as ContractSet,
    token,
    keysDir,
    submit: send,
    stateFile: values.get('state-file'),
  }
}

function loadTokenTabs(
  path: string,
  init: Pick<TokenTabsState, 'set' | 'network'>
): TokenTabsState {
  if (!existsSync(path)) return { version: 1, ...init, tokens: {} }
  const state = JSON.parse(readFileSync(path, 'utf8')) as TokenTabsState
  if (state.set !== init.set || state.network !== init.network) {
    throw new Error(
      `${path} belongs to set ${state.set} on ${state.network}, not ${init.set} on ${init.network}.`
    )
  }
  return state
}

function saveTokenTabs(path: string, state: TokenTabsState): void {
  const tmp = `${path}.tmp`
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

function isLive(ctx: CliContext, contractId: string, source: string): boolean {
  try {
    view(ctx, contractId, source, 'schema_version')
    return true
  } catch {
    return false
  }
}

/** Reads the deployed contract back against the plan. */
function readBack(
  ctx: CliContext,
  plan: TokenTabPlan,
  contractId: string,
  source: string
): CheckRecord[] {
  const v = <T>(fn: string, args: string[] = []) =>
    view<T>(ctx, contractId, source, fn, args)
  const holder = {
    pauser: plan.roles.pauser,
    upgrader: plan.roles.upgrader,
    settler: plan.roles.settler,
  }
  const roles = CONTRACT_ROLES.tab
  const checks: CheckRecord[] = [
    configCheck(plan, v('config')),
    record('schema_version', SCHEMA_VERSION, v('schema_version')),
    record('get_admin', plan.roles.admin, v('get_admin')),
    record('paused', false, v('paused')),
    record(
      'get_existing_roles',
      [...roles].map((r) => ROLE_SYMBOLS[r]).sort(),
      (v<string[]>('get_existing_roles') ?? []).slice().sort()
    ),
  ]
  for (const role of roles) {
    checks.push(
      record(
        `role ${role} holder`,
        holder[role],
        v('get_role_member', ['--role', ROLE_SYMBOLS[role], '--index', '0'])
      ),
      record(
        `role ${role} count`,
        1,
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
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const options = parseArgs(argv)
  // The guard runs before anything else, including any key read.
  const net = resolveDeployNetwork(env)
  const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  }).trim()
  const keysRoot = assertKeysDirOutsideRepo(options.keysDir, repoRoot)
  const setDir = join(keysRoot, options.set)
  restrictKeyFiles(setDir)
  const ctx: CliContext = { net, configDir: setDir, env }
  const log = (line: string) =>
    console.log(`[token-tab ${options.set} ${net.network}] ${line}`)

  const state = loadState(
    resolve(options.stateFile ?? join(setDir, 'deploy-state.json')),
    { set: options.set, network: net.network, passphrase: net.passphrase }
  )
  const registry = registryFor(net.network)
  const token = tokenById(registry, options.token)
  if (!token) {
    throw new Error(
      `${options.token} is not a ${net.network} token in lib/tokens/registry.ts.`
    )
  }
  const deployer = identityName(options.set, 'deployer')
  const plan = planTokenTab({ state, token })

  // The token contract must be the asset the registry says it is.
  const tokenChecks = tokenContractChecks(token, {
    decimals: view(ctx, token.sac, deployer, 'decimals'),
    name: view(ctx, token.sac, deployer, 'name'),
  })
  if (tokenChecks.some((c) => !c.ok)) {
    throw new Error(
      `The token contract does not match the registry:\n${failed(tokenChecks)}`
    )
  }

  const expectedId = cli(ctx, [
    'contract',
    'id',
    'wasm',
    '--salt',
    plan.salt,
    '--source',
    deployer,
  ]).stdout
  log(`token ${token.id}: contract ${token.sac}`)
  log(`balance contract address: ${expectedId}`)
  log(`constructor: ${constructorArgs(plan).join(' ')}`)

  const tabsPath = join(setDir, 'token-tabs.json')
  const tabs = loadTokenTabs(tabsPath, {
    set: options.set,
    network: net.network,
  })
  const live = isLive(ctx, expectedId, deployer)
  let tx = tabs.tokens[token.id]?.tx ?? null
  if (!live) {
    if (!options.submit) {
      log('not deployed. Nothing was sent; pass --submit to deploy.')
      return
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
    ])
    if (result.stdout !== expectedId) {
      throw new Error(`Deployed at ${result.stdout}, expected ${expectedId}.`)
    }
    tx = result.tx
    log(`deployed in ledger ${result.tx.ledger}`)
  } else {
    log('already deployed; reading it back.')
  }

  const checks = [...tokenChecks, ...readBack(ctx, plan, expectedId, deployer)]
  const ok = checks.every((c) => c.ok)
  tabs.tokens[token.id] = {
    tokenId: token.id,
    tokenContract: token.sac,
    id: expectedId,
    salt: plan.salt,
    wasmHash: plan.wasmHash,
    commit: plan.commit,
    tx,
    verify: { at: new Date().toISOString(), checks, ok },
  }
  saveTokenTabs(tabsPath, tabs)
  restrictKeyFiles(setDir)
  if (!ok) {
    throw new Error(`The read-back does not match the plan:\n${failed(checks)}`)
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

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
