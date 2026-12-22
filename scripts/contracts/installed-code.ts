/**
 * Compares the code of a contract installed on the Stellar testnet with a
 * build of this repository.
 *
 *   bun run contracts:installed-code --contract tab --wasm-dir <dir>
 *
 * The bindings check compares the committed clients with a build, and the
 * daily production check reads how long the installed code lives. A client can
 * therefore name a function that the installed contract does not have, with
 * both checks green. This command compares the two.
 *
 * `<dir>` is the output of scripts/contracts/build-reproducible.sh. The build
 * must be the one that the committed bindings come from. The contract ID comes
 * from the public deployment record, or from `--contract-id`.
 *
 * An old build, its clients and the old contract match each other. Before a
 * feature that needs newer code is turned on, `--for` names it, and the
 * installed contract must have its functions too:
 *
 *   bun run contracts:installed-code --contract tab --wasm-dir <dir> --for checked-funding
 *
 * Reads public ledger entries only. It needs no key and changes nothing.
 * Exits 0 when the installed bytes are those of the build, 1 when they are
 * not or a function of the feature is missing, and 2 when nothing was compared.
 */
import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import { setTimeout as sleep } from 'timers/promises'
import { parseArgs } from 'util'
import { StrKey, contract as sdkContract } from '@stellar/stellar-sdk'

import { CONTRACT_RECORD, parseContractIds } from '../production-check/ttl'
import { CONTRACTS, staleBindings } from './bindings'
import {
  TESTNET_PASSPHRASE,
  confirmNetwork,
  type DeployNetwork,
} from './deploy-v2/network'
import { commitHash, fit } from './deploy-v2/replies'
import { Chain, codeKey, sha256 } from './upgrade-v2/chain'
import { ReadFailed } from './upgrade-v2/errors'
import { inputsOf } from './upgrade-v2/steps'

const USAGE =
  'Usage: bun run contracts:installed-code --contract core|tab|nft --wasm-dir <dir> [--contract-id C…] [--for checked-funding]'

const NET: DeployNetwork = {
  operation: 'installed-code',
  network: 'TESTNET',
  passphrase: TESTNET_PASSPHRASE,
  rpcUrl: 'https://soroban-testnet.stellar.org',
  explorer: 'testnet',
}
const TIMEOUT_MS = 20_000

// ------------------------------------------------------------ Wasm

const METADATA = 'contractmetav0'

/**
 * The code of a Wasm without its build metadata, and that metadata. The build
 * writes the commit there, so two builds of the same source differ in it. A
 * Wasm can hold more than one metadata section.
 */
export function splitMetadata(wasm: Uint8Array): {
  code: Buffer
  metadata: Map<string, string>
} {
  const bytes = Buffer.from(wasm)
  const code = [bytes.subarray(0, 8)]
  const metadata = new Map<string, string>()
  let at = 8
  const size = () => {
    let value = 0
    for (let shift = 0; ; shift += 7) {
      const byte = bytes.readUInt8(at++)
      value += (byte & 0x7f) * 2 ** shift
      if (byte < 0x80) return value
    }
  }
  while (at < bytes.length) {
    const start = at
    const id = bytes.readUInt8(at++)
    const length = size()
    const end = at + length
    if (end > bytes.length) throw new Error('The Wasm is cut short.')
    const nameLength = id === 0 ? size() : 0
    if (bytes.toString('utf8', at, at + nameLength) === METADATA)
      readMetadata(bytes.subarray(at + nameLength, end), metadata)
    else code.push(bytes.subarray(start, end))
    at = end
  }
  return { code: Buffer.concat(code), metadata }
}

/** A stream of XDR `SCMetaEntry`: a version of 0, then a key and a value. */
function readMetadata(body: Buffer, into: Map<string, string>) {
  let at = 0
  const text = () => {
    const from = at + 4
    const length = body.readUInt32BE(at)
    at = from + Math.ceil(length / 4) * 4
    return body.toString('utf8', from, from + length)
  }
  while (at < body.length) {
    at += 4
    const key = text()
    into.set(key, text())
  }
}

