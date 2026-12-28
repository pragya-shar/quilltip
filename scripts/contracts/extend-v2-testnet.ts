/**
 * Reports the time to live of a v2 contract set's ledger entries and extends
 * the ones that are close to expiry
 * (docs/architecture/v2/07-security-and-recovery.md, section 7.4).
 *
 *   bun scripts/contracts/extend-v2-testnet.ts --set integration \
 *     --keys-dir <directory outside the repo> [--submit --max-xlm <n>]
 *
 * - Guarded by `assertScriptStellarTestnetOnly`; mainnet is refused in every
 *   form. Each submission first confirms the RPC server's passphrase.
 * - A dry run by default: it prints the report and the CLI commands it would
 *   run, with their cost now. `--submit` sends them.
 * - `--submit` needs `--max-xlm`. Over it, nothing is sent. Each transaction
 *   carries its simulated fee as the most it can cost, so a price that rises
 *   in between fails it instead of costing more.
 * - `--only` names the entries that may be extended.
 * - `--account-wasm` and `--verifier` add what every passkey account needs: the
 *   account's code, and the verifier's instance and code. Give them once; the
 *   entries file keeps them, and a new pair replaces the old one.
 * - Tracks instances, the Wasm code they run and persistent entries (see ops-v2/ledger.ts)
 *   in `<keys-dir>/<set>/ledger-entries.json`; writes the report to
 *   `<keys-dir>/<set>/ttl-report.json` and each transaction to `ops-log.json`.
 * - Idempotent: an entry above the threshold is not extended again.
 * - Exit code 3 when an entry is archived (run restore-v2-testnet.ts).
 */
import { BASE_FEE, StrKey } from '@stellar/stellar-sdk'

import {
  appendOpsLog,
  numberOption,
  opsContext,
  parseOpsArgs,
  type ParsedArgs,
} from './ops-v2/common'
import {
  archivalSettings,
  ledgersToDays,
  type PasskeyCode,
} from './ops-v2/ledger'
import {
  currentRows,
  extendFee,
  extendLedgers,
  planTransactions,
  printPlan,
  printReport,
  refreshRegistry,
} from './ops-v2/ttl'
import { CONTRACTS } from './deploy-v2/config'
import { submit } from './deploy-v2/network'

export const OPERATION = 'extend-v2-testnet'

export const USAGE = `Usage: bun scripts/contracts/extend-v2-testnet.ts --set integration|live|v3 --keys-dir <dir> [options]

  --submit              Send the extension transactions (default: dry run)
  --max-xlm <n>         Send nothing if the run costs more; needed with --submit
  --only <names>        Extend only these, by name: core-code, core-instance,
                        tab-code, tab-instance, nft-code, nft-instance,
                        account-code, verifier-code, verifier-instance
  --account-wasm <hash> Also track the code of the passkey accounts, which is
                        the app's SPONSOR_ACCOUNT_WASM_HASH; needs --verifier
  --verifier <address>  ... and their verifier, SPONSOR_ACCOUNT_VERIFIER. Both
                        are kept for later runs
  --threshold-days <n>  Extend entries with fewer days left (default: 30)
  --extend-days <n>     Extend entries to this many days (default: 120,
                        capped below the network maximum)
  --all                 Extend every live entry, whatever its TTL
  --entries-file <path> JSON array of extra { contract, keyXdr } entries
  --no-scan             Do not scan events for new entries
  --state-file <path>   Default: <keys-dir>/<set>/deploy-state.json`

export function parseArgs(argv: string[]): ParsedArgs {
  return parseOpsArgs(argv, {
    usage: USAGE,
    values: [
      'threshold-days',
      'extend-days',
      'entries-file',
      'only',
      'max-xlm',
      'account-wasm',
      'verifier',
    ],
    flags: ['all', 'no-scan'],
  })
}

const PASSKEY_NAMES = ['account-code', 'verifier-code', 'verifier-instance']
const NAMES = [
  ...CONTRACTS.flatMap((c) => [`${c}-code`, `${c}-instance`]),
  ...PASSKEY_NAMES,
]

/** The entries `--only` names, or null when every due entry may be extended. */
function onlyOption(args: ParsedArgs): string[] | null {
  const names = args.values
    .get('only')
    ?.split(',')
    .map((n) => n.trim())
  const unknown = names?.find((n) => !NAMES.includes(n))
  if (unknown !== undefined)
    throw new Error(`--only takes ${NAMES.join(', ')}, not "${unknown}"`)
  return names ?? null
}

/** What `--account-wasm` and `--verifier` name, or undefined without them. */
function passkeyOption(args: ParsedArgs): PasskeyCode | undefined {
  const accountWasm = args.values.get('account-wasm')?.toLowerCase()
  const verifier = args.values.get('verifier')
  if (accountWasm === undefined && verifier === undefined) return undefined
  if (accountWasm === undefined || verifier === undefined)
    throw new Error('--account-wasm and --verifier go together.')
  if (!/^[0-9a-f]{64}$/.test(accountWasm))
    throw new Error('--account-wasm must be a hash of 64 hex characters.')
  if (!StrKey.isValidContract(verifier))
    throw new Error('--verifier must be a contract address (C...).')
  return { accountWasm, verifier }
}

