/**
 * What Stellar testnet shows of one quick tips approval: on, ended, or not
 * known. The answers have the shapes that the contract gives for an approval
 * that was turned off, ran out, is used up, or is no longer stored.
 */
import {
  Networks,
  SorobanDataBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'
import { readApproval } from '@/lib/addMoney/live/approval'
import { READER, TAB } from '../tab/helpers'

const LEDGER = 5_000
const LIMIT = BigInt(500_000_000)
type Key = Partial<{
  valid_until: number
  spent: bigint
  revoked: boolean
}>
const key = (over: Key = {}) =>
  nativeToScVal(
    {
      public_key: Buffer.alloc(32, 7),
      revoked: false,
      spend_limit: LIMIT,
      spent: BigInt(0),
      valid_until: LEDGER + 100,
      ...over,
    },
    {
      type: {
        public_key: ['symbol', 'bytes'],
        revoked: ['symbol', 'bool' as never],
        spend_limit: ['symbol', 'i128'],
        spent: ['symbol', 'i128'],
        valid_until: ['symbol', 'u32'],
      },
    }
  )
const account = (next_key_id: number) =>
  nativeToScVal(
    { balance: BigInt(1_000), next_key_id, withdraw_unlock: null },
    {
      type: {
        balance: ['symbol', 'i128'],
        next_key_id: ['symbol', 'u32'],
        withdraw_unlock: ['symbol', undefined as never],
      },
    }
  )
const NONE = xdr.ScVal.scvVoid()

/** The node's answers by view, each `[value, its ledger]`. */
type Answer = [xdr.ScVal, number?] | Error | 'archived'
type Views = Partial<Record<'session_key' | 'account', Answer | (() => Answer)>>
/** One answer after the other: each question can meet another node. */
const inTurn =
  (...all: Answer[]) =>
  () =>
    all.shift() ?? new Error('asked once too often')
function node(views: Views) {
  const asked: [string, unknown][] = []
  return {
    asked,
    async simulateTransaction(tx: unknown) {
      const [op] = (tx as Transaction).operations
      const call = (
        op as unknown as {
          func: { invokeContract: { functionName: string; args: xdr.ScVal[] } }
        }
      ).func.invokeContract
      const method = call.functionName.toString() as keyof Views
      asked.push([method, call.args.map((a) => scValToNative(a))])
      const given = views[method]
      const answer = typeof given === 'function' ? given() : given
      if (!answer) throw new Error(`${method} was not expected`)
      if (answer instanceof Error) throw answer
      const [retval, latestLedger = LEDGER] =
        answer === 'archived' ? [key()] : answer
      return {
        id: '1',
        latestLedger,
        _parsed: true as const,
        events: [],
        transactionData: new SorobanDataBuilder(),
        minResourceFee: '0',
        result: { auth: [], retval },
        ...(answer === 'archived' && {
          restorePreamble: {
            minResourceFee: '1',
            transactionData: new SorobanDataBuilder(),
          },
        }),
      } as never
    },
  }
}
const read = (views: Views, since = LEDGER) => {
  const server = node(views)
  return readApproval(server, {
    tabContractId: TAB,
    networkPassphrase: Networks.TESTNET,
    reader: READER,
    keyId: 7,
    since,
  }).then((now) => ({ now, asked: server.asked }))
}

describe('what the network shows of one approval', () => {
  for (const [what, over, now] of [
    ['live', {}, 'on'],
    // As the contract compares it: `sequence() <= valid_until` is live.
    ['live in its last ledger', { valid_until: LEDGER }, 'on'],
    ['used up: it can still be turned off', { spent: LIMIT }, 'on'],
    ['turned off', { revoked: true, valid_until: LEDGER - 1 }, 'ended'],
    [
      'turned off in this very ledger',
      { revoked: true, valid_until: LEDGER },
      'ended',
    ],
    ['one ledger past its last', { valid_until: LEDGER - 1 }, 'ended'],
  ] as [string, Key, string][])
    it(`${what}: ${now}`, async () => {
      const { now: said, asked } = await read({ session_key: [key(over)] })
      expect(said).toBe(now)
      expect(asked).toEqual([['session_key', [READER, 7]]])
    })

  it('no longer stored: ended, as the account shows that its number was given out', async () => {
    const { now, asked } = await read({
      session_key: [NONE],
      account: [account(8)],
    })
    expect(now).toBe('ended')
    expect(asked).toEqual([
      ['session_key', [READER, 7]],
      ['account', [READER]],
      ['session_key', [READER, 7]],
    ])
  })

  it('a node that is behind does not have an approval yet that was just made: never off', async () => {
    // It has neither the approval nor its number: asked again later.
    expect(
      (await read({ session_key: [NONE], account: [account(7)] }, 0)).now
    ).toBeNull()
    // The number comes from a node that is ahead of it. What counts is the
    // approval at that ledger or later.
    const behind: Answer = [NONE, LEDGER - 1]
    for (const [then, now] of [
      [[key()], 'on'],
      [[key({ revoked: true })], 'ended'],
      [[NONE], 'ended'],
      [behind, null],
      [new TypeError('Failed to fetch'), null],
    ] as [Answer, string | null][])
      expect(
        (
          await read(
            { session_key: inTurn(behind, then), account: [account(8)] },
            0
          )
        ).now
      ).toBe(now)
  })

  it('a number that was never given out, or no account: not known', async () => {
    for (const other of [account(7), NONE])
      expect(
        (await read({ session_key: [NONE], account: [other] })).now
      ).toBeNull()
  })

  it('an older node is no answer, for either view', async () => {
    const live = { session_key: [key()] } as Views
    expect((await read(live, LEDGER + 1)).now).toBeNull()
    expect((await read(live, NaN)).now).toBeNull()
    const gone = { session_key: [NONE, LEDGER + 1] } as Views
    expect(
      (await read({ ...gone, account: [account(8), LEDGER] }, LEDGER + 1)).now
    ).toBeNull()
    expect(
      (await read({ ...gone, account: [account(8), LEDGER + 1] }, LEDGER + 1))
        .now
    ).toBe('ended')
  })

  it('a failed read, one that must be restored, and any other answer: not known', async () => {
    const lost = new TypeError('Failed to fetch')
    for (const views of [
      { session_key: lost },
      { session_key: 'archived' },
      { session_key: [NONE], account: lost },
      { session_key: [nativeToScVal(1)] },
      { session_key: [nativeToScVal({ revoked: true })] },
      { session_key: [nativeToScVal({ valid_until: 1 })] },
      { session_key: [NONE], account: [nativeToScVal({ balance: 1 })] },
    ] as Views[])
      expect((await read(views)).now).toBeNull()
  })
})