const KINDS: Record<string, string> = {
  scSpecEntryFunctionV0: 'function',
  scSpecEntryEventV0: 'event',
  scSpecEntryUdtStructV0: 'struct',
  scSpecEntryUdtUnionV0: 'union',
  scSpecEntryUdtEnumV0: 'enum',
  scSpecEntryUdtErrorEnumV0: 'errors',
}

/** Each entry of the interface under its kind and name, as XDR. */
function interfaceOf(wasm: Uint8Array): Map<string, string> {
  const { entries } = sdkContract.Spec.fromWasm(wasm)
  return new Map(
    entries.map((entry) => {
      // A union as SDK 17 decodes it; its published types still differ.
      const { type, value } = entry as unknown as {
        type: string
        value: { name: { toString(): string } }
      }
      const name = `${KINDS[type] ?? 'entry'} ${value.name.toString()}`
      return [name, entry.toXDR('base64')]
    })
  )
}

export type Comparison = {
  /** `same code`: only the build metadata differs, so the hash does too. */
  verdict: 'identical' | 'same code' | 'different'
  onlyInBuild: string[]
  onlyInstalled: string[]
  /** Same kind and name with another content, a description included. */
  changed: string[]
}

export function compare(installed: Uint8Array, built: Uint8Array): Comparison {
  const before = interfaceOf(installed)
  const after = interfaceOf(built)
  return {
    verdict:
      sha256(installed) === sha256(built)
        ? 'identical'
        : splitMetadata(installed).code.equals(splitMetadata(built).code)
          ? 'same code'
          : 'different',
    onlyInBuild: [...after.keys()].filter((name) => !before.has(name)),
    onlyInstalled: [...before.keys()].filter((name) => !after.has(name)),
    changed: [...before.keys()].filter(
      (name) => after.has(name) && after.get(name) !== before.get(name)
    ),
  }
}

// ------------------------------------------------------------ features

/** The functions, as reviewed, that a switch needs in the installed code. */
const FEATURES: Record<
  string,
  { contract: string; functions: Record<string, string> }
> = {
  // CHECKED_TAB_FUNDING
  'checked-funding': {
    contract: 'tab',
    functions: {
      deposit_checked:
        '(reader: Address, amount: I128, expected_unlock: U32, reference: BytesN32, last_valid: U32)',
      open_session_checked:
        '(reader: Address, amount: I128, public_key: BytesN32, valid_until: U32, spend_limit: I128, expected_unlock: U32, reference: BytesN32, last_valid: U32) -> U32',
    },
  },
}

function signatureOf(spec: sdkContract.Spec, fn: string): string {
  const returned = spec
    .getFunc(fn)
    .outputs.map((output) => ` -> ${output.type.replace('scSpecType', '')}`)
  return `(${inputsOf(spec, fn)})${returned.join('')}`
}

/**
 * What the installed code lacks of these functions. The interface is a
 * description beside the code, so the code must export each function too.
 */
export function missingFor(
  functions: Record<string, string>,
  wasm: Uint8Array
): string[] {
  const spec = sdkContract.Spec.fromWasm(wasm)
  const declared = new Set(spec.funcs().map((fn) => fn.name.toString()))
  const exported = new Set(
    WebAssembly.Module.exports(new WebAssembly.Module(Buffer.from(wasm)))
      .filter(({ kind }) => kind === 'function')
      .map(({ name }) => name)
  )
  return Object.entries(functions).flatMap(([fn, reviewed]) =>
    !declared.has(fn)
      ? [`${fn} is missing`]
      : signatureOf(spec, fn) !== reviewed
        ? [`${fn} has another signature`]
        : !exported.has(fn)
          ? [`${fn} is declared but not exported`]
          : []
  )
}

// ------------------------------------------------------------ testnet

type Fetcher = ConstructorParameters<typeof Chain>[1]

/** The code that the instance runs, checked against the hash it names. */
export async function readInstalled(
  id: string,
  fetcher: Fetcher
): Promise<{ wasm: Uint8Array; ledger: number }> {
  await confirmNetwork(NET, fetcher)
  const chain = new Chain(NET, fetcher, (ms) => sleep(ms))
  const instance = await chain.instance(id)
  if (!instance) throw new ReadFailed('no contract at this ID')
  const entry = await chain.entry(codeKey(instance.wasmHash))
  if (entry?.data.type !== 'contractCode')
    throw new ReadFailed('the installed code is not on the network')
  if (instance.entry.remaining < 0 || entry.remaining < 0)
    throw new ReadFailed('the contract or its code is archived')
  const wasm = entry.data.contractCode.code
  if (sha256(wasm) !== instance.wasmHash)
    throw new ReadFailed('the code entry holds other bytes')
  return { wasm, ledger: instance.entry.ledger }
}

