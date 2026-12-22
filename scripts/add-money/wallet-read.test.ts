/**
 * What the Stellar SDK's own client makes of each answer to the account
 * read, against a server on this machine. The SDK gives one error, "Account
 * not found", for an account that does not exist and for every read that
 * failed, so a stand-in client cannot show that the two are told apart.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Account, Keypair, Networks, rpc, xdr } from '@stellar/stellar-sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asStep, assembleWithFee, liveDeps } from '@/lib/addMoney/live/services'
import { readWalletFunds, tabContractCall } from '@/lib/tab-ui/tab-calls'
import { StepError } from '@/lib/addMoney/services'

const WALLET = Keypair.random()
const ADDRESS = WALLET.publicKey()

type Answer = { status: number; body: string }
const result = (value: unknown): Answer => ({
  status: 200,
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, result: value }),
})
const MISSING = result({ entries: [], latestLedger: 5 })
/** Every way the read can fail while something still answers. */
const FAILED: [string, Answer][] = [
  ['too many requests', { status: 429, body: 'slow down' }],
  ['a server that is down', { status: 503, body: 'down' }],
  ['an answer with no result', { status: 200, body: '{}' }],
  [
    'an error from the network',
    {
      status: 200,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32603, message: 'internal error' },
      }),
    },
  ],
]

let answer: Answer = MISSING
let http: Server
let config: ReturnType<ReturnType<typeof liveDeps>['config']>

beforeAll(async () => {
  http = createServer((_, response) => {
    response.writeHead(answer.status, { 'content-type': 'application/json' })
    response.end(answer.body)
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
const stop = () =>
  new Promise<void>((done) => {
    http.closeAllConnections()
    http.close(() => done())
  })
afterAll(stop)

const client = () => new rpc.Server(config.rpcUrl, { allowHttp: true })

const collect = () =>
  tabContractCall({
    call: { method: 'claim' },
    source: ADDRESS,
    tabContractId: config.tabContractId,
    networkPassphrase: config.passphrase,
    maxTime: 2_000_000_000,
  })

/** The failure a reader sees when the collect request cannot be built. */
async function shown(): Promise<unknown> {
  const error = await assembleWithFee(
    liveDeps(),
    collect(),
    config,
    'any'
  ).catch((e: unknown) => e)
  expect(error).toBeInstanceOf(Error)
  return (asStep(error, ADDRESS) as StepError).failure
}

describe('the account read of a withdrawal', () => {
  it('says there is no account when the network answers so', async () => {
    answer = MISSING
    await expect(client().getAccount(ADDRESS)).rejects.toThrow(
      'Account not found'
    )
    await expect(readWalletFunds(client(), ADDRESS)).resolves.toBeNull()
    await expect(liveDeps().walletFunds(ADDRESS, config)).resolves.toBe(
      'no-account'
    )
    expect(await shown()).toEqual({ kind: 'no-account' })
    // Add money: an account that does not exist yet can spend nothing.
    expect((await liveDeps().facts(ADDRESS, config)).spendable).toBe('0')
  })

  it.each(FAILED)('says it could not be reached: %s', async (_, failed) => {
    answer = failed
    // The SDK's words alone say the opposite.
    await expect(client().getAccount(ADDRESS)).rejects.toThrow(
      'Account not found'
    )
    await expect(readWalletFunds(client(), ADDRESS)).rejects.toBeDefined()
    await expect(liveDeps().walletFunds(ADDRESS, config)).resolves.toBeNull()
    // Add money: not known, which is not the same as nothing.
    expect((await liveDeps().facts(ADDRESS, config)).spendable).toBeNull()
    expect(await shown()).toMatchObject({ kind: 'refused', unreached: true })
  })

  it('reads what an account holds after its reserve', async () => {
    const account = new xdr.AccountEntry({
      accountId: WALLET.xdrAccountId(),
      balance: BigInt(100_000_000),
      seqNum: BigInt(1),
      numSubEntries: 3,
      inflationDest: null,
      flags: 0,
      homeDomain: '',
      thresholds: new Uint8Array([1, 0, 0, 0]),
      signers: [],
      ext: xdr.AccountEntryExt.v0(),
    })
    const entry = xdr.LedgerEntryData.account(account)
    const key = xdr.LedgerKey.account(
      new xdr.LedgerKeyAccount({ accountId: WALLET.xdrAccountId() })
    )
    answer = result({
      latestLedger: 5,
      entries: [
        {
          key: key.toXDR('base64'),
          xdr: entry.toXDR('base64'),
          lastModifiedLedgerSeq: 4,
        },
      ],
    })
    const server = client()
    // The ledger's own answer needs a whole ledger: only the reserve counts.
    server.getLatestLedger = async () =>
      ({ headerXdr: { baseReserve: 5_000_000 } }) as Awaited<
        ReturnType<typeof server.getLatestLedger>
      >
    await expect(server.getAccount(ADDRESS)).resolves.toBeInstanceOf(Account)
    // 10 XLM less five reserves (the account's own two and three entries).
    expect((await readWalletFunds(server, ADDRESS))?.spendable).toBe('75000000')
    // The ledger's reserve could not be read: the figure is unknown.
    server.getLatestLedger = async () => {
      throw new Error('HTTP 503')
    }
    await expect(readWalletFunds(server, ADDRESS)).rejects.toThrow('HTTP 503')
  })

  it('goes on with a request that was built, whatever that read said', async () => {
    const built = { xdr: 'x', hash: 'h', fee: '100', simulationLedger: 5 }
    for (const read of ['no-account', null] as const)
      await expect(
        assembleWithFee(
          { assemble: async () => built, walletFunds: async () => read },
          collect(),
          config,
          'any'
        )
      ).resolves.toBe(built)
  })

  it('says it could not be reached when nothing answers', async () => {
    await stop()
    await expect(client().getAccount(ADDRESS)).rejects.toThrow(
      'Account not found'
    )
    await expect(readWalletFunds(client(), ADDRESS)).rejects.toBeDefined()
    expect(await shown()).toMatchObject({ kind: 'refused', unreached: true })
  })
})
