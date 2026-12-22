import { Address, xdr } from '@stellar/stellar-sdk'
import { convexTest, type TestConvex } from 'convex-test'
import { describe, expect, it } from 'vitest'
import { fundingAppliedOf } from '../../convex/lib/chain/fundingApplied'
import schema from '../../convex/schema'
import { Client } from '../../lib/stellar/v2/bindings/tab'
import {
  LEDGER,
  PASSPHRASE,
  READER,
  TAB,
  XLM,
  account,
  bytes,
  declareKey,
  ev,
  i128,
  ingest,
  modules,
  seed,
  tabEvent,
  u32,
  withTabEnv,
  type ScEntry,
} from './tab-kit'

withTabEnv()

const reference = (deadline: number) =>
  deadline.toString(16).padStart(8, '0') + 'a1'.repeat(28)
const name = 'funding_applied'
const txHash = 'ac'.repeat(32)
const last = LEDGER + 120
const fields: ScEntry[] = [
  ['amount', i128(XLM)],
  ['expected_unlock', u32(0)],
  ['last_valid', u32(last)],
]
function receipt(entries = fields) {
  const raw = tabEvent(name, [READER], entries, { txHash })
  raw.topic.push(bytes(reference(last)).toXdr('base64'))
  return raw
}

async function stored(t: TestConvex<typeof schema>) {
  return t.run((ctx) =>
    ctx.db
      .query('chainEvents')
      .withIndex('by_tx', (q) => q.eq('txHash', txHash))
      .take(5)
  )
}