const xlm = (stroops: bigint) => (Number(stroops) / 1e7).toFixed(7)

export async function main(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): Promise<number> {
  const args = parseArgs(argv)
  const thresholdDays = numberOption(args, 'threshold-days', 30)
  const extendDays = numberOption(args, 'extend-days', 120)
  const only = onlyOption(args)
  const passkey = passkeyOption(args)
  const maxXlm = args.values.has('max-xlm')
    ? numberOption(args, 'max-xlm', 0)
    : null
  if (args.submit && maxXlm === null)
    throw new Error('--submit needs --max-xlm, the most the run may cost.')
  const o = opsContext(OPERATION, args, env)
  o.log(
    `network ${o.net.network}, RPC ${o.net.rpcUrl}, passphrase "${o.net.passphrase}"`
  )

  const settings = await archivalSettings(o.net)
  const ledgers = extendLedgers(extendDays, settings.maxEntryTtl)
  const threshold = Math.min(Math.round(thresholdDays * 17_280), ledgers)
  const { registry, notes } = await refreshRegistry(o, {
    scan: !args.flags.has('no-scan'),
    entriesFile: args.values.get('entries-file'),
    passkey,
  })
  const passkeyName = only?.find((n) => PASSKEY_NAMES.includes(n))
  if (passkeyName && !registry.passkey)
    throw new Error(
      `--only ${passkeyName} needs --account-wasm and --verifier. Nothing was sent.`
    )
  const { latestLedger, rows } = await currentRows(o, registry, threshold)
  printReport(o, latestLedger, rows, threshold, notes)

  const chosen = rows.filter(
    (r) => !only || only.includes(`${r.entry.owner}-${r.entry.kind}`)
  )
  const missing = only?.filter(
    (n) =>
      !chosen.some(
        (r) => r.status !== 'absent' && `${r.entry.owner}-${r.entry.kind}` === n
      )
  )
  if (missing?.length)
    throw new Error(
      `Not on the network: ${missing.join(', ')}. Nothing was sent.`
    )
  const targets = chosen
    .filter((r) =>
      args.flags.has('all')
        ? r.status === 'ok' || r.status === 'due'
        : r.status === 'due'
    )
    .map((r) => r.entry)
  const unavailable = chosen.filter((r) => r.status === 'archived')
  if (unavailable.length > 0) {
    o.log(
      `${unavailable.length} entries are archived; run restore-v2-testnet.ts for them.`
    )
  }
  const plans = planTransactions(
    'extend',
    targets,
    ledgers,
    o.identity('deployer')
  )
  if (plans.length === 0) {
    o.log('nothing to extend')
    return unavailable.length > 0 ? 3 : 0
  }
  o.log(
    `${targets.length} entries to extend to ${ledgers} ledgers (${ledgersToDays(ledgers)} days) in ${plans.length} transactions`
  )
  let cost = BigInt(0)
  for (const plan of plans) {
    const fee = await extendFee(o, plan, ledgers)
    cost += fee + BigInt(BASE_FEE)
    // The CLI signs these two fees, not one it simulates later or finds in
    // its settings, so `cost` is the most the run can be charged.
    plan.args.push(
      '--resource-fee',
      String(fee),
      '--inclusion-fee',
      String(BASE_FEE)
    )
    o.log(`cost now: ${xlm(fee + BigInt(BASE_FEE))} XLM, extend ${plan.label}`)
  }
  o.log(`cost now: ${xlm(cost)} XLM in all`)
  printPlan(o, plans)
  if (maxXlm !== null && cost > BigInt(Math.round(maxXlm * 1e7)))
    throw new Error(
      `The run costs ${xlm(cost)} XLM, over --max-xlm ${maxXlm}. Nothing was sent.`
    )
  if (!args.submit) {
    o.log(
      'dry run: nothing was submitted. Add --submit to send these transactions.'
    )
    return unavailable.length > 0 ? 3 : 0
  }

  for (const plan of plans) {
    const result = await submit(o.ctx, plan.args)
    appendOpsLog(o, {
      at: new Date().toISOString(),
      operation: OPERATION,
      network: o.net.network,
      action: `extend ${plan.label}`,
      tx: result.tx,
      detail: plan.entries.map((e) => e.label).join('; '),
    })
    o.log(
      `extended ${plan.label}: tx ${result.tx.hash} (ledger ${result.tx.ledger}, fee ${result.tx.feeCharged} stroops)`
    )
  }
  const after = await currentRows(o, registry, threshold)
  const extended = new Set(targets.map((t) => t.ledgerKey))
  for (const row of after.rows.filter((r) => extended.has(r.entry.ledgerKey))) {
    o.log(
      `after: ${row.entry.label} live until ${row.liveUntil} (${row.remaining === null ? '-' : ledgersToDays(row.remaining)} days)`
    )
  }
  return unavailable.length > 0 ? 3 : 0
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    })
}
