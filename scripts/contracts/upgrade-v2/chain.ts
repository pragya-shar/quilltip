/**
 * Reads, simulations and the one send of the upgrade tool, on the guarded RPC.
 * A read answers with a value or with `undefined` for an entry the ledger does
 * not hold; anything else throws `ReadFailed`.
 */
import {
  Account,
  Address,
  Keypair,
  Operation,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc as sdk,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'

import {
  RpcError,
  resultOf,
  rpc,
  type DeployNetwork,
} from '../deploy-v2/network'
import { codeEntry, dataEntry, instanceEntry } from '../ops-v2/ledger'
import { ReadFailed, Refusal } from './errors'

type Fetcher = NonNullable<Parameters<typeof rpc>[3]>

export type Entry = {
  data: xdr.LedgerEntryData
  ledger: number
  /** Ledgers left; negative when the entry is archived. */
  remaining: number
}

export type Simulation = {
  raw: sdk.Api.RawSimulateTransactionResponse
  value: unknown
  minResourceFee: bigint
  /** Ledger keys (base64) the transaction restores before it runs. */
  restores: string[]
}

export type Outcome =
  | { status: 'success' | 'failed'; ledger: number; feeCharged: string }
  | { status: 'absent' }
  | { status: 'pending' }

export type ContractInstance = {
  wasmHash: string
  remaining: number
  ledger: number
  /** The storage map as stored: base64 key and value, in order. */
  storage: [key: string, value: string][]
  /** The same map by key name, decoded. */
  named: Map<string, unknown>
}

/** Keys the OpenZeppelin access control writes to persistent storage. */
const ROLE_KEYS = [
  'ExistingRoles',
  'RoleAccounts',
  'HasRole',
  'RoleAccountsCount',
  'RoleAdmin',
]

const symbol = (name: string) => xdr.ScVal.scvSymbol(name)
const address = (value: string) => new Address(value).toScVal()

export const args = {
  symbol,
  address,
  bytes: (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, 'hex')),
  u32: (value: number) => nativeToScVal(value, { type: 'u32' }),
}

export const codeKey = (wasmHash: string) =>
  codeEntry('nft', wasmHash).ledgerKey
export const instanceKey = (id: string) => instanceEntry('nft', id).ledgerKey
export const accountKey = (id: string) =>
  xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(id).xdrAccountId(),
    })
  ).toXDR('base64')

function roleEntryKey(contract: string, name: string, ...rest: xdr.ScVal[]) {
  const key = xdr.ScVal.scvVec([symbol(name), ...rest]).toXDR('base64')
  return dataEntry('nft', contract, key, 'file').ledgerKey
}

export const roleKeys = {
  existing: (contract: string) => roleEntryKey(contract, 'ExistingRoles'),
  has: (contract: string, holder: string, role: string) =>
    roleEntryKey(contract, 'HasRole', address(holder), symbol(role)),
  count: (contract: string, role: string) =>
    roleEntryKey(contract, 'RoleAccountsCount', symbol(role)),
  /** The first holder of a role. */
  member: (contract: string, role: string) =>
    roleEntryKey(
      contract,
      'RoleAccounts',
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: symbol('index'), val: args.u32(0) }),
        new xdr.ScMapEntry({ key: symbol('role'), val: symbol(role) }),
      ])
    ),
}

/** The name of an access-control entry of `contract`, or undefined. */
export function roleEntryName(
  key: string,
  contract: string
): string | undefined {
  const decoded = xdr.LedgerKey.fromXDR(key, 'base64')
  if (decoded.type !== 'contractData') return undefined
  const { contractData } = decoded
  if (Address.fromScAddress(contractData.contract).toString() !== contract)
    return undefined
  const native: unknown = scValToNative(contractData.key)
  if (!Array.isArray(native) || !ROLE_KEYS.includes(native[0] as string))
    return undefined
  return native
    .map((part) => (typeof part === 'object' ? JSON.stringify(part) : part))
    .join(' ')
}