describe('checked funding receipts', () => {
  it('encodes the exact checked calls and both receipt filters from the compiled spec', () => {
    const client = new Client({
      contractId: TAB,
      networkPassphrase: PASSPHRASE,
      rpcUrl: 'http://localhost:8000/rpc',
      allowHttp: true,
    })
    const reader = TAB // a contract address, as used by a passkey account
    const key = new Uint8Array(32).fill(8)
    const ref = Buffer.from(reference(last), 'hex')
    const terms = {
      reader,
      amount: XLM,
      expected_unlock: 11,
      reference: ref,
      last_valid: last,
    }
    const session = {
      ...terms,
      public_key: key,
      valid_until: last + 1,
      spend_limit: XLM,
    }
    const encode = (v: xdr.ScVal) => v.toXdr('base64')
    const head = [new Address(reader).toScVal(), i128(XLM)]
    const tail = [u32(11), bytes(reference(last)), u32(last)]
    expect(
      client.spec.funcArgsToScVals('deposit_checked', terms).map(encode)
    ).toEqual([...head, ...tail].map(encode))
    expect(
      client.spec.funcArgsToScVals('open_session_checked', session).map(encode)
    ).toEqual(
      [...head, bytes('08'.repeat(32)), u32(last + 1), i128(XLM), ...tail].map(
        encode
      )
    )
    const expected = [
      xdr.ScVal.scvSymbol(name),
      new Address(reader).toScVal(),
      bytes(reference(last)),
    ].map(encode)
    const filter = { reader, reference: ref }
    expect(client.fundingAppliedEventFilter(filter)).toEqual(expected)
    expect(client.sessionFundingAppliedEventFilter(filter)).toEqual(expected)
  })
  it('credits a deposit once across separate pages and a full replay', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    const deposit = ev.deposited(READER, XLM, XLM, { txHash })
    const companion = receipt()
    await ingest(t, deposit)
    await ingest(t, companion)
    await ingest(t, deposit, companion)
    const rows = await stored(t)
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.handled === 'done')).toBe(true)
    const parsed = fundingAppliedOf(rows.find((r) => r.type === name)!)
    expect(parsed).toStrictEqual({
      reader: READER,
      reference: reference(last),
      amount: XLM,
      expectedUnlock: 0,
      lastValid: last,
    })
    expect(
      fundingAppliedOf(rows.find((r) => r.type === 'deposited')!)
    ).toBeNull()
    expect(await account(t)).toMatchObject({
      confirmedBalance: String(XLM),
      balanceEventId: deposit.id,
    })
  })

  it('preserves key zero and the reviewed wait alongside the independent effects', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await ingest(t, ev.deposited(READER, XLM, XLM))
    await declareKey(t)
    const unlock = LEDGER + 500
    await ingest(t, ev.withdrawStarted(XLM, unlock))
    const total = XLM * BigInt(2)
    const cancelled = ev.withdrawCancelled(total, { txHash })
    const deposit = ev.deposited(READER, XLM, total, { txHash })
    const registered = ev.keyRegistered(READER, 0, undefined, XLM, { txHash })
    const companion = receipt([
      ['amount', i128(XLM)],
      ['expected_unlock', u32(unlock)],
      ['last_valid', u32(last)],
      ['key_id', u32(0)],
    ])
    await ingest(t, cancelled, deposit, registered, companion)
    const rows = await stored(t)
    expect(rows).toHaveLength(4)
    expect(rows.every((r) => r.handled === 'done')).toBe(true)
    expect(fundingAppliedOf(rows.find((r) => r.type === name)!)).toStrictEqual({
      reader: READER,
      reference: reference(last),
      amount: XLM,
      expectedUnlock: unlock,
      lastValid: last,
      keyId: 0,
    })
    const current = await account(t)
    expect(current.confirmedBalance).toBe(String(total))
    expect(current.withdrawUnlockLedger).toBeUndefined()
    expect(current.gift).toBeUndefined()
    expect(current.balanceEventId).toBe(deposit.id)
    expect(current.orderFence).toBeUndefined()
  })

  it('has no effect by itself even when it arrives first, and keeps late deposits fenced', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const before = await account(t)
    const total = BigInt(before.confirmedBalance) + XLM
    const deposit = ev.deposited(READER, XLM, total, { txHash })
    const companion = receipt()
    await ingest(t, companion)
    expect(await account(t)).toMatchObject({
      confirmedBalance: before.confirmedBalance,
      balanceEventId: before.balanceEventId,
    })
    await ingest(t, deposit)
    expect(await account(t)).toMatchObject({
      confirmedBalance: String(total),
      orderFence: { reason: 'out_of_order' },
    })
  })

  it('ignores failed calls and events for another contract', async () => {
    const t = convexTest(schema, modules)
    await seed(t, { open: false })
    await ingest(
      t,
      { ...receipt(), inSuccessfulContractCall: false },
      {
        ...receipt(),
        contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
      }
    )
    expect(await stored(t)).toEqual([])
    expect(await account(t)).toBeNull()
  })

  it('rejects wrong wire types and duplicate keys before normalizing the map', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const wrongReference = receipt()
    wrongReference.topic[2] = xdr.ScVal.scvString(reference(last)).toXdr(
      'base64'
    )
    await ingest(
      t,
      wrongReference,
      receipt([...fields, ['amount', i128(XLM)]]),
      receipt([...fields, ['key_id', xdr.ScVal.scvI32(0)]]),
      receipt([
        ['amount', xdr.ScVal.scvString(String(XLM))],
        ...fields.slice(1),
      ])
    )
    const rows = await stored(t)
    expect(rows).toHaveLength(4)
    expect(
      rows.every((r) => r.handled === 'error' && r.type === 'undecodable')
    ).toBe(true)
    expect((await account(t)).orderFence).toBeDefined()
  })

  it('marks a well-typed but inconsistent receipt as error without adding money', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    const before = await account(t)
    const wrong = receipt()
    wrong.topic[2] = bytes(reference(last - 1)).toXdr('base64')
    await ingest(t, wrong)
    expect(await stored(t)).toMatchObject([{ type: name, handled: 'error' }])
    expect((await account(t)).confirmedBalance).toBe(before.confirmedBalance)
    expect((await account(t)).orderFence?.reason).toBe('handler_error')
  })

  it('accepts a contract reader through the inclusive deadline and rejects malformed stored records', () => {
    const data = { amount: '1', expected_unlock: 0, last_valid: last }
    const doc = {
      type: name,
      ledger: last,
      topics: [name, TAB, reference(last)],
      data,
    }
    expect(fundingAppliedOf(doc)?.reader).toBe(TAB)
    for (const ledger of [LEDGER - 1, last + 1, 0, last - 0.5])
      expect(fundingAppliedOf({ ...doc, ledger })).toBeNull()
    for (const ref of [
      reference(last).toUpperCase(),
      reference(last - 1),
      reference(last).slice(0, 8) + '0'.repeat(56),
      'ff',
    ])
      expect(
        fundingAppliedOf({ ...doc, topics: [name, READER, ref] })
      ).toBeNull()
    for (const delta of [
      { amount: '0' },
      { amount: '01' },
      { amount: '-1' },
      { amount: 1 },
      { amount: String(BigInt(1) << BigInt(127)) },
      { expected_unlock: -1 },
      { expected_unlock: '1' },
      { expected_unlock: 2 ** 32 },
      { key_id: null },
      { key_id: -1 },
      { key_id: 2 ** 32 },
      { other: 1 },
    ])
      expect(
        fundingAppliedOf({ ...doc, data: { ...data, ...delta } })
      ).toBeNull()
  })
})
