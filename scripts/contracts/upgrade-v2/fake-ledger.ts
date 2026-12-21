/**
 * A ledger in memory behind the RPC methods the upgrade tool calls, for unit
 * tests. It stores real ledger entries and applies upgrade steps to them;
 * it checks signature, sequence and time like the network does.
 */
import {
  Address,
  Keypair,
  TransactionBuilder,
  hash,
  nativeToScVal,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'

import { Client as NftClient } from '../../../lib/stellar/v2/bindings/nft'
import { TESTNET_PASSPHRASE } from '../deploy-v2/network'
import {
  accountKey,
  args,
  codeKey,
  instanceKey,
  roleKeys,
  sha256,
  tokenKeys,
} from './chain'
import { STEPS, type Expectation, type QuietStatement } from './expect'
import type { Deps, StepSigner } from './run'

const key = (name: string) =>
  Keypair.fromRawEd25519Seed(hash(Buffer.from(name)))
const id = (name: string) =>
  Address.contract(Buffer.from(hash(Buffer.from(name)))).toString()

export const KEYS = {
  deployer: key('deployer'),
  admin: key('admin'),
  pauser: key('pauser'),
  upgrader: key('upgrader'),
  minter: key('minter'),
  other: key('other'),
}
export const NFT = id('nft')
export const BASE_URI = 'https://example.org/api/nft/'

/** A Wasm with nothing but the interface section these functions need. */
export function wasmWith(functions: string[], salt = ''): Uint8Array {
  const { spec } = new NftClient({
    contractId: NFT,
    networkPassphrase: TESTNET_PASSPHRASE,
    rpcUrl: 'http://localhost:1',
    allowHttp: true,
  })
  const name = Buffer.from(`contractspecv0`)
  const entries = functions.map((fn) =>
    Buffer.from(xdr.ScSpecEntry.scSpecEntryFunctionV0(spec.getFunc(fn)).toXDR())
  )
  const section = (title: Buffer, body: Buffer) => {
    const content = Buffer.concat([Buffer.from([title.length]), title, body])
    const size: number[] = []
    for (let left = content.length; ; left >>= 7) {
      size.push((left & 0x7f) | (left > 0x7f ? 0x80 : 0))
      if (left <= 0x7f) break
    }
    return Buffer.concat([Buffer.from([0, ...size]), content])
  }
  return Buffer.concat([
    Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
    section(name, Buffer.concat(entries)),
    section(Buffer.from('salt'), Buffer.from(salt)),
  ])
}

export const OLD_WASM = wasmWith(['upgrade'], 'old')
export const NEW_WASM = wasmWith(['upgrade', 'mint_eligible'], 'new')

export const EXPECT: Expectation = {
  version: 1,
  network: 'TESTNET',
  nftContractId: NFT,
  coreContractId: id('core'),
  balanceContractId: id('balance'),
  chainEpoch: 'epoch-1',
  deployment: 'backend-1',
  oldWasmSha256: sha256(OLD_WASM),
  newWasmSha256: sha256(NEW_WASM),
  deployer: KEYS.deployer.publicKey(),
  admin: KEYS.admin.publicKey(),
  upgrader: KEYS.upgrader.publicKey(),
  minter: KEYS.minter.publicKey(),
  startSequences: { deployer: '7', admin: '7', upgrader: '7' },
  // A test that reaches the log names one of its own.
  stepLog: '/no-such-folder/steps.jsonl',
  chargedBefore: { forward: '0', back: '0' },
  otherKeys: [KEYS.other.publicKey()],
  minterFunding: '1000000000',
  state: {
    thresholdToken: id('token'),
    threshold: '50000000',
    baseUri: BASE_URI,
    name: 'Articles',
    symbol: 'ART',
    schemaVersion: 1,
    tokenCount: 1,
    paused: false,
  },
  fees: {
    inclusion: '1000',
    forward: '3000000000',
    back: '200000000',
    steps: {
      ...(Object.fromEntries(STEPS.map((step) => [step, '5000000'])) as Record<
        (typeof STEPS)[number],
        string
      >),
      upload: '100000000',
      extend: '1200000000',
    },
  },
}

/** Contract storage names are one-symbol vectors. */
const storageKey = (name: string) => xdr.ScVal.scvVec([args.symbol(name)])

export const START = Date.parse('2030-01-01T00:00:00Z')
const MIN_TTL = 120_960
const CODE_FEE = 40_000_000
const CALL_FEE = 200_000

function readOnlyOf(tx: Transaction): xdr.LedgerKey[] {
  const envelope = tx.toEnvelope()
  const ext = envelope.type === 'envelopeTypeTx' ? envelope.v1.tx.ext : null
  return ext?.type === 'sorobanData'
    ? ext.sorobanData.resources.footprint.readOnly
    : []
}

/** What the server answers wrongly from now on. */
export type Fault =
  /** One more entry than was asked for. */
  | 'extra-entry'
  | 'close-time-zero'
  | 'unknown-status'
  /** The status says the opposite of the result. */
  | 'other-status'

type Footprint = { readOnly: string[]; readWrite: string[] }
type Stored = { data: xdr.LedgerEntryData; until?: number }
type Call = { fn: string; given: xdr.ScVal[] }

export class FakeLedger {
  now = START
  sequence = 1_000_000
  passphrase: string = TESTNET_PASSPHRASE
  entries = new Map<string, Stored>()
  /** Envelopes handed over, in order. */
  sent: Transaction[] = []
  /** Those of them the network did not take: sequence, time or signature. */
  refused: Transaction[] = []
  requests: string[] = []
  token = { owner: KEYS.other.publicKey(), article: 'ab'.repeat(32) }
  /** What reads of a later token answer instead of their own values. */
  later = new Map<number, { owner?: string; article?: string; back?: number }>()
  /** Methods that answer with an HTTP error. */
  down = new Set<string>()
  /** What happens to the next envelope. */
  next: 'land' | 'fail' | 'drop' | 'land-unanswered' = 'land'
  /** Extra resource fee of every simulation. */
  surcharge = 0
  /** Restore keys every simulation claims on top of its own. */
  extraRestores: string[] = []
  /** Restores that no simulation names. */
  lostRestores: string[] = []
  preamble = false
  /** Changes the footprint that a simulation proposes. */
  footprint: (found: Footprint) => Footprint = (found) => found
  /** Changes the authorization that a simulation proposes. */
  auth: (
    entry: xdr.SorobanAuthorizationEntry
  ) => xdr.SorobanAuthorizationEntry[] = (entry) => [entry]
  fault?: Fault
  /** Holders of a role beyond the first, by index. */
  members = new Map<number, xdr.ScVal>()
  /** Stroops for each entry an account keeps. */
  baseReserve = 5_000_000
  /** Code under which a read of token 0 fails. */
  unreadable?: string
  /** A contract function that fails. */
  failing?: string
  /** Runs before a request is answered. */
  onRequest: (method: string) => void = () => {}
  private results = new Map<
    string,
    { ok: boolean; ledger: number; fee: string; envelope: string }
  >()

  constructor() {
    for (const who of ['deployer', 'admin', 'upgrader'] as const)
      this.setAccount(KEYS[who].publicKey(), BigInt(70_000_000_000))
    this.setCode(OLD_WASM, 1_500_000)
    this.setInstance(EXPECT.oldWasmSha256)
    // The role entries of the deployed contract are archived.
    this.setRole('upgrader', EXPECT.upgrader, -1)
    this.setRole('pauser', KEYS.other.publicKey(), -1)
    this.set(roleKeys.existing(NFT), args.symbol('roles'), 500_000)
    const article = args.bytes(this.token.article)
    this.set(tokenKeys.owner(NFT, 0), args.address(this.token.owner), 300_000)
    this.set(tokenKeys.article(NFT, 0), article, 200_000)
    this.set(tokenKeys.minted(NFT, article), args.u32(0), 100_000)
  }

  // ------------------------------------------------------------ entries

  set(ledgerKey: string, val: xdr.ScVal, remaining: number) {
    const decoded = xdr.LedgerKey.fromXDR(ledgerKey, 'base64')
    if (decoded.type !== 'contractData') throw new Error('not a data key')
    const { contract, key, durability } = decoded.contractData
    this.entries.set(ledgerKey, {
      data: xdr.LedgerEntryData.contractData(
        new xdr.ContractDataEntry({
          ext: xdr.ExtensionPoint.v0(),
          contract,
          key,
          durability,
          val,
        })
      ),
      until: this.sequence + remaining,
    })
  }

  setAccount(
    address: string,
    balance: bigint,
    sequence = BigInt(7),
    signers: string[] = [],
    ext: xdr.AccountEntryExt = xdr.AccountEntryExt.v0(),
    thresholds = [1, 0, 0, 0]
  ) {
    this.entries.set(accountKey(address), {
      data: xdr.LedgerEntryData.account(
        new xdr.AccountEntry({
          accountId: Keypair.fromPublicKey(address).xdrAccountId(),
          balance,
          seqNum: sequence,
          numSubEntries: signers.length,
          inflationDest: null,
          flags: 0,
          homeDomain: '',
          thresholds: Buffer.from(thresholds),
          signers: signers.map(
            (signer) =>
              new xdr.Signer({
                key: xdr.SignerKey.signerKeyTypeEd25519(
                  Keypair.fromPublicKey(signer).rawPublicKey()
                ),
                weight: 1,
              })
          ),
          ext,
        })
      ),
    })
  }

  setCode(wasm: Uint8Array, remaining: number, name = sha256(wasm)) {
    this.entries.set(codeKey(name), {
      data: xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({
          ext: xdr.ContractCodeEntryExt.v0(),
          hash: name,
          code: wasm,
        })
      ),
      until: this.sequence + remaining,
    })
  }

  setInstance(wasmHash: string, change: Record<string, xdr.ScVal> = {}) {
    const { state } = EXPECT
    const values: Record<string, xdr.ScVal> = {
      Admin: args.address(EXPECT.admin),
      Core: args.address(EXPECT.coreContractId),
      Metadata: xdr.ScVal.scvMap(
        Object.entries({
          base_uri: state.baseUri,
          name: state.name,
          symbol: state.symbol,
        }).map(
          ([name, value]) =>
            new xdr.ScMapEntry({
              key: args.symbol(name),
              val: nativeToScVal(value),
            })
        )
      ),
      SchemaVersion: args.u32(state.schemaVersion),
      Threshold: nativeToScVal(BigInt(state.threshold), { type: 'i128' }),
      ThresholdToken: args.address(state.thresholdToken),
      TokenIdCounter: args.u32(1),
      ...change,
    }
    this.set(
      instanceKey(NFT),
      xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
          storage: Object.entries(values).map(
            ([name, val]) => new xdr.ScMapEntry({ key: storageKey(name), val })
          ),
        })
      ),
      1_500_000
    )
  }

  setRole(role: string, holder: string, remaining = MIN_TTL) {
    this.set(roleKeys.has(NFT, holder, role), args.u32(0), remaining)
    this.set(roleKeys.count(NFT, role), args.u32(1), remaining)
    this.set(roleKeys.member(NFT, role), args.address(holder), remaining)
  }

  /** Changes how long an entry lives; negative is archived. */
  setRemaining(ledgerKey: string, remaining: number) {
    this.entries.get(ledgerKey)!.until = this.sequence + remaining
  }

  remaining(ledgerKey: string): number | undefined {
    const until = this.entries.get(ledgerKey)?.until
    return until === undefined ? undefined : until - this.sequence
  }

  get wasmHash(): string {
    const { data } = this.entries.get(instanceKey(NFT))!
    if (
      data.type !== 'contractData' ||
      data.contractData.val.type !== 'scvContractInstance'
    )
      throw new Error('no instance')
    const { executable } = data.contractData.val.instance
    if (executable.type !== 'contractExecutableWasm') throw new Error('no Wasm')
    return Buffer.from(executable.wasmHash.toBytes()).toString('hex')
  }

  private value(ledgerKey: string): xdr.ScVal | undefined {
    const data = this.entries.get(ledgerKey)?.data
    return data?.type === 'contractData' ? data.contractData.val : undefined
  }

  // ------------------------------------------------------------ calls

  private callOf(tx: Transaction): Call {
    const operation = tx.operations[0]!
    if (operation.type === 'restoreFootprint')
      return { fn: 'restore', given: [] }
    if (operation.type === 'extendFootprintTtl')
      return { fn: 'extend', given: [args.u32(operation.extendTo)] }
    if (operation.type === 'createAccount') return { fn: 'create', given: [] }
    if (operation.type !== 'invokeHostFunction') throw new Error('unknown')
    const { func } = operation
    if (func.type === 'hostFunctionTypeUploadContractWasm')
      return {
        fn: 'upload',
        given: [xdr.ScVal.scvBytes(func.wasm)],
      }
    if (func.type !== 'hostFunctionTypeInvokeContract')
      throw new Error('unknown')
    const { functionName, args: given } = func.invokeContract
    return { fn: functionName.toString(), given }
  }

  private uploaded = ({ given }: Call) =>
    Buffer.from(scValToNative(given[0]!) as Uint8Array)

  private isArchived = (key: string) => (this.remaining(key) ?? 0) < 0

  /** The keys that a change of the role writes. */
  private roleOf({ given }: Call): string[] {
    const holder = scValToNative(given[0]!) as string
    const role = scValToNative(given[1]!) as string
    return [
      roleKeys.has(NFT, holder, role),
      roleKeys.count(NFT, role),
      roleKeys.member(NFT, role),
      roleKeys.existing(NFT),
    ]
  }

  /**
   * The footprint that the network proposes for the call. What is read and
   * archived is among the written keys: the call restores it.
   */
  private footprintOf(call: Call, tx: Transaction): Footprint {
    const { readOnly, readWrite } = this.keysOf(call, tx)
    const archived =
      call.fn === 'extend' ? [] : readOnly.filter(this.isArchived)
    return {
      readOnly: readOnly.filter((key) => !archived.includes(key)),
      readWrite: [...archived, ...readWrite],
    }
  }

  private restoresOf = (call: Call, tx: Transaction) =>
    this.footprintOf(call, tx).readWrite.filter(this.isArchived)

  private keysOf(call: Call, tx: Transaction): Footprint {
    const { fn, given } = call
    const instance = instanceKey(NFT)
    const running = this.entries.has(instance) ? codeKey(this.wasmHash) : ''
    switch (fn) {
      case 'restore': {
        const envelope = tx.toEnvelope()
        const ext =
          envelope.type === 'envelopeTypeTx' ? envelope.v1.tx.ext : null
        if (ext?.type !== 'sorobanData') throw new Error('missing restore set')
        return {
          readOnly: [],
          readWrite: ext.sorobanData.resources.footprint.readWrite.map((key) =>
            key.toXDR('base64')
          ),
        }
      }
      case 'pause':
        return {
          readOnly: [
            running,
            roleKeys.has(
              NFT,
              Address.fromScVal(given[0]!).toString(),
              'pauser'
            ),
          ],
          readWrite: [instance],
        }
      case 'unpause':
        return { readOnly: [running], readWrite: [instance] }
      case 'upload':
        return {
          readOnly: [],
          readWrite: [codeKey(sha256(this.uploaded(call)))],
        }
      case 'extend':
        // An entry that is not there is left out, without an error.
        return {
          readOnly: readOnlyOf(tx)
            .map((key) => key.toXDR('base64'))
            .filter((key) => this.entries.has(key)),
          readWrite: [],
        }
      case 'upgrade': {
        const wanted = Buffer.from(scValToNative(given[0]!) as Uint8Array)
        const operator = scValToNative(given[1]!) as string
        return {
          readOnly: [
            ...new Set([running, codeKey(wanted.toString('hex'))]),
            roleKeys.has(NFT, operator, 'upgrader'),
          ],
          readWrite: [instance],
        }
      }
      case 'grant_role':
      case 'revoke_role':
        return {
          readOnly: [
            instance,
            running,
            // Only the old code reads the role above the attester.
            ...(this.wasmHash === EXPECT.oldWasmSha256
              ? [roleKeys.admin(NFT, 'attester')]
              : []),
          ],
          readWrite: this.roleOf(call),
        }
      default:
        return { readOnly: [instance, running], readWrite: [] }
    }
  }

  /** Token 0 is `token`; a later one has an article of its own. */
  private articleOf = (tokenId: number) =>
    tokenId === 0
      ? this.token.article
      : (this.later.get(tokenId)?.article ??
        sha256(Buffer.from(`token ${tokenId}`)))

  private tokenOf(article: string): xdr.ScVal {
    for (let tokenId = 0; tokenId < 100; tokenId++)
      if (this.articleOf(tokenId) === article)
        return args.u32(this.later.get(tokenId)?.back ?? tokenId)
    return xdr.ScVal.scvVoid()
  }

  private answer({ fn, given }: Call): xdr.ScVal {
    const native = given.map((value) => scValToNative(value) as string)
    const none = xdr.ScVal.scvVoid()
    switch (fn) {
      case 'has_role':
        return this.value(roleKeys.has(NFT, native[0]!, native[1]!)) ?? none
      case 'get_role_member_count':
        return this.value(roleKeys.count(NFT, native[0]!)) ?? args.u32(0)
      case 'get_role_member':
        return Number(native[1]) === 0
          ? this.value(roleKeys.member(NFT, native[0]!))!
          : (this.members.get(Number(native[1])) ?? none)
      case 'owner_of':
        return args.address(
          this.later.get(Number(native[0]))?.owner ?? this.token.owner
        )
      case 'article_of_token':
        return args.bytes(this.articleOf(Number(native[0])))
      case 'token_of_article':
        return this.tokenOf(Buffer.from(native[0]!).toString('hex'))
      case 'token_uri':
        return nativeToScVal(`${BASE_URI}0`)
      default:
        return none
    }
  }

  private apply(tx: Transaction) {
    const call = this.callOf(tx)
    const { fn, given } = call
    for (const key of this.restoresOf(call, tx)) this.setRemaining(key, MIN_TTL)
    const native = given.map((value) => scValToNative(value) as string)
    if (fn === 'pause' || fn === 'unpause') {
      this.setInstance(this.wasmHash, {
        Paused: xdr.ScVal.scvBool(fn === 'pause'),
      })
    } else if (fn === 'upload') {
      const wasm = this.uploaded(call)
      const left = this.remaining(codeKey(sha256(wasm))) ?? MIN_TTL
      this.setCode(wasm, left)
    } else if (fn === 'extend') {
      for (const key of readOnlyOf(tx))
        this.setRemaining(key.toXDR('base64'), Number(scValToNative(given[0]!)))
    } else if (fn === 'upgrade') {
      // As on the network: another code, and the stored values stay.
      const value = this.value(instanceKey(NFT))
      if (value?.type !== 'scvContractInstance') throw new Error('not reached')
      this.set(
        instanceKey(NFT),
        xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(
              Buffer.from(native[0]!).toString('hex')
            ),
            storage: value.instance.storage,
          })
        ),
        this.remaining(instanceKey(NFT))!
      )
    } else if (fn === 'create') {
      const operation = tx.operations[0]!
      if (operation.type !== 'createAccount') throw new Error('not reached')
      const units = BigInt(operation.startingBalance.replace('.', ''))
      this.setAccount(operation.destination, units)
    } else if (fn === 'grant_role') {
      this.setRole(native[1]!, native[0]!)
    } else if (fn === 'revoke_role') {
      for (const key of this.roleOf(call).slice(0, 3)) this.entries.delete(key)
    }
  }

  // ------------------------------------------------------------ RPC

  /** A change of the contract needs the account that sends it. */
  private authOf(tx: Transaction): xdr.SorobanAuthorizationEntry[] {
    const operation = tx.operations[0]!
    if (
      operation.type !== 'invokeHostFunction' ||
      operation.func.type !== 'hostFunctionTypeInvokeContract' ||
      !['pause', 'unpause', 'upgrade', 'grant_role', 'revoke_role'].includes(
        this.callOf(tx).fn
      )
    )
      return []
    return this.auth(
      new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function:
            xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
              operation.func.invokeContract
            ),
          subInvocations: [],
        }),
      })
    )
  }

  private simulate(envelope: string) {
    const tx = TransactionBuilder.fromXDR(
      envelope,
      this.passphrase
    ) as Transaction
    const call = this.callOf(tx)
    if (
      call.fn === this.failing ||
      (!['upload', 'extend'].includes(call.fn) &&
        !this.entries.has(instanceKey(NFT))) ||
      (call.fn === 'owner_of' && this.wasmHash === this.unreadable)
    )
      return {
        latestLedger: this.sequence,
        error: 'HostError: Error(Contract, #1)',
      }
    const restores = [
      ...(call.fn === 'restore' ? [] : this.restoresOf(call, tx)),
      ...this.extraRestores,
    ].filter((key) => !this.lostRestores.includes(key))
    const found = this.footprint(this.footprintOf(call, tx))
    const readWrite = [...new Set([...found.readWrite, ...this.extraRestores])]
    const cost =
      (call.fn === 'upload'
        ? CODE_FEE
        : call.fn === 'extend'
          ? CALL_FEE * 10
          : CALL_FEE) + this.surcharge
    const keys = (list: string[]) =>
      list.map((key) => xdr.LedgerKey.fromXDR(key, 'base64'))
    const data = new xdr.SorobanTransactionData({
      ext:
        restores.length > 0
          ? xdr.SorobanTransactionDataExt.resourceExt(
              new xdr.SorobanResourcesExtV0({
                archivedSorobanEntries: restores.map((key) =>
                  readWrite.indexOf(key)
                ),
              })
            )
          : xdr.SorobanTransactionDataExt.v0(),
      resources: new xdr.SorobanResources({
        footprint: new xdr.LedgerFootprint({
          readOnly: keys(found.readOnly),
          readWrite: keys(readWrite),
        }),
        instructions: 1,
        diskReadBytes: 1,
        writeBytes: 1,
      }),
      resourceFee: BigInt(cost),
    }).toXDR('base64')
    return {
      id: '1',
      latestLedger: this.sequence,
      events: [],
      minResourceFee: String(cost),
      transactionData: data,
      // The network leaves the field out when there is no result.
      ...(call.fn === 'extend' || call.fn === 'restore'
        ? {}
        : {
            results: [
              {
                auth: this.authOf(tx).map((entry) => entry.toXDR('base64')),
                xdr: this.answer(call).toXDR('base64'),
              },
            ],
          }),
      ...(this.preamble
        ? { restorePreamble: { minResourceFee: '1', transactionData: data } }
        : {}),
    }
  }

  private send(envelope: string): { status: 'PENDING' | 'ERROR' } {
    const tx = TransactionBuilder.fromXDR(
      envelope,
      this.passphrase
    ) as Transaction
    this.sent.push(tx)
    const source = this.entries.get(accountKey(tx.source))?.data
    const valid =
      source?.type === 'account' &&
      BigInt(tx.sequence) === source.account.seqNum + BigInt(1) &&
      Number(tx.timeBounds!.maxTime) >= this.closeTime &&
      tx.signatures.length === 1 &&
      Keypair.fromPublicKey(tx.source).verify(
        tx.hash(),
        tx.signatures[0]!.signature.toBytes()
      )
    const { next } = this
    this.next = 'land'
    if (!valid) {
      this.refused.push(tx)
      return { status: 'ERROR' }
    }
    if (next === 'drop') return { status: 'PENDING' }
    this.sequence += 1
    const ok = next !== 'fail'
    if (ok) this.apply(tx)
    const charged = BigInt(tx.fee) - BigInt(100)
    this.setAccount(
      tx.source,
      source.account.balance - charged,
      BigInt(tx.sequence)
    )
    this.results.set(Buffer.from(tx.hash()).toString('hex'), {
      ok,
      ledger: this.sequence,
      fee: String(charged),
      envelope,
    })
    if (next === 'land-unanswered') throw new Error('no answer')
    return { status: 'PENDING' }
  }

  get closeTime(): number {
    return Math.floor(this.now / 1000)
  }

  private header(): xdr.LedgerHeader {
    const zero = '00'.repeat(32)
    return new xdr.LedgerHeader({
      ledgerVersion: 25,
      previousLedgerHash: zero,
      scpValue: new xdr.StellarValue({
        txSetHash: zero,
        closeTime: BigInt(this.closeTime),
        upgrades: [],
        ext: xdr.StellarValueExt.stellarValueBasic(),
      }),
      txSetResultHash: zero,
      bucketListHash: zero,
      ledgerSeq: this.sequence,
      totalCoins: BigInt(1),
      feePool: BigInt(0),
      inflationSeq: 0,
      idPool: BigInt(0),
      baseFee: 100,
      baseReserve: this.baseReserve,
      maxTxSetSize: 100,
      skipList: [zero, zero, zero, zero],
      ext: xdr.LedgerHeaderExt.v0(),
    })
  }

  private handle(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case 'getNetwork':
        return { passphrase: this.passphrase }
      case 'getLedgerEntries':
        return {
          latestLedger: this.sequence,
          entries: [
            ...(params.keys as string[]),
            ...(this.fault === 'extra-entry'
              ? [accountKey(EXPECT.admin), codeKey(EXPECT.oldWasmSha256)]
                  .filter((key) => !(params.keys as string[]).includes(key))
                  .slice(0, 1)
              : []),
          ].flatMap((key) => {
            const entry = this.entries.get(key)
            if (!entry) return []
            return {
              key,
              xdr: entry.data.toXDR('base64'),
              ...(entry.until === undefined
                ? {}
                : { liveUntilLedgerSeq: Math.max(0, entry.until) }),
            }
          }),
        }
      case 'simulateTransaction':
        return this.simulate(params.transaction as string)
      case 'sendTransaction':
        return this.send(params.transaction as string)
      case 'getTransaction': {
        const found = this.results.get(params.hash as string)
        const common = {
          latestLedger: this.sequence,
          latestLedgerCloseTime:
            this.fault === 'close-time-zero' ? '0' : String(this.closeTime),
          oldestLedgerCloseTime: String(this.closeTime - 86_400),
        }
        if (!found)
          return {
            ...common,
            status: this.fault === 'unknown-status' ? 'TRY_LATER' : 'NOT_FOUND',
          }
        const says = this.fault === 'other-status' ? !found.ok : found.ok
        return {
          ...common,
          status:
            this.fault === 'unknown-status'
              ? 'TRY_LATER'
              : says
                ? 'SUCCESS'
                : 'FAILED',
          txHash: params.hash,
          ledger: found.ledger,
          envelopeXdr: found.envelope,
          resultXdr: new xdr.TransactionResult({
            feeCharged: BigInt(found.fee),
            result: found.ok
              ? xdr.TransactionResultResult.txSuccess([])
              : xdr.TransactionResultResult.txFailed([]),
            ext: xdr.TransactionResultExt.v0(),
          }).toXDR('base64'),
        }
      }
      case 'getLatestLedger':
        return {
          id: '0'.repeat(64),
          protocolVersion: 25,
          sequence: this.sequence,
          headerXdr: this.header().toXDR('base64'),
        }
      default:
        throw new Error(`no such method ${method}`)
    }
  }

  deps: Deps = {
    pins: {
      oldWasmSha256: sha256(OLD_WASM),
      newWasmSha256: sha256(NEW_WASM),
      newWasmBytes: NEW_WASM.length,
    },
    now: () => this.now,
    sleep: async (ms) => {
      this.now += ms
    },
    fetcher: async (_url, init) => {
      const { method, params } = JSON.parse(init.body as string) as {
        method: string
        params: Record<string, unknown>
      }
      this.requests.push(method)
      this.onRequest(method)
      if (this.down.has(method)) return new Response('', { status: 503 })
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: this.handle(method, params),
      })
    },
  }
}

export const signerFor = (who: Keypair): StepSigner => ({
  address: who.publicKey(),
  sign: async (txHash) => who.sign(txHash),
})

export const quietAt = (
  now: number,
  change: Partial<QuietStatement> = {}
): QuietStatement => ({
  version: 1,
  nftContractId: EXPECT.nftContractId,
  coreContractId: EXPECT.coreContractId,
  balanceContractId: EXPECT.balanceContractId,
  chainEpoch: EXPECT.chainEpoch,
  deployment: EXPECT.deployment,
  worker: 'not_deployed',
  switch: 'absent',
  lease: 'absent',
  openEnvelopes: 0,
  readAt: new Date(now).toISOString(),
  ...change,
})
