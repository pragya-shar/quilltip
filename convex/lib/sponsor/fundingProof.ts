/** Read-only evidence. The source that paid the fee need not have won. */
import {
  Address,
  StrKey,
  TransactionBuilder,
  xdr,
  type rpc,
} from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { ledgerOfCursor } from '../../chain/indexer'
import type { Doc } from '../../_generated/dataModel'
import { fundingWireShape } from '../chain/fundingApplied'
import { decodeContractEventXdr } from '../chain/events'
import { bytesToHex, hexToBytes } from '../chain/ids'
import { toStoredValue } from '../chain/indexerStore'
import { operationEventId } from '../chain/ownEvents'
import type { RawRpcEvent, RpcClient } from '../chain/rpc'
import { specForAdd, type Add } from './fundingStore'
import {
  addressCredentials,
  balanceCallArgs,
  checkRecordedAuth,
} from './policy'
import { knownNotLanded, type SponsorServer } from './run'

type Event = Pick<Doc<'chainEvents'>, 'type' | 'topics' | 'data' | 'ledger'>
// The indexer's fundingAppliedOf is supplied by the server at composition.
export type DecodeReceipt = (event: Event) => null | {
  reader: string
  reference: string
  amount: bigint
  expectedUnlock: number
  lastValid: number
  keyId?: number
}

type Receipt = NonNullable<Add['funding']['receipt']>
export type FundingRead = NonNullable<Add['funding']['evidence']>['first']
export type IndexedDeposit = Pick<
  Doc<'chainEvents'>,
  'txHash' | 'ledger' | 'eventId'
>
export type Proof = {
  execution: Required<NonNullable<Add['funding']['execution']>>
  receipt: Receipt
  balanceAfter: string
}
export type ExecutionEvidence =
  | { kind: 'found'; proof: Proof; checkedAt: number }
  | { kind: 'contradiction'; read: FundingRead }
  | { kind: 'absent'; checkedAt: number; unrelated?: IndexedDeposit[] }
  | { kind: 'waiting' | 'gap' | 'unavailable' }
export type FeeEvidence =
  | {
      kind: 'paid'
      hash: string
      success: boolean
      fee: string
      ledger: number
      checkedAt: number
    }
  | { kind: 'absent'; hash: string; checkedAt: number }
  | { kind: 'unknown' }
type Confirmed = rpc.Api.GetSuccessfulTransactionResponse
type Events = (Event & { eventId: string })[]

export function matchEffects(row: Add, events: Events, decode: DecodeReceipt) {
  const f = row.funding
  const names = [
    ...(f.expectedUnlock ? ['withdraw_cancelled'] : []),
    'deposited',
    ...(row.key ? ['key_registered'] : []),
    'funding_applied',
  ]
  if (
    events.length !== names.length ||
    events.some(
      (e, i) =>
        e.type !== names[i] ||
        e.topics[0] !== e.type ||
        e.topics[1] !== row.reader ||
        e.topics.length !== (e.type === 'funding_applied' ? 3 : 2) ||
        !e.data ||
        typeof e.data !== 'object' ||
        Array.isArray(e.data) ||
        (i > 0 && events[i - 1]!.eventId >= e.eventId)
    )
  )
    return null
  const companion = events[events.length - 1]!
  const facts = decode(companion)
  if (
    !facts ||
    facts.reader !== row.reader ||
    facts.reference !== f.reference ||
    facts.amount !== BigInt(row.amount) ||
    facts.expectedUnlock !== f.expectedUnlock ||
    facts.lastValid !== f.lastValid ||
    (facts.keyId !== undefined) !== !!row.key
  )
    return null
  const cancel = f.expectedUnlock ? events[0] : null
  const deposit = events[f.expectedUnlock ? 1 : 0]!
  const balanceAfter: unknown = deposit.data.balance_after
  if (
    deposit.data.amount !== row.amount ||
    typeof balanceAfter !== 'string' ||
    !/^[1-9][0-9]{0,38}$/.test(balanceAfter) ||
    BigInt(balanceAfter) < facts.amount ||
    (cancel && cancel.data.balance !== balanceAfter)
  )
    return null
  const key = row.key ? events[events.length - 2] : null
  if (
    row.key &&
    (!key ||
      key.data.key_id !== facts.keyId ||
      key.data.public_key !== row.key.publicKey ||
      key.data.valid_until !== row.key.validUntil ||
      key.data.spend_limit !== row.key.spendLimit)
  )
    return null
  return {
    balanceAfter,
    receipt: {
      companionEventId: companion.eventId,
      depositEventId: deposit.eventId,
      cancellationEventId: cancel?.eventId ?? null,
      keyId: facts.keyId ?? null,
      keyEventId: key?.eventId ?? null,
    },
  }
}

