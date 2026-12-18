import { StrKey, type xdr } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import type { RawRpcEvent } from './rpc'

/**
 * The RPC's id of an operation's event (stellar-rpc's event cursor):
 * `<TOID>-<index>`. The TOID packs the ledger, the transaction's
 * application order and the operation's index (ledger << 32, order << 12,
 * op), and the index is the event's place among that operation's events,
 * of every contract.
 */
export function operationEventId(
  ledger: number,
  applicationOrder: number,
  op: number,
  index: number
): string {
  const toid =
    (BigInt(ledger) << BigInt(32)) |
    (BigInt(applicationOrder) << BigInt(12)) |
    BigInt(op)
  return `${toid.toString().padStart(19, '0')}-${String(index).padStart(10, '0')}`
}

/** A confirmed transaction, as its own `getTransaction` answer has it. */
export type ConfirmedTransaction = {
  hash: string
  ledger: number
  /** Its place in the ledger, counted from 1. */
  applicationOrder: number
  /** Each operation's events, in order. */
  operationEvents: xdr.ContractEvent[][]
}

type Expected = {
  id: string
  contractId: string
  topic: string[]
  value: string
}

/**
 * The events of `tx` from `contracts`, with the ids the RPC gives them.
 * Null when the answer cannot place them: an application order or an
 * operation index outside the TOID's fields.
 */
function expectedEvents(
  tx: ConfirmedTransaction,
  contracts: ReadonlySet<string>
): Expected[] | null {
  const { ledger, applicationOrder: order, operationEvents: ops } = tx
  if (!Number.isSafeInteger(ledger) || ledger <= 0 || ledger >= 2 ** 32) {
    return null
  }
  if (!Number.isSafeInteger(order) || order <= 0 || order >= 2 ** 20) {
    return null
  }
  if (ops.length >= 2 ** 12) return null
  const out: Expected[] = []
  ops.forEach((events, op) => {
    events.forEach((event, index) => {
      if (event.type.name !== 'contract' || !event.contractId) return
      const contractId = StrKey.encodeContract(
        Buffer.from(event.contractId.value)
      )
      if (!contracts.has(contractId)) return
      const body = event.body.v0
      out.push({
        id: operationEventId(ledger, order, op, index),
        contractId,
        topic: body.topics.map((t) => t.toXdr('base64')),
        value: body.data.toXdr('base64'),
      })
    })
  })
  return out
}

/**
 * The events of `tx` in one `getEvents` answer read from its ledger, only
 * when the answer holds exactly the events the transaction's own result
 * has from `contracts`: the same ids, contracts, topics and values, in
 * order, and no other event with its hash. Null on any difference, and when
 * the answer may have left some out (a full page that ends in the ledger):
 * the caller then stores nothing.
 */
export function ownTransactionEvents(
  answer: RawRpcEvent[],
  tx: ConfirmedTransaction,
  contracts: readonly string[],
  pageLimit: number
): RawRpcEvent[] | null {
  const last = answer[answer.length - 1]
  if (answer.length >= pageLimit && last && last.ledger <= tx.ledger) {
    return null
  }
  const expected = expectedEvents(tx, new Set(contracts))
  if (!expected || expected.length === 0) return null
  const got = answer
    .filter((e) => e.txHash === tx.hash)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (got.length !== expected.length) return null
  const same = got.every((e, i) => {
    const x = expected[i]!
    return (
      e.id === x.id &&
      e.ledger === tx.ledger &&
      e.type === 'contract' &&
      e.contractId === x.contractId &&
      e.inSuccessfulContractCall !== false &&
      e.value === x.value &&
      e.topic.length === x.topic.length &&
      e.topic.every((t, k) => t === x.topic[k])
    )
  })
  return same ? got : null
}