// ------------------------------------------------------------ command

const VERDICTS: Record<Comparison['verdict'], string> = {
  identical: 'IDENTICAL: testnet runs this build.',
  'same code':
    'OTHER BUILD: the code is the same, only the build metadata differs.',
  different: 'DIFFERENT: the installed code is not that of the build.',
}

/** The installed code is outside text: show a name only if it is one. */
const shown = (name: string) =>
  /^[a-z]+ \w{1,60}$/.test(name) ? name : 'an entry with an unexpected name'

function describe(label: string, wasm: Uint8Array): string {
  const commit = fit(
    commitHash,
    splitMetadata(wasm).metadata.get('commit_sha') ?? null
  )
  return `${label} ${sha256(wasm)}  ${wasm.length} bytes, commit ${commit}`
}

export type Deps = {
  fetcher: Fetcher
  stale: typeof staleBindings
  log: (line: string) => void
}

export async function run(argv: string[], deps: Deps): Promise<number> {
  const { log } = deps
  let values: {
    contract?: string
    'wasm-dir'?: string
    'contract-id'?: string
    for?: string
  }
  try {
    values = parseArgs({
      args: argv,
      options: {
        contract: { type: 'string' },
        'wasm-dir': { type: 'string' },
        'contract-id': { type: 'string' },
        for: { type: 'string' },
      },
    }).values
  } catch {
    log(USAGE)
    return 2
  }
  const c = CONTRACTS.find(({ name }) => name === values.contract)
  const wasmDir = values['wasm-dir']
  const given = values['contract-id']
  const feature = values.for === undefined ? undefined : FEATURES[values.for]
  if (
    !c ||
    !wasmDir ||
    (given !== undefined && !StrKey.isValidContract(given)) ||
    (values.for !== undefined && feature?.contract !== c.name)
  ) {
    log(USAGE)
    return 2
  }
  try {
    const path = resolve(wasmDir, c.wasm)
    const built = readFileSync(path)
    const stale = deps.stale(c, path)
    if (stale.length > 0) {
      log(
        `NOT COMPARED: the committed bindings come from another build (${stale.join(', ')}).`
      )
      return 2
    }
    const id =
      given ??
      parseContractIds(
        readFileSync(join(__dirname, '../..', CONTRACT_RECORD), 'utf8')
      )[c.name]
    const { wasm, ledger } = await readInstalled(id, deps.fetcher)
    const result = compare(wasm, built)
    log(`${c.name} ${id} on testnet at ledger ${ledger}`)
    log(describe('installed', wasm))
    log(describe('build    ', built))
    const differences = [
      ['only in the build', result.onlyInBuild],
      ['only on testnet', result.onlyInstalled],
      ['changed', result.changed],
    ] as const
    for (const [label, names] of differences)
      if (names.length > 0) log(`${label}: ${names.map(shown).join(', ')}`)
    // A dependency update alone can change the bytes.
    if (differences.every(([, names]) => names.length === 0))
      log('interface: the same functions, types, events and errors')
    log(VERDICTS[result.verdict])
    const missing = feature ? missingFor(feature.functions, wasm) : []
    if (feature)
      log(
        missing.length > 0
          ? `NOT READY for ${values.for} on testnet: ${missing.join(', ')}.`
          : `${values.for}: the installed contract exports ${Object.keys(feature.functions).join(' and ')} as reviewed.`
      )
    return result.verdict === 'identical' && missing.length === 0 ? 0 : 1
  } catch (error) {
    log(
      `NOT COMPARED: ${error instanceof Error ? error.message : String(error)}`
    )
    return 2
  }
}

if (import.meta.main)
  process.exitCode = await run(process.argv.slice(2), {
    fetcher: (url, init) =>
      fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }),
    stale: staleBindings,
    log: (line) => console.log(line),
  })