// Apply the same envelope and event checks whether the transaction proves
// this add or rules out a different deposit by this reader.
function verifiedEvent(
  row: Add,
  tx: Confirmed,
  eventId: string,
  passphrase: string
) {
  const { ledger, txHash, applicationOrder, events, envelopeXdr } = tx
  if (
    !Number.isSafeInteger(ledger) ||
    ledger < row.funding.firstLedger ||
    ledger > row.funding.lastValid ||
    !Number.isInteger(applicationOrder) ||
    applicationOrder < 1 ||
    applicationOrder >= 2 ** 20 ||
    !tx.resultXdr ||
    events.contractEventsXdr?.length !== 1 ||
    !events.contractEventsXdr[0]?.length
  )
    return null
  const envelope = TransactionBuilder.fromXDR(
    envelopeXdr.toXdr('base64'),
    passphrase
  )
  if (bytesToHex(envelope.hash()) !== txHash) return null
  const raw = events.contractEventsXdr[0].find(
    (_, i) => operationEventId(ledger, applicationOrder, 0, i) === eventId
  )
  if (
    raw?.type !== xdr.ContractEventType.contract ||
    !raw.contractId ||
    StrKey.encodeContract(raw.contractId.toBytes()) !==
      row.funding.tabContractId
  )
    return null
  const inner =
    'innerTransaction' in envelope ? envelope.innerTransaction : envelope
  const op = inner.operations.length === 1 ? inner.operations[0] : undefined
  const invocation =
    op?.type === 'invokeHostFunction' &&
    op.func.type === 'hostFunctionTypeInvokeContract'
      ? { call: op.func.invokeContract, signed: op.auth ?? [] }
      : null
  return { raw, invocation, events: events.contractEventsXdr[0] }
}

function verifyExecution(
  row: Add,
  tx: Confirmed,
  candidate: RawRpcEvent,
  passphrase: string,
  decode: DecodeReceipt
): Proof | 'gap' | null {
  const { ledger, txHash, applicationOrder } = tx
  const verified = verifiedEvent(row, tx, candidate.id, passphrase)
  if (!verified) return 'gap'
  const { raw, invocation, events } = verified
  // An omitted or misplaced event cannot establish a contradiction.
  if (
    // Check widths and map keys before native conversion loses them.
    !fundingWireShape(raw.body.v0.topics, raw.body.v0.data) ||
    raw.body.v0.data.toXdr('base64') !== candidate.value ||
    raw.body.v0.topics.length !== candidate.topic.length ||
    raw.body.v0.topics.some((v, i) => v.toXdr('base64') !== candidate.topic[i])
  )
    return 'gap'
  if (!invocation) return null
  const spec = specForAdd(row)
  const built = balanceCallArgs(spec)
  const { call, signed } = invocation
  if (
    Address.fromScAddress(call.contractAddress).toString() !== built.contract ||
    call.functionName.toString() !== built.function ||
    call.args.length !== built.args.length ||
    call.args.some(
      (a, i) => a.toXdr('base64') !== built.args[i]!.toXdr('base64')
    )
  )
    return null
  // Observation only. The sponsor still requires the prepared nonce before
  // dispatch. Another payer can relay a newly authorized, identical call.
  // Verify both trees independently, and never issue another authorization.
  const prepared = row.entries.map((entry) =>
    xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64')
  )
  checkRecordedAuth(prepared, spec)
  checkRecordedAuth(signed, spec)
  const before = addressCredentials(prepared[0]!)!
  const after = addressCredentials(signed[0]!)!
  const expiry = Number(after.signatureExpirationLedger)
  if (
    !Number.isSafeInteger(expiry) ||
    expiry < ledger ||
    after.signature.type === 'scvVoid'
  )
    return 'gap'
  let authorization: Proof['execution']['authorization'] = 'reviewed'
  if (prepared[0]!.credentials.type !== signed[0]!.credentials.type)
    authorization = 'different-credentials'
  else if (expiry > row.funding.lastValid) authorization = 'different-expiry'
  else if (String(before.nonce) !== String(after.nonce))
    authorization = 'different-nonce'
  const tab: Events = []
  for (const [index, raw] of events.entries()) {
    if (
      raw.type !== xdr.ContractEventType.contract ||
      !raw.contractId ||
      StrKey.encodeContract(raw.contractId.toBytes()) !== built.contract
    )
      continue
    const event = decodeContractEventXdr(raw.toXdr('base64'))
    tab.push({
      eventId: operationEventId(ledger, applicationOrder, 0, index),
      type: event.name ?? '',
      topics: toStoredValue(event.topics) as unknown[],
      data: toStoredValue(event.data),
      ledger,
    })
  }
  if (
    !tab.some((e) => e.type === 'deposited') ||
    (row.key && !tab.some((e) => e.type === 'key_registered')) ||
    (row.funding.expectedUnlock &&
      !tab.some((e) => e.type === 'withdraw_cancelled'))
  )
    return 'gap'
  const effects = matchEffects(row, tab, decode)
  return effects
    ? { execution: { ledger, txHash, authorization }, ...effects }
    : null
}

