/**
 * A fake Tab contract for the reconciliation's view calls
 * (`simulateTransaction`): it decodes each call and answers from a model,
 * at a ledger that can move with every call.
 */
import {
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk'
import type { RpcClient } from '../../convex/lib/chain/rpc'
import shared from '../../contracts/shared/test-vectors.json'
import missingView from './fixtures/tab-missing-view-testnet.json'

const PASSPHRASE = shared.network.passphrase

const accountValue = (balance: bigint) =>
  xdr.ScVal.scvMap(
    [
      ['balance', nativeToScVal(balance, { type: 'i128' })],
      ['next_key_id', nativeToScVal(1, { type: 'u32' })],
      ['withdraw_unlock', nativeToScVal(0, { type: 'u32' })],
    ].map(
      ([key, val]) =>
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol(key as string),
          val: val as xdr.ScVal,
        })
    )
  )
const i128 = (n: bigint) => nativeToScVal(n, { type: 'i128' })

export type FakeTab = {
  /** The ledger the n-th view call (from 0) reads at. */
  ledger: (call: number) => number
  /** The balance at a call; null: no account. */
  balance: (call: number) => bigint | null
  gift: (call: number) => bigint
  paid: (keyId: number, writer: string, call: number) => bigint
  granted: (keyId: number) => boolean
}

/** Decodes a view transaction: the contract function and its arguments. */
export function viewCall(txXdr: string): { method: string; args: unknown[] } {
  const tx = TransactionBuilder.fromXDR(txXdr, PASSPHRASE)
  const op = tx.operations[0] as unknown as {
    func: {
      invokeContract: { functionName: unknown; args: xdr.ScVal[] }
    }
  }
  const call = op.func.invokeContract
  return {
    method: String(call.functionName),
    args: call.args.map((a) => scValToNative(a)),
  }
}

/** The answer to one view call, the n-th from 0. */
export function answerView(
  tab: FakeTab,
  txXdr: string,
  n: number
): { method: string; ledger: number; value: xdr.ScVal } {
  const { method, args } = viewCall(txXdr)
  const value =
    method === 'account'
      ? (() => {
          const b = tab.balance(n)
          return b === null ? xdr.ScVal.scvVoid() : accountValue(b)
        })()
      : method === 'gift'
        ? i128(tab.gift(n))
        : method === 'paid'
          ? i128(tab.paid(Number(args[1]), String(args[2]), n))
          : method === 'is_granted_key'
            ? xdr.ScVal.scvBool(tab.granted(Number(args[1])))
            : method === 'config'
              ? xdr.ScVal.scvVoid()
              : (() => {
                  throw new Error(`unexpected view ${method}`)
                })()
  return { method, ledger: tab.ledger(n), value }
}

/**
 * The testnet `config` answer's `transactionData`: its footprint reads the
 * contract code `2773ff1e…`, the Tab from before the grant views.
 */
export const OLD_TAB_CONFIG_DATA = (
  missingView as unknown as {
    config: { response: { result: { transactionData: string } } }
  }
).config.response.result.transactionData

/** An answer's `transactionData` for `method`: the old code's for `config`. */
export function viewData(method: string): { transactionData?: string } {
  return method === 'config' ? { transactionData: OLD_TAB_CONFIG_DATA } : {}
}

/** An RPC client for `tab`; `log` lists each call's method. */
export function fakeTabRpc(tab: FakeTab) {
  const log: string[] = []
  const rpc = {
    async simulateTransaction(txXdr: string) {
      const { method, ledger, value } = answerView(tab, txXdr, log.length)
      log.push(method)
      return {
        latestLedger: ledger,
        retvalXdr: value.toXDR('base64'),
        ...(method === 'config'
          ? { transactionData: OLD_TAB_CONFIG_DATA }
          : {}),
      }
    },
  } as unknown as RpcClient
  return { rpc, log }
}
