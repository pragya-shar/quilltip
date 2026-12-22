/**
 * The most a request lets the network ask as a fee: 1 XLM. The money
 * sheets refuse above it before the fee row is drawn, and every other
 * wallet call stops above it before the wallet is asked
 * (`sendContractCall` in lib/stellar/v2/tx.ts). A deposit with a device
 * approval writes the balance, the approval and their rent; on Stellar
 * testnet that costs a small part of an XLM. The ceiling bounds what a
 * misbehaving network server could ask before the wallet is asked.
 *
 * Taking money out does not stop there: a withdrawal, its start and a
 * writer's collection go on at any fee the wallet can pay. Above this
 * amount their review says the fee in a sentence of its own
 * (`withdrawalFeeWords` in lib/pocket/withdrawalFee.ts).
 */
export const FEE_CEILING_STROOPS = BigInt(10_000_000)
