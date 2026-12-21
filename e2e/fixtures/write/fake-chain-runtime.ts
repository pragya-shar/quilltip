// lib/stellar/v2/chain-runtime for the write fixture: the configured Core
// and passphrase, and a network that only pretends. A sent transaction
// is reported to the fixture account, which "confirms" it a moment later.
// Nothing reaches any network.
import {
  Account,
  SorobanDataBuilder,
  xdr,
  type Transaction,
  type rpc,
} from '@stellar/stellar-sdk'
import type { RpcLike } from '../../../lib/stellar/v2/tx'
import { FIXTURE_CORE, PASSPHRASE, fixtureMode } from './fake-stellar'

const server: RpcLike = {
  getAccount: async (id: string) => new Account(id, '10'),
  simulateTransaction: async () =>
    ({
      id: '1',
      latestLedger: 1,
      _parsed: true,
      events: [],
      // The resource fee the network asks (`qt_fee`, in stroops).
      transactionData: new SorobanDataBuilder().setResourceFee(
        fixtureMode('qt_fee') || '0'
      ),
      minResourceFee: fixtureMode('qt_fee') || '0',
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
    }) as unknown as rpc.Api.SimulateTransactionResponse,
  sendTransaction: async (tx) => {
    const hash = Array.from((tx as Transaction).hash(), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('')
    if (fixtureMode('qt_rpc') === 'refuse')
      return { status: 'ERROR', hash } as rpc.Api.SendTransactionResponse
    return { status: 'PENDING', hash } as rpc.Api.SendTransactionResponse
  },
  getTransaction: async () =>
    ({ status: 'NOT_FOUND' }) as rpc.Api.GetTransactionResponse,
}

export function v2Runtime() {
  return {
    config: {
      passphrase: PASSPHRASE,
      coreContractId: FIXTURE_CORE,
      tokenContractId: null,
      rpcUrl: 'http://127.0.0.1:4300/__no-network',
      allowHttp: true,
    },
    server,
    // The network's latest ledger (`qt_ledger`), 100 unless a test says;
    // `never` is a connection that stalls: the read has no answer.
    latestLedger: async () =>
      fixtureMode('qt_ledger') === 'never'
        ? new Promise<number>(() => {})
        : Number(fixtureMode('qt_ledger') || '100'),
  }
}
