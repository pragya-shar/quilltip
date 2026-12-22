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
  /** Last ledger the entry lives; undefined for an account, 0 once evicted. */
  liveUntil?: number
  /** Ledgers left; negative when the entry is archived. */
  remaining: number
}

export type Simulation = {
  raw: sdk.Api.RawSimulateTransactionResponse
  value: unknown
  /** Ledger keys (base64) the transaction reads, and those it may write. */
  footprint: { readOnly: string[]; readWrite: string[] }
  /** Ledger keys (base64) the transaction restores before it runs. */
  restores: string[]
}

export type Outcome =
  | { status: 'success' | 'failed'; ledger: number; feeCharged: string }
  | { status: 'absent' }
  | { status: 'pending' }

export type AccountState = {
  balance: bigint
  /** Promised to open offers. */
  selling: bigint
  /** Base reserves the account must keep. */
  reserves: number
  sequence: bigint
  /** Its own key signs for it, and no other key does. */
  onlyMasterSigns: boolean
  /** Its own key alone is enough for every step. */
  masterSigns: boolean
}

export type ContractInstance = {
  wasmHash: string
  entry: Entry
  /** The storage map as stored: base64 key and value, in order. */
  storage: [key: string, value: string][]
  /** Collectibles minted so far; null when the counter is not a `u32`. */
  tokens: number | null
  /** The same map by key name, decoded. */
  named: Map<string, unknown>
}

/**
 * What the contract writes to persistent storage, as far as it is shown: the
 * entries of the OpenZeppelin access control and those of a collectible.
 */
const STORED = [
  'ExistingRoles',
  'RoleAccounts',
  'HasRole',
  'RoleAccountsCount',
  'RoleAdmin',
  'Owner',
  'TokenArticle',
  'MintedArticle',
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

export function storedKey(
  contract: string,
  name: string,
  ...rest: xdr.ScVal[]
) {
  const key = xdr.ScVal.scvVec([symbol(name), ...rest]).toXDR('base64')
  return dataEntry('nft', contract, key, 'file').ledgerKey
}

export const roleKeys = {
  existing: (contract: string) => storedKey(contract, 'ExistingRoles'),
  has: (contract: string, holder: string, role: string) =>
    storedKey(contract, 'HasRole', address(holder), symbol(role)),
  count: (contract: string, role: string) =>
    storedKey(contract, 'RoleAccountsCount', symbol(role)),
  /** The role that administers a role. */
  admin: (contract: string, role: string) =>
    storedKey(contract, 'RoleAdmin', symbol(role)),
  /** The first holder of a role. */
  member: (contract: string, role: string) =>
    storedKey(
      contract,
      'RoleAccounts',
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({ key: symbol('index'), val: args.u32(0) }),
        new xdr.ScMapEntry({ key: symbol('role'), val: symbol(role) }),
      ])
    ),
}

export const tokenKeys = {
  owner: (contract: string, id: number) =>
    storedKey(contract, 'Owner', args.u32(id)),
  article: (contract: string, id: number) =>
    storedKey(contract, 'TokenArticle', args.u32(id)),
  /** `article`: the value of the `TokenArticle` entry. */
  minted: (contract: string, article: xdr.ScVal) =>
    storedKey(contract, 'MintedArticle', article),
}

const COUNTER_KEY = xdr.ScVal.scvVec([symbol('TokenIdCounter')]).toXDR('base64')

/** Whether this storage key is the token counter, which every mint moves. */
export const isCounter = (key: string) => key === COUNTER_KEY

/** The name of a stored entry of `contract`, or undefined. */
export function storedName(key: string, contract: string): string | undefined {
  const decoded = xdr.LedgerKey.fromXDR(key, 'base64')
  if (decoded.type !== 'contractData') return undefined
  const { contractData } = decoded
  if (Address.fromScAddress(contractData.contract).toString() !== contract)
    return undefined
  const native: unknown = scValToNative(contractData.key)
  if (!Array.isArray(native) || !STORED.includes(native[0] as string))
    return undefined
  return native
    .map((part) =>
      part instanceof Uint8Array
        ? Buffer.from(part).toString('hex')
        : typeof part === 'object'
          ? JSON.stringify(part)
          : part
    )
    .join(' ')
}

/** The ledger key of an entry, from what the entry itself says. */
function keyOfEntry(data: xdr.LedgerEntryData): string | undefined {
  if (data.type === 'account')
    return xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: data.account.accountId })
    ).toXDR('base64')
  if (data.type === 'contractData') {
    const { contract, key, durability } = data.contractData
    return xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({ contract, key, durability })
    ).toXDR('base64')
  }
  if (data.type === 'contractCode')
    return xdr.LedgerKey.contractCode(
      new xdr.LedgerKeyContractCode({ hash: data.contractCode.hash })
    ).toXDR('base64')
  return undefined
}

