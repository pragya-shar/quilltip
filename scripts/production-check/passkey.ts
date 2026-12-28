/** How long the network keeps the code that every passkey account needs. */
import {
  instanceWasmHash,
  passkeyEntries,
  type PasskeyCode,
} from '../contracts/ops-v2/ledger'
import type { EntryTtl } from './ttl'

const NOT_KNOWN =
  'How long the network keeps the code of passkey accounts is not known.'

/** The public record's values. `verifierWasm` saves a second request. */
export type PasskeyRecord = PasskeyCode & { verifierWasm: string }

/** Reads the three values from the table in the public deployment record. */
export function parsePasskeyRecord(markdown: string): PasskeyRecord {
  const read = (name: string, value: string): string => {
    const rows = [
      ...markdown.matchAll(
        new RegExp(`^\\| ${name} +\\| \`(${value})\` +\\|`, 'gm')
      ),
    ]
    if (rows.length !== 1)
      throw new Error(
        `The deployment record has ${rows.length} rows for ${name}, expected 1. ${NOT_KNOWN}`
      )
    return rows[0]![1]!
  }
  return {
    accountWasm: read('passkey account code', '[0-9a-f]{64}'),
    verifier: read('passkey verifier', 'C[A-Z2-7]{55}'),
    verifierWasm: read('passkey verifier code', '[0-9a-f]{64}'),
  }
}

export type LedgerAnswer = {
  latestLedger: number
  entries: { key: string; xdr: string; liveUntilLedger?: number }[]
}

/**
 * The three entries, by the names contracts:extend-v2 uses. `ask` gets all
 * three ledger keys at once.
 */
export async function passkeyTtls(
  record: PasskeyRecord,
  ask: (ledgerKeys: string[]) => Promise<LedgerAnswer>
): Promise<EntryTtl[]> {
  const needed = passkeyEntries(record, { verifier: record.verifierWasm })
  const { latestLedger, entries } = await ask(
    needed.map((e) => e.ledgerKey)
  ).catch((error: unknown) => {
    // The SDK throws an RPC error as an object that is not an Error.
    const reason = (error as { message?: unknown } | null)?.message
    throw new Error(`The network did not answer (${reason}). ${NOT_KNOWN}`)
  })
  const found = new Map(entries.map((e) => [e.key, e]))
  return needed.map((e) => {
    const entry = found.get(e.ledgerKey)
    if (entry && e.kind === 'instance') {
      const runs = instanceWasmHash(entry.xdr)
      if (runs !== record.verifierWasm)
        throw new Error(
          `The verifier runs code ${runs}, the deployment record names ${record.verifierWasm}. ${NOT_KNOWN}`
        )
    }
    return {
      label: `${e.owner} ${e.kind} ${e.wasmHash ?? e.contractId}`,
      liveUntilLedger: entry?.liveUntilLedger,
      latestLedger,
    }
  })
}
