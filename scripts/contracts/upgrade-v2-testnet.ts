/**
 * Reports on the in-place upgrade of the deployed article collectible
 * contract, and prints what each of its steps would send.
 *
 *   bun scripts/contracts/upgrade-v2-testnet.ts \
 *     --expect <file> [--wasm <file>] [--max-requests <n>] \
 *     [--step <name> [--quiet <file>]]
 *
 * - Guarded by `assertScriptStellarTestnetOnly`; mainnet is refused in every
 *   form.
 * - It only reads and simulates. It has no signer and no way to send: a caller
 *   that may send hands a signer to `runStep` (upgrade-v2/run.ts), which holds
 *   every guard.
 * - Without `--step`: the report on all steps. With it: a dry run of that step
 *   and the confirmation value a send must repeat.
 * - The expectation file names the step log. No option names another one.
 * - Exit code 3 when the report names anything that stands in the way, 1 when
 *   a run is refused.
 * - Every request to the server counts, and the last line says how many there
 *   were. The run stops before it makes one too many.
 * - Every file must be the file itself, with no symbolic link in its path.
 */
import { Refusal } from './upgrade-v2/errors'
import { ALL_STEPS as STEPS, type StepName } from './upgrade-v2/expect'
import { readInput, readJson } from './upgrade-v2/files'
import { report } from './upgrade-v2/report'
import { realDeps, runStep, type Deps } from './upgrade-v2/run'

const MAX_REQUESTS = 30

export const USAGE = `Usage: bun scripts/contracts/upgrade-v2-testnet.ts --expect <file> [options]

  --expect <file>     JSON with expected values (v1, v2 "code-only", v3 "installed")
                      v2 requires paused=true and only upload, extend, upgrade
                      and rollback-code fees. Omit minter, minterFunding and otherKeys.
  --wasm <file>       The new contract Wasm
  --step <name>       Dry run of one step: ${STEPS.join(', ')}
  --review <file>     Fresh independent journal and inventory review for v3 resume
  --review-sha256 <hash>  Exact file digest from the independent reviewer, supplied separately
  --quiet <file>      JSON quiet statement to check with a dry run
  --max-requests <n>  Requests to the server at most; ${MAX_REQUESTS} when not given`

const OPTIONS = [
  'expect',
  'wasm',
  'step',
  'quiet',
  'review',
  'review-sha256',
  'max-requests',
]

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
  if (!values.has('expect')) throw new Error(USAGE)
  if (!/^[1-9]\d{0,3}$/.test(values.get('max-requests') ?? '1'))
    throw new Error(`Give --max-requests a number from 1 to 9999.\n${USAGE}`)
  return values
}

/** Counts what goes to the server, and lets no more than `most` through. */
class Counter {
  made = 0
  most = MAX_REQUESTS
  /** Set when a request was held back: the run has no answer then. */
  full = false

  over(fetcher: Deps['fetcher']): Deps['fetcher'] {
    return (url, init) => {
      if (this.made >= this.most) {
        this.full = true
        throw new Error('no more requests')
      }
      this.made++
      return fetcher(url, init)
    }
  }
}

async function run(
  argv: string[],
  env: Record<string, string | undefined>,
  given: Deps,
  print: (text: string) => void,
  counter: Counter
): Promise<number> {
  const values = parseArgs(argv)
  counter.most = Number(values.get('max-requests') ?? MAX_REQUESTS)
  const deps = { ...given, fetcher: counter.over(given.fetcher) }
  const wasmPath = values.get('wasm')
  const common = {
    env,
    expect: readJson(values.get('expect')!, 'the expectation file'),
    ...(wasmPath
      ? { wasm: new Uint8Array(readInput(wasmPath, 'the Wasm file')) }
      : {}),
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
  const reviewPath = values.get('review')
  const result = await runStep({
    ...common,
    step: step as StepName,
    ...(reviewPath
      ? {
          review: () => readInput(reviewPath, 'the resume review'),
          reviewSha256: values.get('review-sha256'),
        }
      : {}),
    ...(quietPath
      ? { quiet: () => readJson(quietPath, 'the quiet statement') }
      : {}),
  })
  print(JSON.stringify(result, null, 2))
  print('dry run: nothing was sent')
  return 0
}

export async function main(
  argv: string[],
  env: Record<string, string | undefined> = process.env,
  deps: Deps = realDeps,
  print: (text: string) => void = console.log
): Promise<number> {
  const counter = new Counter()
  try {
    return await run(argv, env, deps, print, counter)
  } catch (error) {
    const reason = counter.full
      ? new Refusal(
          'REQUEST_LIMIT',
          `the run needs more than the ${counter.most} requests it may make`
        )
      : error
    print(reason instanceof Error ? reason.message : String(reason))
    return 1
  } finally {
    print(`requests to the server: ${counter.made} of at most ${counter.most}`)
  }
}

if (import.meta.main)
  main(process.argv.slice(2)).then((code) => process.exit(code))
