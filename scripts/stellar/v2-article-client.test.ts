/**
 * Client modules for article registration (docs/architecture/v2/06-app-integration.md,
 * section 6.6): config, errors, split rules, the article call encoder and the
 * transaction lifecycle helpers. RPC and the wallet are fakes; nothing is
 * sent to a network.
 */
import {
  Account,
  Keypair,
  Networks,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { describe, expect, it } from 'vitest'
import { CoreError } from '../../lib/stellar/v2/bindings/core'
import {
  NftError,
  NonFungibleTokenError,
} from '../../lib/stellar/v2/bindings/nft'
import { TabError } from '../../lib/stellar/v2/bindings/tab'
import { NFT_CONTRACT_ERRORS } from '../../convex/lib/chain/nftEvents'
import {
  CONTRACT_ERRORS,
  contractErrorCode,
  contractErrorMessage,
  describeContractFailure,
  raisingContract,
} from '../../lib/stellar/v2/errors'
import { readV2Config } from '../../lib/stellar/v2/config'
import {
  ArticleCallError,
  articleContractCall,
  checkPreparedCall,
  type PreparedArticleCall,
} from '../../lib/stellar/v2/article-calls'
import { articleId, articleRef } from '../../lib/stellar/v2/ids'
import { runArticleAction } from '../../lib/stellar/v2/article-actions'
import {
  articleIdHex,
  articleRefHex,
  bytesToHex,
} from '../../convex/lib/chain/ids'
import {
  bpsToPercent,
  percentToBps,
  splitProblems,
} from '../../convex/lib/chain/splits'
import {
  MAX_RESENDS,
  pollTransaction,
  readFee,
  sendContractCall,
  type RpcLike,
} from '../../lib/stellar/v2/tx'
import { FEE_CEILING_STROOPS } from '../../lib/addMoney/fee'
import { WalletError } from '../../lib/stellar/v2/wallet-errors'

const CORE = 'CC7Q3HDXQHMSI2WUE6C2KC35TRLPL22T3WEGZ67AB7KK5PDDJHQPZMZY'
const signer = Keypair.random()
const SIGNER = signer.publicKey()
const COAUTHOR = Keypair.random().publicKey()
const CONVEX_ID = 'k17abc123article'

const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const CONTRACTS = { core: CORE, token: TOKEN }

/** A diagnostic `error` event as RPC returns it (XDR JSON shape). */
function errorEvent(contractId: string | null, code: number) {
  return {
    in_successful_contract_call: false,
    event: {
      contract_id: contractId,
      type: 'diagnostic',
      body: {
        v0: { topics: [{ symbol: 'error' }, { error: { contract: code } }] },
      },
    },
  }
}

function callEvent(fn: string) {
  return {
    in_successful_contract_call: false,
    event: {
      contract_id: null,
      type: 'diagnostic',
      body: {
        v0: {
          topics: [{ symbol: 'fn_call' }, { bytes: '00' }, { symbol: fn }],
        },
      },
    },
  }
}

describe('errors', () => {
  it('maps every contract error code in the bindings', () => {
    for (const [source, kind] of [
      [CoreError, 'core'],
      [TabError, 'tab'],
      [NftError, 'nft'],
    ] as const) {
      for (const [code, { message: name }] of Object.entries(source)) {
        const info = contractErrorMessage(Number(code), kind)
        expect(info.name).toBe(name)
        expect(info.contract).toBe(kind)
        expect(info.message.length).toBeGreaterThan(10)
      }
    }
    for (const code of Object.keys(NonFungibleTokenError)) {
      expect(CONTRACT_ERRORS.has(Number(code))).toBe(true)
    }
  })

  it.each([
    [79, 'InvalidSale', 'sale terms'],
    [80, 'InvalidProvenance', 'article edition'],
    [81, 'RoyaltyReceiverCannotBuy', 'cannot buy back'],
  ] as const)(
    'explains NFT sale error %i with its contract name',
    (code, name, words) => {
      expect(NFT_CONTRACT_ERRORS[code]).toBe(name)
      expect(contractErrorMessage(code, 'nft')).toMatchObject({
        name,
        message: expect.stringContaining(words),
      })
    }
  )

  it('gives Core registration errors specific messages', () => {
    expect(contractErrorMessage(2, 'core')).toMatchObject({
      name: 'AlreadyRegistered',
      message:
        'Tips are already on for this article. Refresh the page to see them.',
    })
    expect(contractErrorMessage(19, 'core').name).toBe('NoPendingAuthor')
    expect(contractErrorMessage(1000, 'core').name).toBe('EnforcedPause')
    expect(contractErrorMessage(1000, 'tab').name).toBe('EnforcedPause')
  })

  it('reads the code and decodes it with the raising contract', () => {
    const text =
      'HostError: Error(Contract, #4)\n\nEvent log (newest first): ...'
    expect(contractErrorCode(text)).toBe(4)
    expect(
      describeContractFailure(text, { raisedBy: CORE, contracts: CONTRACTS })
        .name
    ).toBe('InvalidSplits')
    expect(contractErrorCode('no code here')).toBeNull()
  })

  it('decodes a native XLM shortfall as a token balance error, not Core #10', () => {
    // From a read-only testnet simulation of the native SAC `transfer`.
    const text = 'HostError: Error(Contract, #10)'
    const events = [
      callEvent('tip'),
      callEvent('transfer'),
      errorEvent(TOKEN, 10),
      errorEvent(CORE, 10),
    ]
    expect(raisingContract(events)).toBe(TOKEN)
    const info = describeContractFailure(text, {
      raisedBy: raisingContract(events),
      contracts: CONTRACTS,
    })
    expect(info).toMatchObject({
      code: 10,
      name: 'BalanceError',
      contract: 'token',
    })
    expect(info.message).toMatch(/enough testnet XLM/)
    expect(info.name).not.toBe('DuplicateClientRef')
  })

  it('is generic when the raising contract is unknown', () => {
    const text = 'HostError: Error(Contract, #10)'
    for (const source of [
      undefined,
      { raisedBy: null, contracts: CONTRACTS },
      { raisedBy: 'CBOTHERCONTRACT', contracts: CONTRACTS },
      { raisedBy: TOKEN, contracts: {} },
    ]) {
      expect(describeContractFailure(text, source)).toMatchObject({
        code: 10,
        name: null,
        contract: null,
        message: 'Stellar testnet refused the transaction. Nothing was sent.',
      })
    }
    // A code outside the raising contract's own table is generic too.
    expect(contractErrorMessage(10, 'tab').name).toBeNull()
    expect(contractErrorMessage(9999, 'core')).toMatchObject({ name: null })
  })

  it('reads the raising contract from a real SDK diagnostic event', () => {
    // The `error` event of a read-only testnet simulation of the native SAC
    // `transfer` with more than the balance.
    const event = xdr.DiagnosticEvent.fromXDR(
      'AAAAAAAAAAAAAAAB15KLcsJwPM/q9+uf9O9NUEpVqLl5/JtFDqLIQrTRzmEAAAACAAAAAAAAAAIAAAAPAAAABWVycm9yAAAAAAAAAgAAAAAAAAAKAAAAEAAAAAEAAAAEAAAADgAAADFyZXN1bHRpbmcgYmFsYW5jZSBpcyBub3Qgd2l0aGluIHRoZSBhbGxvd2VkIHJhbmdlAAAAAAAABgAAAAAAmJaAAAAABoYWP/IfAYJoAAAABn//////////',
      'base64'
    )
    expect(raisingContract([event])).toBe(TOKEN)
  })

  it('reads events with a toJSON method, as the SDK returns them', () => {
    const wrapped = { toJSON: () => errorEvent(TOKEN, 10) }
    expect(raisingContract([callEvent('transfer'), wrapped])).toBe(TOKEN)
    expect(raisingContract([callEvent('transfer')])).toBeNull()
    expect(raisingContract([null, 'x', 3])).toBeNull()
  })

  it('names a send failure caused by the fee balance', () => {
    expect(describeContractFailure('txInsufficientBalance')).toMatchObject({
      name: 'InsufficientFeeBalance',
      message: expect.stringMatching(/testnet XLM/),
    })
  })
})

describe('config', () => {
  it('accepts testnet with a Core contract', () => {
    const config = readV2Config({ network: 'TESTNET', coreContractId: CORE })
    expect(config).toMatchObject({
      network: 'TESTNET',
      passphrase: Networks.TESTNET,
      rpcUrl: 'https://soroban-testnet.stellar.org',
      coreContractId: CORE,
      allowHttp: false,
    })
  })

  it('refuses mainnet settings', () => {
    expect(() => readV2Config({ network: 'MAINNET' })).toThrow()
    expect(() =>
      readV2Config({ network: 'TESTNET', passphrase: Networks.PUBLIC })
    ).toThrow()
    expect(() =>
      readV2Config({
        network: 'TESTNET',
        rpcUrl: 'https://mainnet.sorobanrpc.com',
      })
    ).toThrow()
  })

  it('refuses an invalid contract ID', () => {
    expect(() =>
      readV2Config({ network: 'TESTNET', coreContractId: 'not-a-contract' })
    ).toThrow(/NEXT_PUBLIC_CORE_CONTRACT_ID/)
  })
})

describe('split rules', () => {
  it('accepts no splits or a valid list', () => {
    expect(splitProblems([], { author: SIGNER })).toEqual([])
    expect(
      splitProblems(
        [
          { recipient: SIGNER, bps: 7_500 },
          { recipient: COAUTHOR, bps: 2_500 },
        ],
        { author: SIGNER }
      )
    ).toEqual([])
  })

  it('refuses the treasury as a recipient', () => {
    const problems = splitProblems(
      [
        { recipient: SIGNER, bps: 5_000 },
        { recipient: COAUTHOR, bps: 5_000 },
      ],
      { author: SIGNER, treasury: COAUTHOR }
    )
    expect(problems.map((p) => p.code)).toEqual(['TREASURY'])
  })

  it('converts percentages and basis points', () => {
    expect(percentToBps('12.5')).toBe(1_250)
    expect(percentToBps('100')).toBe(10_000)
    expect(percentToBps('0.01')).toBe(1)
    expect(percentToBps('100.01')).toBeNull()
    expect(percentToBps('1.234')).toBeNull()
    expect(percentToBps('abc')).toBeNull()
    expect(bpsToPercent(1_250)).toBe('12.5')
    expect(bpsToPercent(10_000)).toBe('100')
    expect(bpsToPercent(1)).toBe('0.01')
  })
})

describe('article call encoder', () => {
  const ref = bytesToHex(articleRef(CONVEX_ID))
  const key = bytesToHex(articleId(SIGNER, articleRef(CONVEX_ID)))
  const base: PreparedArticleCall = {
    kind: 'register',
    contractId: CORE,
    networkPassphrase: Networks.TESTNET,
    maxTime: 1_900_000_000,
    signer: SIGNER,
    articleKey: key,
    articleRef: ref,
    author: SIGNER,
    contentHash: 'ab'.repeat(32),
    arweaveId: null,
    splits: [],
    newAuthor: null,
    liveUntilLedger: null,
  }
  const expected = {
    convexArticleId: CONVEX_ID,
    networkPassphrase: Networks.TESTNET,
    coreContractId: CORE,
  }

  it('agrees with the Convex encoders', async () => {
    expect(ref).toBe(await articleRefHex(CONVEX_ID))
    expect(key).toBe(await articleIdHex(SIGNER, ref))
  })

  it('encodes register_article with splits', () => {
    const call = articleContractCall({
      ...base,
      arweaveId: 'cd'.repeat(32),
      splits: [
        { recipient: SIGNER, bps: 6_000 },
        { recipient: COAUTHOR, bps: 4_000 },
      ],
    })
    expect(call.method).toBe('register_article')
    expect(call.source).toBe(SIGNER)
    const [author, articleRefArg, hash, arweave, splits] =
      call.args.map(scValToNative)
    expect(author).toBe(SIGNER)
    expect(bytesToHex(articleRefArg)).toBe(ref)
    expect(bytesToHex(hash)).toBe('ab'.repeat(32))
    expect(bytesToHex(arweave)).toBe('cd'.repeat(32))
    expect(splits).toEqual([
      { recipient: SIGNER, bps: 6_000 },
      { recipient: COAUTHOR, bps: 4_000 },
    ])
  })

  it('encodes the update and author calls', () => {
    const update = articleContractCall({
      ...base,
      kind: 'content_update',
      contentHash: 'ef'.repeat(32),
    })
    expect(update.method).toBe('update_content')
    const [id, hash, arweave] = update.args.map(scValToNative)
    expect(bytesToHex(id)).toBe(key)
    expect(bytesToHex(hash)).toBe('ef'.repeat(32))
    expect(arweave).toBeNull()

    const propose = articleContractCall({
      ...base,
      kind: 'author_propose',
      newAuthor: COAUTHOR,
      liveUntilLedger: 123_456,
    })
    expect(propose.method).toBe('propose_author')
    expect(propose.args.map(scValToNative).slice(1)).toEqual([
      COAUTHOR,
      123_456,
    ])

    const accept = articleContractCall({ ...base, kind: 'author_accept' })
    expect(accept.method).toBe('accept_author')
    expect(accept.args).toHaveLength(1)
  })

  it('refuses a prepared call for another network, contract or ID', () => {
    expect(() => checkPreparedCall(base, expected)).not.toThrow()
    expect(() =>
      checkPreparedCall(
        { ...base, networkPassphrase: Networks.PUBLIC },
        expected
      )
    ).toThrow(ArticleCallError)
    expect(() =>
      checkPreparedCall(base, { ...expected, coreContractId: null })
    ).toThrow(/another contract/)
    expect(() =>
      checkPreparedCall({ ...base, articleKey: 'ee'.repeat(32) }, expected)
    ).toThrow(/article ID/)
    expect(() =>
      checkPreparedCall(base, { ...expected, convexArticleId: 'other' })
    ).toThrow(/reference/)
  })
})

describe('transaction lifecycle', () => {
  const call = articleContractCall({
    kind: 'author_accept',
    contractId: CORE,
    networkPassphrase: Networks.TESTNET,
    maxTime: 2_000_000_000,
    signer: SIGNER,
    articleKey: 'aa'.repeat(32),
    articleRef: null,
    author: null,
    contentHash: null,
    arweaveId: null,
    splits: [],
    newAuthor: null,
    liveUntilLedger: null,
  })

  function fakeServer(
    send: Array<Partial<rpc.Api.SendTransactionResponse>>,
    opts: {
      simulateError?: string
      simulateEvents?: unknown[]
      poll?: string[]
      /** The simulated resource fee; the whole fee adds 100 stroops. */
      resourceFee?: number
      minResourceFee?: string
    } = {}
  ) {
    const sent: string[] = []
    const polls = [...(opts.poll ?? [])]
    const server: RpcLike = {
      getAccount: async (id: string) => new Account(id, '10'),
      simulateTransaction: async () =>
        (opts.simulateError
          ? {
              id: '1',
              latestLedger: 1,
              _parsed: true,
              events: opts.simulateEvents ?? [],
              error: opts.simulateError,
            }
          : {
              id: '1',
              latestLedger: 1,
              _parsed: true,
              events: [],
              transactionData:
                opts.resourceFee === undefined
                  ? new SorobanDataBuilder()
                  : new SorobanDataBuilder().setResourceFee(opts.resourceFee),
              minResourceFee: opts.minResourceFee ?? '0',
              result: { auth: [], retval: xdr.ScVal.scvVoid() },
            }) as unknown as rpc.Api.SimulateTransactionResponse,
      sendTransaction: async (tx) => {
        sent.push((tx as Transaction).toXDR())
        const next = send.shift() ?? { status: 'PENDING' }
        return { hash: '', ...next } as rpc.Api.SendTransactionResponse
      },
      getTransaction: async () =>
        ({
          status: polls.shift() ?? 'NOT_FOUND',
        }) as rpc.Api.GetTransactionResponse,
    }
    return { server, sent }
  }

  const sign = async (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction
    tx.sign(signer)
    return tx.toXDR()
  }
  const noSleep = async () => {}

  it('builds with time bounds [0, maxTime] and reports the hash', async () => {
    const { server, sent } = fakeServer([{ status: 'PENDING' }])
    const out = await sendContractCall({ server, sign, sleep: noSleep }, call)
    expect(out.status).toBe('sent')
    const tx = TransactionBuilder.fromXDR(
      sent[0]!,
      Networks.TESTNET
    ) as Transaction
    expect(tx.timeBounds).toEqual({ minTime: '0', maxTime: '2000000000' })
    expect(tx.source).toBe(SIGNER)
    expect(out.status === 'sent' && out.hash).toBe(bytesToHex(tx.hash()))
  })

  it('awaits the hook before the send, with the signed hash, and before the sending step', async () => {
    const { server, sent } = fakeServer([{ status: 'PENDING' }])
    const order: string[] = []
    let hooked = ''
    const out = await sendContractCall(
      {
        server,
        sign,
        sleep: noSleep,
        onStep: (step) => order.push(step),
        beforeSend: async (hash) => {
          order.push(`hook, ${sent.length} sent`)
          hooked = hash
        },
      },
      call
    )
    expect(order).toEqual(['simulating', 'signing', 'hook, 0 sent', 'sending'])
    expect(out.status === 'sent' && out.hash).toBe(hooked)
    expect(sent).toHaveLength(1)
  })

  it('sends nothing when the hook before the send throws', async () => {
    const { server, sent } = fakeServer([{ status: 'PENDING' }])
    await expect(
      sendContractCall(
        {
          server,
          sign,
          sleep: noSleep,
          beforeSend: async () => {
            throw new Error('not noted')
          },
        },
        call
      )
    ).rejects.toThrow('not noted')
    expect(sent).toEqual([])
  })

  it('stops at a simulation error and decodes the contract code', async () => {
    const { server, sent } = fakeServer([], {
      simulateError: 'HostError: Error(Contract, #19)',
      simulateEvents: [errorEvent(CORE, 19)],
    })
    const out = await sendContractCall(
      { server, sign, contracts: CONTRACTS },
      call
    )
    expect(out).toMatchObject({
      status: 'simulation_failed',
      error: { code: 19, name: 'NoPendingAuthor', contract: 'core' },
    })
    expect(sent).toHaveLength(0)
  })

  it('decodes a token failure inside a Core call by its contract', async () => {
    const { server, sent } = fakeServer([], {
      simulateError: 'HostError: Error(Contract, #10)',
      simulateEvents: [errorEvent(TOKEN, 10), errorEvent(CORE, 10)],
    })
    const out = await sendContractCall(
      { server, sign, contracts: CONTRACTS },
      call
    )
    expect(out).toMatchObject({
      status: 'simulation_failed',
      error: { code: 10, name: 'BalanceError', contract: 'token' },
    })
    expect(sent).toHaveLength(0)
  })

  it('reports a wallet refusal without sending', async () => {
    const { server, sent } = fakeServer([])
    const out = await sendContractCall(
      {
        server,
        sign: async () => {
          throw new WalletError('rejected', 'User declined')
        },
      },
      call
    )
    expect(out).toMatchObject({ status: 'wallet_failed' })
    expect(out.status === 'wallet_failed' && out.error.kind).toBe('rejected')
    expect(sent).toHaveLength(0)
  })

  it('treats DUPLICATE as sent and resends TRY_AGAIN_LATER', async () => {
    const dup = fakeServer([{ status: 'DUPLICATE' }])
    expect(
      (await sendContractCall({ server: dup.server, sign }, call)).status
    ).toBe('sent')

    const retry = fakeServer([
      { status: 'TRY_AGAIN_LATER' },
      { status: 'TRY_AGAIN_LATER' },
      { status: 'PENDING' },
    ])
    const out = await sendContractCall(
      { server: retry.server, sign, sleep: noSleep },
      call
    )
    expect(out.status).toBe('sent')
    expect(retry.sent).toHaveLength(3)
    // The same envelope every time.
    expect(new Set(retry.sent).size).toBe(1)
  })

  it('gives up after the resend limit', async () => {
    const { server, sent } = fakeServer(
      Array.from({ length: 10 }, () => ({
        status: 'TRY_AGAIN_LATER' as const,
      }))
    )
    const out = await sendContractCall({ server, sign, sleep: noSleep }, call)
    expect(out.status).toBe('not_sent')
    expect(sent).toHaveLength(MAX_RESENDS + 1)
  })

  it('polls until a result or the deadline', async () => {
    const { server } = fakeServer([], { poll: ['NOT_FOUND', 'SUCCESS'] })
    expect(
      await pollTransaction({ server, sleep: noSleep }, 'ab', 2_000_000_000)
    ).toBe('SUCCESS')
    let clock = 0
    const slow = fakeServer([])
    expect(
      await pollTransaction(
        {
          server: slow.server,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms
          },
        },
        'ab',
        10
      )
    ).toBe('TIMEOUT')
  })

  describe('a network fee far above normal', () => {
    /** The whole fee the wallet would show: 100 stroops plus resources. */
    const whole = (fee: number) => ({ resourceFee: fee - 100 })

    function watched() {
      const seen = {
        steps: [] as string[],
        signed: 0,
        beforeSign: 0,
        beforeSend: 0,
      }
      return {
        seen,
        deps: {
          sign: async (envelope: string) => {
            seen.signed += 1
            return sign(envelope)
          },
          sleep: noSleep,
          onStep: (step: string) => seen.steps.push(step),
          beforeSign: async () => {
            seen.beforeSign += 1
          },
          beforeSend: async () => {
            seen.beforeSend += 1
          },
        },
      }
    }

    it('is 1 XLM, the ceiling the money pages use', () => {
      expect(FEE_CEILING_STROOPS).toBe(BigInt(10_000_000))
    })

    it.each([9_999_999, 10_000_000])(
      'goes on to the wallet at %i stroops',
      async (fee) => {
        const { server, sent } = fakeServer([{ status: 'PENDING' }], whole(fee))
        const { seen, deps } = watched()
        const out = await sendContractCall({ server, ...deps }, call)
        expect(out.status).toBe('sent')
        expect(seen.signed).toBe(1)
        expect(sent).toHaveLength(1)
        const tx = TransactionBuilder.fromXDR(
          sent[0]!,
          Networks.TESTNET
        ) as Transaction
        expect(tx.fee).toBe(String(fee))
      }
    )

    it('stops at 10,000,001 stroops before anything reaches the wallet', async () => {
      const { server, sent } = fakeServer(
        [{ status: 'PENDING' }],
        whole(10_000_001)
      )
      const { seen, deps } = watched()
      const out = await sendContractCall({ server, ...deps }, call)
      expect(out).toEqual({ status: 'fee_too_high', feeStroops: '10000001' })
      expect(seen).toEqual({
        steps: ['simulating'],
        signed: 0,
        beforeSign: 0,
        beforeSend: 0,
      })
      expect(sent).toEqual([])
    })

    it('reads the whole fee, not the minimum resource fee', async () => {
      // Resources alone under the ceiling, the whole fee over it.
      const over = fakeServer([], {
        resourceFee: 9_999_950,
        minResourceFee: '9999950',
      })
      expect(
        await sendContractCall({ server: over.server, sign }, call)
      ).toEqual({ status: 'fee_too_high', feeStroops: '10000050' })
      // A minimum above the ceiling with a whole fee under it goes on.
      const under = fakeServer([{ status: 'PENDING' }], {
        resourceFee: 9_999_899,
        minResourceFee: '20000000',
      })
      expect(
        (await sendContractCall({ server: under.server, sign }, call)).status
      ).toBe('sent')
    })

    it('goes on at any fee for a call that asks for it', async () => {
      const { server, sent } = fakeServer(
        [{ status: 'PENDING' }],
        whole(335_000_000)
      )
      const out = await sendContractCall(
        { server, sign, sleep: noSleep, feeLimit: 'any' },
        call
      )
      expect(out.status).toBe('sent')
      expect(sent).toHaveLength(1)
    })

    it('stops at a fee that no transaction can carry, whatever the limit', async () => {
      for (const feeLimit of ['ceiling', 'any'] as const) {
        const { server, sent } = fakeServer([], whole(4_294_967_296))
        const { seen, deps } = watched()
        expect(
          await sendContractCall({ server, ...deps, feeLimit }, call)
        ).toEqual({ status: 'fee_too_high', feeStroops: '4294967296' })
        expect(seen).toMatchObject({ signed: 0, beforeSign: 0 })
        expect(sent).toEqual([])
      }
    })

    it('goes on at the most a transaction can carry', async () => {
      const { server, sent } = fakeServer(
        [{ status: 'PENDING' }],
        whole(4_294_967_295)
      )
      await sendContractCall({ server, sign, feeLimit: 'any' }, call)
      expect(TransactionBuilder.fromXDR(sent[0]!, Networks.TESTNET).fee).toBe(
        '4294967295'
      )
    })

    it('keeps a failed simulation as it is', async () => {
      const { server, sent } = fakeServer([], {
        simulateError: 'HostError: Error(Contract, #19)',
        simulateEvents: [errorEvent(CORE, 19)],
        ...whole(335_000_000),
      })
      const out = await sendContractCall(
        { server, sign, contracts: CONTRACTS },
        call
      )
      expect(out).toMatchObject({
        status: 'simulation_failed',
        error: { name: 'NoPendingAuthor' },
      })
      expect(sent).toEqual([])
    })

    it.each([
      ['register', 'turning on tips for this article'],
      ['author_propose', 'moving this article’s tips'],
      ['author_accept', 'moving this article’s tips'],
      ['content_update', 'this request'],
    ] as const)(
      'a %s stops before the wallet, says so and closes the record',
      async (kind, what) => {
        const ref = articleRef(CONVEX_ID)
        const { server, sent } = fakeServer([], whole(334_912_345))
        const asked: string[] = []
        const failed: unknown[][] = []
        const phases: string[] = []
        const result = await runArticleAction({
          convexArticleId: CONVEX_ID,
          config: { passphrase: Networks.TESTNET, coreContractId: CORE },
          server,
          prepare: async () => ({
            kind,
            contractId: CORE,
            networkPassphrase: Networks.TESTNET,
            maxTime: 2_000_000_000,
            signer: SIGNER,
            articleKey: bytesToHex(articleId(SIGNER, ref)),
            articleRef: kind === 'register' ? bytesToHex(ref) : null,
            author: kind === 'register' ? SIGNER : null,
            contentHash: kind === 'author_accept' ? null : 'ab'.repeat(32),
            arweaveId: null,
            splits: [],
            newAuthor: kind === 'author_propose' ? COAUTHOR : null,
            liveUntilLedger: kind === 'author_propose' ? 123_456 : null,
            submissionId: 'sub-1',
            existing: false,
          }),
          connect: async () => SIGNER,
          sign: async (xdr) => {
            asked.push(xdr)
            return sign(xdr)
          },
          recordSubmitted: async () => {},
          recordFailed: async (...args) => {
            failed.push(args)
          },
          onPhase: (phase) => phases.push(phase),
        })
        expect(result).toEqual({
          status: 'failed',
          stage: 'simulation',
          code: 'FEE_ABOVE_CEILING',
          feeStroops: '334912345',
          message: {
            title: 'The network fee is far above normal',
            detail: `The Stellar testnet fee for ${what} is 33.5 XLM right now. Nothing was sent. Try again later.`,
          },
        })
        expect(asked).toEqual([])
        expect(sent).toEqual([])
        expect(phases).not.toContain('signing')
        expect(failed).toEqual([
          ['sub-1', 'simulation_failed', 'fee_above_ceiling'],
        ])
      }
    )

    it('never reads a fee it cannot read as one under the ceiling', () => {
      for (const fee of ['', 'abc', '1.5', '-1', ' 100', '1e9', undefined, 100])
        expect(readFee(fee)).toBeNull()
      expect(readFee('0')).toBe(BigInt(0))
      expect(readFee('10000001')).toBe(BigInt(10_000_001))
    })
  })
})
