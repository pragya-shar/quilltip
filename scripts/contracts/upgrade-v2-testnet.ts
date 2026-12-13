/**
 * Reports on the in-place upgrade of the deployed article collectible
 * contract, and prints what each of its steps would send.
 *
 *   bun scripts/contracts/upgrade-v2-testnet.ts \
 *     --expect <file> --log <file outside the repo> [--wasm <file>] \
 *     [--step <name> [--quiet <file>]]
 *
 * - Guarded by `assertScriptStellarTestnetOnly`; mainnet is refused in every
 *   form.
 * - It only reads and simulates. It has no signer and no way to send: a caller
 *   that may send hands a signer to `runStep` (upgrade-v2/run.ts), which holds
 *   every guard.
 * - Without `--step`: the report on all steps. With it: a dry run of that step
 *   and the confirmation value a send must repeat.
 * - Exit code 3 when the chain is not as the expectation file says.
 */
import { readFileSync } from 'fs'

import { Refusal } from './upgrade-v2/errors'
import { STEPS, type StepName } from './upgrade-v2/expect'
import { realDeps, report, runStep, type Deps } from './upgrade-v2/run'

export const USAGE = `Usage: bun scripts/contracts/upgrade-v2-testnet.ts --expect <file> --log <file> [options]

  --expect <file>  JSON file with the expected values
  --log <file>     Step log, outside the repository
  --wasm <file>    The new contract Wasm
  --step <name>    Dry run of one step: ${STEPS.join(', ')}
  --quiet <file>   JSON quiet statement to check with a dry run`

const OPTIONS = ['expect', 'log', 'wasm', 'step', 'quiet']

function parseArgs(argv: string[]): Map<string, string> {
  const values = new Map<string, string>()
  for (let i = 0; i < argv.length; i += 2) {
    const name = (argv[i] ?? '').replace(/^--/, '')
    const value = argv[i + 1]
    if (name === 'submit')
      throw new Error('This command never sends. It has no signer.')
    if (!argv[i]!.startsWith('--') || !OPTIONS.includes(name))
      throw new Error(`Unknown option.\n${USAGE}`)
    if (value === undefined || value.startsWith('--') || values.has(name))
      throw new Error(`Give --${name} once, with a value.\n${USAGE}`)
    values.set(name, value)
  }
  if (!values.has('expect') || !values.has('log')) throw new Error(USAGE)
  return values
}

function readJson(path: string, what: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw new Refusal('BAD_FILE', `${what} is not a readable JSON file`)
  }
}

export async function main(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  deps: Deps = realDeps,
  print: (text: string) => void = console.log
): Promise<number> {
  const values = parseArgs(argv)
  const wasmPath = values.get('wasm')
  const common = {
    env,
    expect: readJson(values.get('expect')!, 'the expectation file'),
    logPath: values.get('log')!,
    ...(wasmPath ? { wasm: new Uint8Array(readFileSync(wasmPath)) } : {}),
    deps,
  }
  const step = values.get('step')
  if (step === undefined) {
    const found = await report(common)
    print(JSON.stringify(found, null, 2))
    print('read and simulated only: nothing was sent')
    return found.ok ? 0 : 3
  }
  if (!STEPS.includes(step as StepName))
    throw new Error(`Unknown step.\n${USAGE}`)
  const quietPath = values.get('quiet')
  const result = await runStep({
    ...common,
    step: step as StepName,
    ...(quietPath
      ? { quiet: () => readJson(quietPath, 'the quiet statement') }
      : {}),
  })
  print(JSON.stringify(result, null, 2))
  print('dry run: nothing was sent')
  return 0
}

if (import.meta.main) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    })
}
