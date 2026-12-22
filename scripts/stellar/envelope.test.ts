/**
 * The most a transaction can carry as its fee. The network's simulation can
 * ask for more and still succeed; the SDK then throws a plain error as it
 * builds, which is why the fee is compared first.
 */
import {
  Account,
  Contract,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'
import {
  FeeOverMaximum,
  MAX_ENVELOPE_FEE,
  assembleEnvelope,
} from '@/lib/stellar/envelope'

const INCLUSION = BigInt(10_000)

const call = () =>
  new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), {
    fee: INCLUSION.toString(),
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      new Contract(StrKey.encodeContract(Buffer.alloc(32, 7))).call('ping')
    )
    .setTimeout(60)
    .build()

/** A successful simulation whose whole envelope would cost `fee`. */
const asking = (fee: bigint) =>
  ({
    id: '1',
    latestLedger: 1,
    _parsed: true,
    events: [],
    transactionData: new SorobanDataBuilder().setResourceFee(fee - INCLUSION),
    minResourceFee: (fee - INCLUSION).toString(),
    result: { auth: [], retval: xdr.ScVal.scvVoid() },
  }) as unknown as rpc.Api.SimulateTransactionSuccessResponse

describe('the envelope of a simulated call', () => {
  it('carries the inclusion fee and the resource fee, up to the maximum', () => {
    for (const fee of [BigInt(12_345), MAX_ENVELOPE_FEE])
      expect(assembleEnvelope(call(), asking(fee)).fee).toBe(fee.toString())
  })

  it('names the whole fee one stroop above the maximum, where the SDK gives a plain error', () => {
    const over = asking(MAX_ENVELOPE_FEE + BigInt(1))
    expect(() => rpc.assembleTransaction(call(), over).build()).toThrow(
      'exceeds the maximum uint32 value'
    )
    let thrown: unknown
    try {
      assembleEnvelope(call(), over)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(FeeOverMaximum)
    expect((thrown as FeeOverMaximum).fee).toBe(BigInt(4_294_967_296))
  })

  it('leaves an answer it cannot read to the caller, as another error', () => {
    const unusable = {
      ...asking(MAX_ENVELOPE_FEE),
      transactionData: 'unusable',
    } as unknown as rpc.Api.SimulateTransactionSuccessResponse
    expect(() => assembleEnvelope(call(), unusable)).toThrow(TypeError)
  })
})