/** A host error as its type and code only, never the server's own text. */
function errorCode(text: string): string {
  const found = /Error\(([A-Za-z]{1,20}), (#?[A-Za-z0-9]{1,30})\)/.exec(text)
  return found ? `${found[1]} ${found[2]}` : 'no known error code'
}

export class Chain {
  constructor(
    readonly net: DeployNetwork,
    private readonly fetcher: Fetcher,
    private readonly sleep: (ms: number) => Promise<void>
  ) {}

  private async call<T>(method: string, params: unknown): Promise<T> {
    try {
      return await rpc<T>(this.net, method, params, this.fetcher)
    } catch (error) {
      if (error instanceof RpcError) throw new ReadFailed(error.message)
      throw error
    }
  }

  /**
   * The entries of these ledger keys, in order. `since` is a ledger the answer
   * must not be older than: one server behind another can lag a send.
   */
  async entries(
    keys: string[],
    since = 0
  ): Promise<{ ledger: number; found: (Entry | undefined)[] }> {
    for (let attempt = 0; ; attempt++) {
      const reply = await this.call<{
        latestLedger?: unknown
        entries?: { key: string; xdr: string; liveUntilLedgerSeq?: number }[]
      }>('getLedgerEntries', { keys })
      const ledger = reply.latestLedger
      if (typeof ledger !== 'number' || !Number.isSafeInteger(ledger))
        throw new ReadFailed('getLedgerEntries: malformed')
      if (ledger < since) {
        if (attempt >= 20)
          throw new ReadFailed(`the server is behind ledger ${since}`)
        await this.sleep(1000)
        continue
      }
      try {
        const byKey = new Map(
          (reply.entries ?? []).map((entry) => [entry.key, entry])
        )
        for (const key of byKey.keys())
          if (!keys.includes(key)) throw new Error('a key nobody asked for')
        const found = keys.map((key) => {
          const entry = byKey.get(key)
          if (!entry) return undefined
          const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64')
          const until = entry.liveUntilLedgerSeq
          if (data.type !== 'account' && typeof until !== 'number')
            throw new Error('no lifetime')
          return { data, ledger, remaining: (until ?? ledger) - ledger }
        })
        return { ledger, found }
      } catch {
        throw new ReadFailed('getLedgerEntries: malformed')
      }
    }
  }

  async entry(key: string, since = 0): Promise<Entry | undefined> {
    return (await this.entries([key], since)).found[0]
  }

  async instance(id: string, since = 0): Promise<ContractInstance | undefined> {
    const entry = await this.entry(instanceKey(id), since)
    if (!entry) return undefined
    const value =
      entry.data.type === 'contractData' ? entry.data.contractData.val : null
    if (
      value?.type !== 'scvContractInstance' ||
      value.instance.executable.type !== 'contractExecutableWasm'
    )
      throw new ReadFailed('the contract instance is malformed')
    const storage = value.instance.storage ?? []
    return {
      wasmHash: Buffer.from(
        value.instance.executable.wasmHash.toBytes()
      ).toString('hex'),
      remaining: entry.remaining,
      ledger: entry.ledger,
      storage: storage.map((item) => [
        item.key.toXDR('base64'),
        item.val.toXDR('base64'),
      ]),
      named: new Map(
        storage.map((item) => [
          [scValToNative(item.key)].flat().join(' '),
          scValToNative(item.val),
        ])
      ),
    }
  }

  /** Ledgers left of a code entry whose bytes hash to its own name. */
  async code(
    wasmHash: string,
    since = 0
  ): Promise<{ remaining: number; bytes: number } | undefined> {
    const entry = await this.entry(codeKey(wasmHash), since)
    if (!entry) return undefined
    if (entry.data.type !== 'contractCode')
      throw new ReadFailed('the code entry is malformed')
    const { code } = entry.data.contractCode
    if (sha256(code) !== wasmHash)
      throw new Refusal('PROOF', 'the code entry holds other bytes')
    return { remaining: entry.remaining, bytes: code.length }
  }

  async account(
    id: string,
    since = 0
  ): Promise<
    { balance: bigint; sequence: string; onlyMasterSigns: boolean } | undefined
  > {
    const entry = await this.entry(accountKey(id), since)
    if (!entry) return undefined
    if (entry.data.type !== 'account')
      throw new ReadFailed('the account entry is malformed')
    const { balance, seqNum, signers, thresholds } = entry.data.account
    return {
      balance,
      sequence: seqNum.toString(),
      onlyMasterSigns:
        signers.length === 0 && thresholds.toBytes().join() === '1,0,0,0',
    }
  }

  async simulate(tx: Transaction): Promise<Simulation> {
    const raw = await this.call<sdk.Api.RawSimulateTransactionResponse>(
      'simulateTransaction',
      { transaction: tx.toXDR() }
    )
    if (typeof raw.error === 'string')
      throw new Refusal('SIMULATION', `the call fails: ${errorCode(raw.error)}`)
    if (raw.restorePreamble?.transactionData)
      throw new Refusal(
        'RESTORE',
        'the simulation asks for a separate restore first; nothing was sent'
      )
    try {
      const data = xdr.SorobanTransactionData.fromXDR(
        raw.transactionData!,
        'base64'
      )
      const result = raw.results?.[0]
      const written = data.resources.footprint.readWrite
      const archived =
        data.ext.type === 'resourceExt'
          ? data.ext.resourceExt.archivedSorobanEntries
          : []
      for (const entry of result?.auth ?? []) {
        const auth = xdr.SorobanAuthorizationEntry.fromXDR(entry, 'base64')
        if (auth.credentials.type !== 'sorobanCredentialsSourceAccount')
          throw new Refusal('SIMULATION', 'the call needs another signature')
      }
      return {
        raw,
        value: result?.xdr
          ? (scValToNative(xdr.ScVal.fromXDR(result.xdr, 'base64')) as unknown)
          : undefined,
        minResourceFee: BigInt(raw.minResourceFee!),
        restores: archived
          .map((index) => written[index]!.toXDR('base64'))
          .sort(),
      }
    } catch (error) {
      if (error instanceof Refusal) throw error
      throw new ReadFailed('simulateTransaction: malformed')
    }
  }

  /** The answer of a contract call that is simulated and never sent. */
  async view<T>(
    contract: string,
    source: string,
    fn: string,
    ...given: xdr.ScVal[]
  ): Promise<T> {
    const tx = new TransactionBuilder(new Account(source, '0'), {
      fee: '100',
      networkPassphrase: this.net.passphrase,
      timebounds: { minTime: 0, maxTime: 0 },
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract,
          function: fn,
          args: given,
        })
      )
      .build()
    return (await this.simulate(tx)).value as T
  }

  /** Hands the envelope over. Only `lookup` says what became of it. */
  async send(envelope: string): Promise<void> {
    await this.call('sendTransaction', { transaction: envelope })
  }

  private async transaction(txHash: string) {
    const reply = await this.call<{
      status?: unknown
      ledger?: unknown
      resultXdr?: unknown
      latestLedgerCloseTime?: unknown
      oldestLedgerCloseTime?: unknown
    }>('getTransaction', { hash: txHash })
    const latest = Number(reply.latestLedgerCloseTime)
    const oldest = Number(reply.oldestLedgerCloseTime)
    if (!(latest > 0 && oldest > 0))
      throw new ReadFailed('getTransaction: malformed')
    return { reply, latest, oldest }
  }

  /** Close time of the latest ledger, in seconds. */
  async closeTime(): Promise<number> {
    return (await this.transaction('0'.repeat(64))).latest
  }

  /**
   * What became of an envelope. `absent` is proven: the server's history
   * covers the time it could land in, that time is over, and it is not there.
   */
  async lookup(
    txHash: string,
    window: { from: number; maxTime: number }
  ): Promise<Outcome> {
    const { reply, latest, oldest } = await this.transaction(txHash)
    if (reply.status === 'NOT_FOUND') {
      if (latest <= window.maxTime) return { status: 'pending' }
      if (oldest > window.from)
        throw new ReadFailed(
          `the server no longer holds the time of envelope ${txHash}; look it up elsewhere`
        )
      return { status: 'absent' }
    }
    const result = resultOf(reply.resultXdr)
    const landed = reply.status === 'SUCCESS'
    if (
      !result ||
      typeof reply.ledger !== 'number' ||
      (!landed && reply.status !== 'FAILED') ||
      landed !== result.succeeded
    )
      throw new ReadFailed('getTransaction: malformed')
    return {
      status: landed ? 'success' : 'failed',
      ledger: reply.ledger,
      feeCharged: result.feeCharged,
    }
  }
}

export function sha256(bytes: Uint8Array): string {
  return Buffer.from(hash(Buffer.from(bytes))).toString('hex')
}