/** Filter by BOTH topics, never by an amount or by the sponsor's source.
 * Two matches already contradict single use. A full or truncated RPC page
 * cannot prove absence. An empty page must cover the inclusive deadline. */
export async function readExecution(
  row: Add,
  events: Pick<RpcClient, 'getEvents'>,
  server: Pick<SponsorServer, 'getTransaction'>,
  passphrase: string,
  decode: DecodeReceipt
): Promise<ExecutionEvidence> {
  const f = row.funding
  const checkedAt = Date.now()
  const topics = [
    xdr.ScVal.scvSymbol('funding_applied'),
    new Address(row.reader).toScVal(),
    xdr.ScVal.scvBytes(Buffer.from(hexToBytes(f.reference))),
  ].map((v) => v.toXdr('base64'))
  let page: Awaited<ReturnType<typeof events.getEvents>>
  try {
    page = await events.getEvents({
      startLedger: f.firstLedger,
      filters: [
        { type: 'contract', contractIds: [f.tabContractId], topics: [topics] },
      ],
      pagination: { limit: 2 },
    })
  } catch {
    return { kind: 'unavailable' }
  }
  try {
    if (
      !Number.isSafeInteger(page.oldestLedger) ||
      !Number.isSafeInteger(page.latestLedger) ||
      !(
        page.oldestLedger > 0 &&
        page.oldestLedger <= f.firstLedger &&
        page.latestLedger >= f.firstLedger
      )
    )
      return { kind: 'gap' }
    const through = ledgerOfCursor(page.cursor)
    // A page that ignores its own filter says nothing about this intent.
    // Validate the entire page before counting competing receipts.
    if (
      page.events.length > 2 ||
      page.events.some(
        (e) =>
          e.type !== 'contract' ||
          e.contractId !== f.tabContractId ||
          e.inSuccessfulContractCall === false ||
          !/^[0-9a-f]{64}$/.test(e.txHash) ||
          e.topic.length !== topics.length ||
          e.topic.some((v, i) => v !== topics[i]) ||
          !Number.isSafeInteger(e.ledger) ||
          e.ledger < f.firstLedger ||
          !through ||
          e.ledger > through ||
          through > page.latestLedger
      )
    )
      return { kind: 'gap' }
    if (!page.events.length) {
      if (page.latestLedger <= f.lastValid) return { kind: 'waiting' }
      return through !== null &&
        through > f.lastValid &&
        through <= page.latestLedger
        ? { kind: 'absent', checkedAt }
        : { kind: 'gap' }
    }
    const [candidate, other] = [...page.events].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    )
    if (!candidate) return { kind: 'gap' }
    const candidates = [candidate]
    if (other) {
      if (candidate.id !== other.id) candidates.push(other)
      else if (
        candidate.txHash !== other.txHash ||
        candidate.ledger !== other.ledger ||
        candidate.value !== other.value
      )
        return { kind: 'gap' }
    }
    const read: FundingRead = {
      checkedAt,
      txHash: candidate.txHash,
      eventId: candidate.id,
    }
    for (const event of candidates) {
      const tx = await server.getTransaction(event.txHash)
      if (
        tx.status !== 'SUCCESS' ||
        tx.txHash !== event.txHash ||
        tx.ledger !== event.ledger
      )
        return { kind: 'gap' }
      const proof = verifyExecution(row, tx, event, passphrase, decode)
      if (proof === 'gap') return { kind: 'gap' }
      if (
        candidates.length === 1 &&
        proof &&
        proof.receipt.companionEventId === event.id
      )
        return { kind: 'found', proof, checkedAt }
      if (event !== candidate) {
        read.otherTxHash = event.txHash
        read.otherEventId = event.id
      }
    }
    return { kind: 'contradiction', read }
  } catch {
    return { kind: 'gap' }
  }
}

/** An indexed deposit by this reader might be missing its companion.
 * Only a verified direct Tab call for a different purpose can exclude it.
 * A wrapper, missing transaction or incomplete event list stays unresolved. */