/** A host error as its type and code only, never the server's own text. */
function errorCode(text: string): string {
  const found = /Error\(([A-Za-z]{1,20}), (#?[A-Za-z0-9]{1,30})\)/.exec(text)
  return found ? `${found[1]} ${found[2]}` : 'no known error code'
}

type Reply = { [field: string]: unknown }

const malformed = (method: string) => new ReadFailed(`${method}: malformed`)
const isObject = (value: unknown): value is Reply =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0
export const isText = (value: unknown): value is string =>
  typeof value === 'string'
const isDigits = (value: unknown): value is string =>
  isText(value) && /^\d{1,19}$/.test(value)

/** A close time in seconds. The server writes it as text. */
function closeTimeOf(value: unknown): number {
  const seconds = isDigits(value) ? Number(value) : value
  if (!isCount(seconds) || seconds === 0) throw malformed('getTransaction')
  return seconds
}

const REREADS = 20

/** What a report was told, and at which ledgers. */
export class Kept {
  answers = new Map<string, { reply: Reply; ledger: number }>()
  entries = new Map<string, Entry | undefined>()
  ledger = 0
  reserve?: bigint
  /** The ledger of every answer. */
  ledgers: number[] = []
}

export class Chain {
  /**
   * No answer may be older than this ledger. It is the ledger of the last
   * transaction of the run: one server behind another can lag a send.
   */
  floor = 0

  constructor(
    readonly net: DeployNetwork,
    private readonly fetcher: Fetcher,
    private readonly sleep: (ms: number) => Promise<void>,
    /** For a report: the same question is asked once. */
    private readonly kept?: Kept
  ) {}

  /** One batch for an installed-state comparison. The next comparison
   * gets its own read, including after a signer prompt. */
  async snapshot(keys: string[]) {
    const copy = new Chain(this.net, this.fetcher, this.sleep, new Kept())
    copy.floor = this.floor
    const { ledger } = await copy.entries([...new Set(keys)])
    this.floor = ledger
    this.kept?.ledgers.push(ledger)
    return copy
  }

  private async call<T>(method: string, params: unknown): Promise<T> {
    try {
      return await rpc<T>(this.net, method, params, this.fetcher)
    } catch (error) {
      if (error instanceof RpcError) throw new ReadFailed(error.message)
      throw error
    }
  }

  /** A call whose answer is not older than `floor`. */
  private async fresh(
    method: string,
    params: unknown
  ): Promise<{ reply: Reply; ledger: number }> {
    const question = JSON.stringify([method, params])
    const known = this.kept?.answers.get(question)
    if (known) return known
    for (let attempt = 0; ; attempt++) {
      const reply = await this.call<unknown>(method, params)
      if (!isObject(reply)) throw malformed(method)
      const ledger = reply.latestLedger
      if (!isCount(ledger)) throw malformed(method)
      if (ledger >= this.floor) {
        this.kept?.answers.set(question, { reply, ledger })
        this.kept?.ledgers.push(ledger)
        return { reply, ledger }
      }
      if (attempt >= REREADS)
        throw new ReadFailed(
          `${method}: the server is behind ledger ${this.floor}`
        )
      await this.sleep(1000)
    }
  }

  /** The entries of these ledger keys, in order. */
  async entries(
    keys: string[]
  ): Promise<{ ledger: number; found: (Entry | undefined)[] }> {
    const { kept } = this
    if (!kept) return this.readEntries(keys)
    const asked = keys.filter((key) => !kept.entries.has(key))
    if (asked.length > 0) {
      const { ledger, found } = await this.readEntries(asked)
      kept.ledger = ledger
      asked.forEach((key, index) => kept.entries.set(key, found[index]))
    }
    return {
      ledger: kept.ledger,
      found: keys.map((key) => kept.entries.get(key)),
    }
  }

  private async readEntries(
    keys: string[]
  ): Promise<{ ledger: number; found: (Entry | undefined)[] }> {
    const method = 'getLedgerEntries'
    const { reply, ledger } = await this.fresh(method, { keys })
    if (!Array.isArray(reply.entries)) throw malformed(method)
    const byKey = new Map<string, Entry>()
    for (const entry of reply.entries as unknown[]) {
      if (
        !isObject(entry) ||
        !isText(entry.key) ||
        !isText(entry.xdr) ||
        !keys.includes(entry.key) ||
        byKey.has(entry.key)
      )
        throw malformed(method)
      let data: xdr.LedgerEntryData
      try {
        data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64')
      } catch {
        throw malformed(method)
      }
      if (keyOfEntry(data) !== entry.key) throw malformed(method)
      const liveUntil = entry.liveUntilLedgerSeq
      if (data.type === 'account') {
        byKey.set(entry.key, { data, ledger, remaining: 0 })
        continue
      }
      if (!isCount(liveUntil)) throw malformed(method)
      byKey.set(entry.key, {
        data,
        ledger,
        liveUntil,
        remaining: liveUntil - ledger,
      })
    }
    return { ledger, found: keys.map((key) => byKey.get(key)) }
  }

  async entry(key: string): Promise<Entry | undefined> {
    return (await this.entries([key])).found[0]
  }

  async instance(id: string): Promise<ContractInstance | undefined> {
    const entry = await this.entry(instanceKey(id))
    if (!entry) return undefined
    const value =
      entry.data.type === 'contractData' ? entry.data.contractData.val : null
    if (
      value?.type !== 'scvContractInstance' ||
      value.instance.executable.type !== 'contractExecutableWasm'
    )
      throw new ReadFailed('the contract instance is malformed')
    const storage = value.instance.storage ?? []
    const counter = storage.find((item) =>
      isCounter(item.key.toXDR('base64'))
    )?.val
    return {
      wasmHash: Buffer.from(
        value.instance.executable.wasmHash.toBytes()
      ).toString('hex'),
      entry,
      // The contract writes the counter with its first collectible.
      tokens: !counter ? 0 : counter.type === 'scvU32' ? counter.u32 : null,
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
    wasmHash: string
  ): Promise<
    { remaining: number; liveUntil?: number; bytes: number } | undefined
  > {
    const entry = await this.entry(codeKey(wasmHash))
    if (!entry) return undefined
    if (entry.data.type !== 'contractCode')
      throw new ReadFailed('the code entry is malformed')
    const { code } = entry.data.contractCode
    if (sha256(code) !== wasmHash)
      throw new Refusal('PROOF', 'the code entry holds other bytes')
    const { remaining, liveUntil } = entry
    return { remaining, liveUntil, bytes: code.length }
  }

  async account(id: string): Promise<AccountState | undefined> {
    const entry = await this.entry(accountKey(id))
    if (!entry) return undefined
    if (entry.data.type !== 'account')
      throw new ReadFailed('the account entry is malformed')
    const { balance, seqNum, signers, thresholds, numSubEntries, ext } =
      entry.data.account
    const more = ext.type === 'v1' ? ext.v1 : undefined
    const sponsors = more?.ext.type === 'v2' ? more.ext.v2 : undefined
    const [weight = 0, low = 0, medium = 0] = thresholds.toBytes()
    return {
      balance,
      selling: more?.liabilities.selling ?? BigInt(0),
      // Two for the account itself, one for each entry it pays for.
      reserves:
        2 +
        numSubEntries +
        (sponsors?.numSponsoring ?? 0) -
        (sponsors?.numSponsored ?? 0),
      sequence: BigInt(seqNum.toString()),
      onlyMasterSigns:
        signers.length === 0 && thresholds.toBytes().join() === '1,0,0,0',
      // Sending needs the low threshold, each operation of a step the medium.
      masterSigns: weight >= Math.max(1, low, medium),
    }
  }

  async simulate(tx: Transaction): Promise<Simulation> {
    const method = 'simulateTransaction'
    const { reply } = await this.fresh(method, { transaction: tx.toXDR() })
    if (reply.error !== undefined) {
      if (!isText(reply.error)) throw malformed(method)
      throw new Refusal(
        'SIMULATION',
        `the call fails: ${errorCode(reply.error)}`
      )
    }
    if (reply.restorePreamble !== undefined)
      throw new Refusal(
        'RESTORE',
        'the simulation asks for a separate restore first; nothing was sent'
      )
    // One result for a contract call or an upload, none for an extension.
    const invokes = tx.operations[0]?.type === 'invokeHostFunction'
    const results = reply.results === undefined && !invokes ? [] : reply.results
    if (
      !isText(reply.transactionData) ||
      !isDigits(reply.minResourceFee) ||
      !Array.isArray(results) ||
      results.length !== (invokes ? 1 : 0)
    )
      throw malformed(method)
    const result = results[0] as unknown
    if (invokes && (!isObject(result) || !isText(result.xdr)))
      throw malformed(method)
    const { xdr: value, auth = [] } = (result ?? {}) as {
      xdr?: string
      auth?: string[]
    }
    try {
      const data = xdr.SorobanTransactionData.fromXDR(
        reply.transactionData,
        'base64'
      )
      if (data.resourceFee !== BigInt(reply.minResourceFee))
        throw malformed(method)
      const { readOnly, readWrite } = data.resources.footprint
      const archived =
        data.ext.type === 'resourceExt'
          ? data.ext.resourceExt.archivedSorobanEntries
          : []
      for (const entry of auth)
        xdr.SorobanAuthorizationEntry.fromXDR(entry, 'base64')
      // An index that names no written entry is no answer.
      if (archived.some((index) => !readWrite[index])) throw malformed(method)
      return {
        raw: reply as unknown as sdk.Api.RawSimulateTransactionResponse,
        value:
          value === undefined
            ? undefined
            : (scValToNative(xdr.ScVal.fromXDR(value, 'base64')) as unknown),
        footprint: {
          readOnly: readOnly.map((key) => key.toXDR('base64')),
          readWrite: readWrite.map((key) => key.toXDR('base64')),
        },
        restores: archived
          .map((index) => readWrite[index]!.toXDR('base64'))
          .sort(),
      }
    } catch {
      throw malformed(method)
    }
  }

  /**
   * The answer of a contract call that is simulated and never sent. An answer
   * of another type than the function returns is a failed read.
   */
  async view<T>(
    contract: string,
    source: string,
    fn: string,
    returns: (value: unknown) => value is T,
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
    const { value } = await this.simulate(tx)
    if (!returns(value)) throw new ReadFailed(`${fn}: malformed`)
    return value
  }

  /** Hands the envelope over. Only `lookup` says what became of it. */
  async send(envelope: string): Promise<void> {
    await this.call('sendTransaction', { transaction: envelope })
  }

  private async transaction(txHash: string) {
    const { reply, ledger } = await this.fresh('getTransaction', {
      hash: txHash,
    })
    const latest = closeTimeOf(reply.latestLedgerCloseTime)
    const oldest = closeTimeOf(reply.oldestLedgerCloseTime)
    if (
      oldest > latest ||
      !['SUCCESS', 'FAILED', 'NOT_FOUND'].includes(reply.status as string)
    )
      throw malformed('getTransaction')
    return { reply, ledger, latest, oldest }
  }

  /** The transaction hash of an envelope; undefined when it is none. */
  private hashOf(envelope: unknown): string | undefined {
    if (!isText(envelope)) return undefined
    try {
      const tx = TransactionBuilder.fromXDR(envelope, this.net.passphrase)
      return Buffer.from(tx.hash()).toString('hex')
    } catch {
      return undefined
    }
  }

  /** Stroops an account keeps for each entry, from the latest ledger. */
  async baseReserve(): Promise<bigint> {
    const { kept } = this
    if (kept?.reserve) return kept.reserve
    const method = 'getLatestLedger'
    const reply = await this.call<unknown>(method, {})
    if (!isObject(reply) || !isText(reply.headerXdr)) throw malformed(method)
    let header: xdr.LedgerHeader
    try {
      header = xdr.LedgerHeader.fromXDR(reply.headerXdr, 'base64')
    } catch {
      throw malformed(method)
    }
    if (header.ledgerSeq !== reply.sequence || !(header.baseReserve > 0))
      throw malformed(method)
    const reserve = BigInt(header.baseReserve)
    if (kept) {
      kept.reserve = reserve
      kept.ledgers.push(header.ledgerSeq)
    }
    return reserve
  }

  /** Close time of the latest ledger, in seconds. */
  async closeTime(): Promise<number> {
    return (await this.transaction('0'.repeat(64))).latest
  }

  /**
   * What became of an envelope. `absent` is proven from ledger close times
   * alone: the server's history goes from before the send (`closedAt`) to past
   * the last ledger it could land in (`maxTime`), and it is not there.
   */
  async lookup(
    txHash: string,
    sent: { closedAt: number; maxTime: number; bid: string }
  ): Promise<Outcome> {
    const { reply, ledger, latest, oldest } = await this.transaction(txHash)
    if (reply.status === 'NOT_FOUND') {
      if (latest <= sent.maxTime) return { status: 'pending' }
      if (!(oldest <= sent.closedAt && sent.closedAt < sent.maxTime))
        throw new ReadFailed(
          `the server no longer holds the time of envelope ${txHash}; look it up elsewhere`
        )
      return { status: 'absent' }
    }
    const result = resultOf(reply.resultXdr)
    const landed = reply.status === 'SUCCESS'
    if (
      !result ||
      !isCount(reply.ledger) ||
      reply.ledger === 0 ||
      reply.ledger > ledger ||
      landed !== result.succeeded ||
      !isDigits(result.feeCharged) ||
      BigInt(result.feeCharged) > BigInt(sent.bid) ||
      this.hashOf(reply.envelopeXdr) !== txHash
    )
      throw malformed('getTransaction')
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

/** SHA-256 of a value as JSON. */
export const digest = (value: unknown) =>
  sha256(Buffer.from(JSON.stringify(value)))
