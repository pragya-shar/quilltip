/**
 * A fee that no Stellar transaction can carry, through the SDK's own client
 * against a server on this machine: the network answers the simulation with
 * that fee and no error, so what the reader is told is the fee, and never
 * that the network was not reached.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  Keypair,
  Networks,
  SorobanDataBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FEE_CEILING_STROOPS } from '@/lib/addMoney/fee'
import { failureView } from '@/lib/addMoney/failures'
import {
  asStep,
  assembleWithFee,
  liveDeps,
  type FeeLimit,
} from '@/lib/addMoney/live/services'
import type { StepError } from '@/lib/addMoney/services'
import { claimFailureView } from '@/lib/pocket/claim'
import { MAX_ENVELOPE_FEE } from '@/lib/stellar/envelope'
import { tabContractCall } from '@/lib/tab-ui/tab-calls'

const WALLET = Keypair.random()
const ADDRESS = WALLET.publicKey()
/** What the network asked for a first practice grant on 22 December 2026. */
const RESOURCE_FEE = '4605604383'
const WHOLE_FEE = '4605604483'

const accountEntry = () => ({
  key: xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: WALLET.xdrAccountId() })
  ).toXDR('base64'),
  xdr: xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: WALLET.xdrAccountId(),
      balance: BigInt(100_000_000),
      seqNum: BigInt(1),
      numSubEntries: 0,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: new Uint8Array([1, 0, 0, 0]),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    })
  ).toXDR('base64'),
  lastModifiedLedgerSeq: 4,
})

let resourceFee = RESOURCE_FEE
const answers: Record<string, () => unknown> = {
  getLedgerEntries: () => ({ latestLedger: 5, entries: [accountEntry()] }),
  simulateTransaction: () => ({
    latestLedger: 5,
    events: [],
    transactionData: new SorobanDataBuilder()
      .setResourceFee(resourceFee)
      .build()
      .toXDR('base64'),
    minResourceFee: resourceFee,
    results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR('base64') }],
  }),
}

let http: Server
let config: ReturnType<ReturnType<typeof liveDeps>['config']>

beforeAll(async () => {
  http = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => (body += part))
    request.on('end', () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string }
      const answer = answers[method]
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          ...(answer
            ? { result: answer() }
            : { error: { code: -32601, message: `no ${method}` } }),
        })
      )
    })
  })
  await new Promise<void>((ready) => http.listen(0, '127.0.0.1', ready))
  config = {
    network: 'LOCAL',
    passphrase: Networks.STANDALONE,
    rpcUrl: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    allowHttp: true,
    coreContractId: null,
    tabContractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
    nftContractId: null,
    tokenContractId: null,
  }
})
afterAll(
  () =>
    new Promise<void>((done) => {
      http.closeAllConnections()
      http.close(() => done())
    })
)

/** The real build and simulation, for a wallet that can spend 10 XLM. */
const request = (limit: FeeLimit) =>
  assembleWithFee(
    { ...liveDeps(), walletFunds: async () => ({ spendable: '100000000' }) },
    tabContractCall({
      call: { method: 'claim' },
      source: ADDRESS,
      tabContractId: config.tabContractId,
      networkPassphrase: config.passphrase,
      maxTime: 2_000_000_000,
    }),
    config,
    limit
  )
const shown = async (limit: FeeLimit) => {
  const error = await request(limit).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(Error)
  return (asStep(error, ADDRESS) as StepError).failure
}

describe('a fee that no transaction can carry', () => {
  it('is an answer of the network, with no error', async () => {
    resourceFee = RESOURCE_FEE
    const { tabContractId, rpcUrl } = config
    const server = new rpc.Server(rpcUrl, { allowHttp: true })
    const { buildCall } = await import('@/lib/stellar/v2/tx')
    const tx = await buildCall(
      server,
      tabContractCall({
        call: { method: 'claim' },
        source: ADDRESS,
        tabContractId,
        networkPassphrase: config.passphrase,
        maxTime: 2_000_000_000,
      })
    )
    const simulation = await server.simulateTransaction(tx)
    expect(rpc.Api.isSimulationSuccess(simulation)).toBe(true)
    expect(() =>
      rpc
        .assembleTransaction(
          tx,
          simulation as rpc.Api.SimulateTransactionSuccessResponse
        )
        .build()
    ).toThrow('exceeds the maximum uint32 value')
  })

  it('is over the limit when money is added', async () => {
    resourceFee = RESOURCE_FEE
    const failure = await shown('ceiling')
    expect(failure).toEqual({
      kind: 'fee-too-high',
      feeStroops: WHOLE_FEE,
      ceilingStroops: FEE_CEILING_STROOPS.toString(),
    })
    expect(failureView(failure, { balance: null, verb: 'add' })?.body).toBe(
      'The Stellar testnet fee for this request is 460.57 XLM right now, far above normal. Nothing was sent. Try again later.'
    )
  })

  // The wallet holds less than the fee too, but more test XLM would not help.
  it('is over the limit when earnings are collected at any fee', async () => {
    resourceFee = RESOURCE_FEE
    const failure = await shown('any')
    expect(failure).toEqual({
      kind: 'fee-too-high',
      feeStroops: WHOLE_FEE,
      ceilingStroops: MAX_ENVELOPE_FEE.toString(),
    })
    expect(
      claimFailureView(failure as Parameters<typeof claimFailureView>[0])?.body
    ).toBe(
      'The Stellar testnet fee for this withdrawal is 460.57 XLM right now, far above normal. Nothing was sent. Try again later.'
    )
  })

  it('leaves the most a transaction can carry to what the wallet holds', async () => {
    resourceFee = (MAX_ENVELOPE_FEE - BigInt(100)).toString()
    expect(await shown('any')).toEqual({
      kind: 'fee-short',
      feeStroops: MAX_ENVELOPE_FEE.toString(),
      spendable: '100000000',
    })
  })
})
