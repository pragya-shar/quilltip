/**
 * What the contract holds for a writer, read after a claim that did not go
 * through: only the contract's own answer, from a node that has read far
 * enough, is a figure. "Nothing left" means that the writer was paid, so
 * nothing else may read as it.
 */
import {
  Networks,
  SorobanDataBuilder,
  nativeToScVal,
  xdr,
  type rpc,
} from '@stellar/stellar-sdk'
import { expect, it } from 'vitest'
import { readClaimableSince } from '@/lib/tab-ui/tab-calls'
import { READER, TAB } from '../tab/helpers'

type Simulated = Awaited<ReturnType<rpc.Server['simulateTransaction']>>
const SINCE = 60
const answered = (retval: xdr.ScVal, latestLedger = SINCE) => ({
  id: '1',
  latestLedger,
  _parsed: true as const,
  events: [],
  transactionData: new SorobanDataBuilder(),
  minResourceFee: '0',
  result: { auth: [], retval },
})
const read = (answer: () => unknown) =>
  readClaimableSince(
    { simulateTransaction: async () => answer() as Simulated },
    {
      tabContractId: TAB,
      networkPassphrase: Networks.TESTNET,
      owner: READER,
      since: SINCE,
    }
  )
const amount = (stroops: number) =>
  nativeToScVal(BigInt(stroops), { type: 'i128' })

it('the contract answers: its figure, nothing left included', async () => {
  expect(await read(() => answered(amount(39_000_000)))).toBe(
    BigInt(39_000_000)
  )
  expect(await read(() => answered(amount(0)))).toBe(BigInt(0))
  expect(await read(() => answered(amount(0), SINCE + 1))).toBe(BigInt(0))
})

for (const [what, answer] of [
  [
    'the read failed',
    () => {
      throw new TypeError('Failed to fetch')
    },
  ],
  ['a node that is behind', () => answered(amount(0), SINCE - 1)],
  [
    'an entry that must be restored first',
    () => ({
      ...answered(amount(0)),
      restorePreamble: {
        minResourceFee: '1',
        transactionData: new SorobanDataBuilder(),
      },
    }),
  ],
  [
    'the simulation failed',
    () => ({
      id: '1',
      latestLedger: SINCE,
      _parsed: true,
      events: [],
      error: 'HostError: Error(Storage, MissingValue)',
    }),
  ],
  ['no value', () => answered(xdr.ScVal.scvVoid())],
  ['another kind of value', () => answered(xdr.ScVal.scvU32(0))],
  ['less than nothing', () => answered(amount(-1))],
  ['no ledger named', () => ({ ...answered(amount(0)), latestLedger: NaN })],
] as const)
  it(`${what}: not known, never "nothing left"`, async () => {
    expect(await read(answer)).toBeNull()
  })
