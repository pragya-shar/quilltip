/** Contract ids and time-to-live rules for the deployed testnet contracts. */
import { xdr } from '@stellar/stellar-sdk'

import { LEDGERS_PER_DAY } from '../contracts/ops-v2/common'

/**
 * Fail while there is still time to extend an entry. This is below the 30
 * days at which contracts:extend-v2 extends one, so a routine extension
 * comes before the check fails.
 */
export const MIN_TTL_DAYS = 21

/** The public record of the contract set that the site uses. */
export const CONTRACT_RECORD = 'docs/contracts/v3-testnet-deployment.md'

export const CONTRACT_NAMES = ['core', 'tab', 'nft'] as const
export type ContractName = (typeof CONTRACT_NAMES)[number]

/** Reads the contract ids from the table in the public deployment record. */
export function parseContractIds(
  markdown: string
): Record<ContractName, string> {
  const set = markdown
    .split('<!-- contract-set:v3:start -->')[1]
    ?.split('<!-- contract-set:v3:end -->')[0]
  if (!set) throw new Error('The deployment record has no v3 contract set.')
  const read = (name: ContractName): string => {
    const rows = [
      ...set.matchAll(
        new RegExp(`^\\| ${name} +\\| \\[\`(C[A-Z2-7]{55})\`\\]`, 'gm')
      ),
    ]
    if (rows.length !== 1)
      throw new Error(
        `The deployment record has ${rows.length} rows for ${name}, expected 1.`
      )
    return rows[0]![1]!
  }
  return { core: read('core'), tab: read('tab'), nft: read('nft') }
}

/** A union as SDK 17 decodes it; its published types still differ. */
type Union<T> = { type: string; value: T }

/** The hash of the Wasm code that a contract instance entry runs. */
export function instanceWasmHash(entryXdr: string): string {
  const entry = xdr.LedgerEntryData.fromXDR(
    entryXdr,
    'base64'
  ) as unknown as Union<{
    val: Union<{ executable: Union<{ toXDR(): Uint8Array }> }>
  }>
  if (
    entry.type !== 'contractData' ||
    entry.value.val.type !== 'scvContractInstance' ||
    entry.value.val.value.executable.type !== 'contractExecutableWasm'
  )
    throw new Error('The entry is not an instance of a Wasm contract.')
  return Buffer.from(entry.value.val.value.executable.value.toXDR()).toString(
    'hex'
  )
}

export type EntryTtl = {
  label: string
  /** Last ledger in which the entry lives; undefined when RPC has no entry. */
  liveUntilLedger: number | undefined
  latestLedger: number
}

/** Days left at the network's 5-second target close time. */
export function daysLeft(liveUntilLedger: number, latestLedger: number) {
  return (liveUntilLedger - latestLedger) / LEDGERS_PER_DAY
}

/** The problem with an entry, or null when it lives long enough. */
export function ttlProblem(entry: EntryTtl): string | null {
  if (entry.liveUntilLedger === undefined)
    return `${entry.label}: no live entry on the network`
  const days = daysLeft(entry.liveUntilLedger, entry.latestLedger)
  // Written so that NaN fails.
  if (days > MIN_TTL_DAYS) return null
  return days < 0
    ? `${entry.label}: expired at ledger ${entry.liveUntilLedger}`
    : `${entry.label}: expires in ${days.toFixed(1)} days, ` +
        `at ledger ${entry.liveUntilLedger} (limit ${MIN_TTL_DAYS} days)`
}
