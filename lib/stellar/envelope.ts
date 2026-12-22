import { rpc, type Transaction } from '@stellar/stellar-sdk'

/**
 * The most a transaction can carry as its fee, in stroops: the field is a
 * uint32, so 429.4967295 XLM. The network can ask for more: its simulation
 * answers with the fee and no error, and the SDK then throws a plain `Error`
 * when it builds the envelope.
 */
export const MAX_ENVELOPE_FEE = BigInt(4_294_967_295)

/** The network was reached and named a fee that no transaction can carry. */
export class FeeOverMaximum extends Error {
  constructor(
    /** The whole fee in stroops, as the envelope would have held it. */
    readonly fee: bigint
  ) {
    super(`No transaction can carry a fee of ${fee} stroops`)
  }
}

/**
 * The envelope of a simulated call: the inclusion fee of `tx`, which has no
 * resources yet, and the simulation's resource fee. The two are compared
 * with the maximum before the SDK builds, so each caller tells a fee that is
 * over every limit from a network that gave no usable answer.
 */
export function assembleEnvelope(
  tx: Transaction,
  simulation: rpc.Api.SimulateTransactionSuccessResponse
): Transaction {
  const { resourceFee } = simulation.transactionData.build()
  const fee = BigInt(tx.fee) + resourceFee
  if (fee > MAX_ENVELOPE_FEE) throw new FeeOverMaximum(fee)
  return rpc.assembleTransaction(tx, simulation).build()
}