export async function otherDeposit(
  row: Add,
  event: IndexedDeposit,
  server: Pick<SponsorServer, 'getTransaction'>,
  passphrase: string
) {
  const f = row.funding
  if (event.txHash === row.txHash) return false
  try {
    const tx = await server.getTransaction(event.txHash)
    if (
      tx.status !== 'SUCCESS' ||
      tx.txHash !== event.txHash ||
      tx.ledger !== event.ledger
    )
      return false
    const verified = verifiedEvent(row, tx, event.eventId, passphrase)
    if (!verified?.invocation) return false
    const { call } = verified.invocation
    const deposit = verified.raw.body.v0.topics
    const reader = new Address(row.reader).toScVal().toXdr('base64')
    if (
      deposit[0]?.toXdr('base64') !==
        xdr.ScVal.scvSymbol('deposited').toXdr('base64') ||
      deposit[1]?.toXdr('base64') !== reader ||
      Address.fromScAddress(call.contractAddress).toString() !== f.tabContractId
    )
      return false
    const name = call.functionName.toString()
    const ordinary =
      (name === 'deposit' && call.args.length === 2) ||
      (name === 'open_session' && call.args.length === 5)
    const checked =
      (name === 'deposit_checked' && call.args.length === 5) ||
      (name === 'open_session_checked' && call.args.length === 8)
    // Both practice calls also emit deposited. The treasury is the
    // first argument, the reader is second. Require the direct call
    // in this exact transaction and no funding companion below.
    const gift =
      (name === 'grant_session' && call.args.length === 6) ||
      (name === 'grant_gift' && call.args.length === 4)
    if (!ordinary && !checked && !gift) return false
    if (call.args[gift ? 1 : 0]?.toXdr('base64') !== reader) return false
    const reference = checked ? call.args[call.args.length - 2] : undefined
    if (
      checked &&
      (reference?.type !== 'scvBytes' ||
        reference.bytes.toBytes().length !== 32 ||
        bytesToHex(reference.bytes.toBytes()) === f.reference)
    )
      return false
    let companion = false
    for (const raw of verified.events) {
      if (
        raw.type !== xdr.ContractEventType.contract ||
        !raw.contractId ||
        StrKey.encodeContract(raw.contractId.toBytes()) !== f.tabContractId
      )
        continue
      const { topics } = raw.body.v0
      if (
        topics[0]?.toXdr('base64') ===
        xdr.ScVal.scvSymbol('funding_applied').toXdr('base64')
      ) {
        if (
          !reference ||
          companion ||
          topics[1]?.toXdr('base64') !== reader ||
          topics[2]?.toXdr('base64') !== reference.toXdr('base64')
        )
          return false
        companion = true
      }
    }
    return checked === companion
  } catch {
    return false
  }
}

/** Only the sponsor's own recorded envelope can incur a fee here. */
export async function readFee(
  row: Add,
  server: Pick<SponsorServer, 'getTransaction'>,
  passphrase: string
): Promise<FeeEvidence> {
  const hash = row.txHash
  const checkedAt = Date.now()
  if (
    row.status !== 'pending' ||
    row.funding.feeState !== 'open' ||
    !hash ||
    !row.signedAt ||
    !row.maxTime
  )
    return { kind: 'unknown' }
  try {
    const tx = await server.getTransaction(hash)
    if (tx.status === 'NOT_FOUND') {
      if (
        tx.oldestLedger > 0 &&
        tx.oldestLedger <= row.funding.firstLedger &&
        tx.oldestLedgerCloseTime > 0 &&
        tx.latestLedger > row.funding.lastValid &&
        knownNotLanded(tx, { signedAt: row.signedAt, maxTime: row.maxTime })
      )
        return { kind: 'absent', hash, checkedAt }
      return { kind: 'unknown' }
    }
    if (tx.status !== 'SUCCESS' && tx.status !== 'FAILED')
      return { kind: 'unknown' }
    const envelope = TransactionBuilder.fromXDR(
      tx.envelopeXdr.toXdr('base64'),
      passphrase
    )
    if (
      tx.txHash !== hash ||
      bytesToHex(envelope.hash()) !== hash ||
      !('source' in envelope) ||
      envelope.source !== row.funding.sponsorSource ||
      !Number.isSafeInteger(tx.ledger) ||
      tx.ledger < row.funding.firstLedger
    )
      return { kind: 'unknown' }
    const fee = String(tx.resultXdr.feeCharged)
    if (!/^[1-9][0-9]{0,18}$/.test(fee) || BigInt(fee) > BigInt(row.feeStroops))
      return { kind: 'unknown' }
    return {
      kind: 'paid',
      hash,
      checkedAt,
      fee,
      ledger: tx.ledger,
      success: tx.status === 'SUCCESS',
    }
  } catch {
    return { kind: 'unknown' }
  }
}
