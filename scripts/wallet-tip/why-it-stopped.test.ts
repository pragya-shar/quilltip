/**
 * Why a wallet tip stopped before it was sent, in the bar's words, and the
 * one way on that helps with it. The real flow, live services, tip runner
 * and transaction code (lib/walletTip, lib/stellar/v2); only the network,
 * the wallet and the server are stand-ins, so nothing is signed or sent.
 */
import {
  Account,
  Keypair,
  Networks,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk'
import { getFunctionName } from 'convex/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SIGNED_FOR_ANOTHER_NETWORK,
  WalletError,
} from '@/lib/stellar/v2/wallet-errors'

const at = vi.hoisted(() => ({
  config: {} as Record<string, unknown>,
  server: {} as Record<string, unknown>,
  wallet: {} as Record<string, unknown>,
}))
vi.mock('@/lib/stellar/v2/chain-runtime', () => ({
  v2Runtime: () => ({ config: at.config, server: at.server }),
}))
vi.mock('@/lib/stellar/v2/wallet-kit', () => ({
  wallet: {
    getConnection: () => (at.wallet as { now: unknown }).now,
    restore: async () => null,
    connect: (how: unknown) =>
      (at.wallet as { connect: (how: unknown) => unknown }).connect(how),
    signTransaction: (envelope: string) =>
      (at.wallet as { sign: (envelope: string) => unknown }).sign(envelope),
  },
}))

import { walletTipRun, type WalletTipPhase } from '@/lib/walletTip/flow'
import { createLiveWalletTipServices } from '@/lib/walletTip/live'
import { STOPPED } from '@/lib/walletTip/stopped'
import { WORDS, wayAfter } from '@/lib/walletTip/words'

const CORE = 'CC7Q3HDXQHMSI2WUE6C2KC35TRLPL22T3WEGZ67AB7KK5PDDJHQPZMZY'
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const payer = Keypair.random()
const other = Keypair.random()
const WRITER = Keypair.random().publicKey()

/** What the server was told, by name, and what reached the network. */
let told: Array<[string, Record<string, unknown>]>
let sent: string[]
/** Calls of the network's own send, whatever it answered. */
let sends: number
let asked: number
let accountReads: number
/** What happens elsewhere as the server is told of a stop. */
let whenTold: () => void

const named = (contract: string, code: number) => ({
  error: `HostError: Error(Contract, #${code})`,
  events: [
    {
      toJSON: () => ({
        event: {
          contract_id: contract,
          body: {
            v0: {
              topics: [{ symbol: 'error' }, { error: { contract: code } }],
            },
          },
        },
      }),
    },
  ],
})
const fails = (answer: { error: string; events?: unknown[] }) => () => {
  at.server.simulateTransaction = async () => ({
    id: '1',
    latestLedger: 1,
    events: [],
    _parsed: true,
    ...answer,
  })
}
const refuses = (error: unknown) => () => {
  at.wallet.sign = async () => {
    throw error
  }
}
/** The wallet is on another account as it is to sign: the adapter follows it
 * there, and says so before anything is signed. */
const movedBeforeSigning = (to: string) => () => {
  at.wallet.sign = async () => {
    at.wallet.now = { address: to, walletId: 'varial' }
    throw new WalletError('wrong-account', 'another account', {
      expectedAddress: payer.publicKey(),
      walletAddress: to,
    })
  }
}
const wallet = (kind: ConstructorParameters<typeof WalletError>[0]) =>
  refuses(new WalletError(kind, 'the wallet’s own text'))
/** The SDK calls every account read that failed "not found". */
const noAccountRead = () => {
  at.server.getAccount = async (id: string) => {
    throw new Error(`Account not found: ${id}`)
  }
}
/** What the network itself answers about the account. */
const ledger = (answer: () => Promise<unknown>) =>
  vi
    .spyOn(rpc.Server.prototype, 'getLedgerEntries')
    .mockImplementation(async () => {
      accountReads += 1
      return (await answer()) as never
    })

beforeEach(() => {
  told = []
  sent = []
  sends = 0
  asked = 0
  accountReads = 0
  whenTold = () => {}
  at.config = {
    network: 'TESTNET',
    passphrase: Networks.TESTNET,
    rpcUrl: 'https://rpc.example.test',
    allowHttp: false,
    coreContractId: CORE,
    tokenContractId: TOKEN,
  }
  at.server = {
    getAccount: async (id: string) => new Account(id, '1'),
    simulateTransaction: async () => ({
      id: '1',
      latestLedger: 1,
      events: [],
      _parsed: true,
      transactionData: new SorobanDataBuilder(),
      minResourceFee: '100',
      result: { auth: [], retval: xdr.ScVal.scvVoid() },
    }),
    sendTransaction: async (tx: Transaction) => {
      sends += 1
      sent.push(tx.source)
      return { status: 'PENDING', hash: 'f'.repeat(64) }
    },
    getTransaction: async () => ({ status: 'NOT_FOUND' }),
  }
  at.wallet = {
    now: { address: payer.publicKey(), walletId: 'varial' },
    connect: async () => {
      at.wallet.now = { address: other.publicKey(), walletId: 'xbull' }
      return at.wallet.now
    },
    sign: async (envelope: string) => {
      asked += 1
      const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET)
      tx.sign((tx as Transaction).source === payer.publicKey() ? payer : other)
      return { signedTxXdr: tx.toXDR() }
    },
  }
  ledger(async () => {
    throw new Error('Not to be asked here')
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function bar() {
  const map = new Map<string, string>()
  const store = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  }
  let ids = 0
  const convex = {
    mutation: async (ref: never, args: Record<string, unknown>) => {
      const name = getFunctionName(ref)
      told.push([name, args])
      if (name === 'walletTips:recordSendFailed') whenTold()
      if (name !== 'walletTips:prepare') return null
      const amount = '100000000'
      return {
        submissionId: `sub-${args.requestId as string}`,
        method: 'tip',
        status: 'PREPARED',
        existing: false,
        network: 'TESTNET',
        networkPassphrase: Networks.TESTNET,
        chainEpoch: 'test',
        contractId: CORE,
        tokenContractId: TOKEN,
        tipperAddress: args.payerAddress,
        maxTime: Math.floor(Date.now() / 1000) + 300,
        serverNow: Date.now(),
        items: [
          {
            table: 'tips',
            tipId: 'tip-1',
            articleId: 'a1',
            tipInput: {
              article_id: 'ab'.repeat(32),
              amount,
              highlight_id: null,
              client_ref: 'cd'.repeat(16),
            },
            legacyHighlightId: null,
            authorAddress: WRITER,
            quote: { amountCents: 100, grossBaseUnits: amount },
          },
        ],
        totals: {},
      }
    },
    watchQuery: () => ({
      localQueryResult: () => undefined,
      onUpdate: () => () => {},
    }),
  }
  const services = {
    ...createLiveWalletTipServices(convex as never),
    newRequestId: () => `wt-${++ids}`,
    store: () => store,
  }
  let last: WalletTipPhase | null = null
  /** One press of the bar's button, to its end. */
  const press = async (options?: { ask?: boolean }) => {
    const run = walletTipRun(
      services,
      {
        articleId: 'a1',
        articleSlug: 'an-article',
        amountCents: 100,
        line: null,
        payee: WRITER,
      },
      (phase) => (last = phase)
    )
    await run.start(options)
    return run
  }
  const says = () => {
    if (last?.phase !== 'not-sent') return [last?.phase]
    return [last.message, last.way ?? wayAfter(last.message)]
  }
  return { press, says, kept: () => map.get('quilltip.walletTip.v1') ?? null }
}
const names = () => told.map(([name]) => name.split(':')[1])
const failure = () =>
  told.find(([name]) => name === 'walletTips:recordSendFailed')?.[1]?.reason

const LOW = [
  'This wallet needs more testnet XLM for the tip and fee. Nothing was sent.',
  'another',
]
const NETWORK = [
  'Your wallet is on another network. Switch it to Testnet, then try again. Nothing was sent.',
  'again',
]
const PLAIN = [WORDS.failed, 'again']

describe('a wallet tip that stopped before it was sent', () => {
  it.each<[string, () => void, readonly string[], string]>([
    [
      'the wallet holds too little for the tip',
      fails(named(TOKEN, 10)),
      LOW,
      'simulation_failed',
    ],
    [
      'the tip would go below what the account must keep',
      fails(named(TOKEN, 14)),
      LOW,
      'simulation_failed',
    ],
    [
      'a wallet that says it is on another network, before it signs',
      refuses(
        new WalletError('wrong-network', 'different', {
          walletPassphrase: Networks.PUBLIC,
        })
      ),
      NETWORK,
      'wallet_rejected',
    ],
    [
      'a wallet that signed for another network',
      refuses(new WalletError('wrong-network', SIGNED_FOR_ANOTHER_NETWORK)),
      NETWORK,
      'wallet_rejected',
    ],
    [
      'the wallet is locked',
      wallet('locked'),
      [
        'Your wallet is locked. Unlock it, then try again. Nothing was sent.',
        'again',
      ],
      'wallet_rejected',
    ],
    [
      'the wallet did not answer in time',
      wallet('timeout'),
      [
        'Your wallet did not answer. Open it, then try again. Nothing was sent.',
        'again',
      ],
      'wallet_rejected',
    ],
    [
      'the browser blocked the wallet’s window',
      wallet('popup-blocked'),
      [
        'Your browser blocked the wallet’s window. Allow pop-ups for this site, then try again. Nothing was sent.',
        'again',
      ],
      'wallet_rejected',
    ],
    [
      'another account of the wallet signed',
      wallet('wrong-account'),
      [
        'Your wallet signed with another account. Switch it back, then try again. Nothing was sent.',
        'again',
      ],
      'wallet_rejected',
    ],
    [
      'the wallet had changed account before it was asked',
      movedBeforeSigning(other.publicKey()),
      [
        'Your wallet changed account before signing. Nothing was sent.',
        'again',
      ],
      'wallet_rejected',
    ],
    [
      'tips are paused on the network',
      fails(named(CORE, 1000)),
      [WORDS.paused, 'leave'],
      'simulation_failed',
    ],
    [
      'the article is not set up for tips',
      fails(named(CORE, 1)),
      [WORDS.unavailable, 'leave'],
      'simulation_failed',
    ],
  ])('says why: %s', async (_, stop, words, reason) => {
    const b = bar()
    stop()
    await b.press()
    expect(b.says()).toEqual(words)
    // The server is told what it was told before: no hash, one failure.
    expect(names()).toEqual(['prepare', 'recordSendFailed'])
    expect(failure()).toBe(reason)
    expect(sends).toBe(0)
    expect(b.kept()).toBeNull()
    expect(accountReads).toBe(0)
  })

  it.each<[string, () => void]>([
    ['the wallet ended the connection', wallet('disconnected')],
    ['the wallet reported something else', wallet('failed')],
    // It can be the writer's account that is missing: nothing is said of
    // the reader's wallet.
    ['the network says an account is missing', fails(named(TOKEN, 6))],
    ['a contract Quilltip does not know', fails(named('CUNKNOWN', 10))],
    ['the network is busy', fails({ error: 'HostError: Error(Budget)' })],
    [
      'the network did not answer the simulation',
      () => {
        at.server.simulateTransaction = async () => {
          throw new Error('Network request failed')
        }
      },
    ],
  ])('keeps the plain sentence, at once: %s', async (_, stop) => {
    const b = bar()
    stop()
    await b.press()
    expect(b.says()).toEqual(PLAIN)
    expect(sent).toEqual([])
    expect(accountReads).toBe(0)
  })

  it('shows no text of the wallet or the network', async () => {
    for (const stop of [
      wallet('failed'),
      wallet('locked'),
      wallet('unsupported'),
      fails({ error: 'the network’s own text' }),
    ]) {
      const b = bar()
      stop()
      await b.press()
      expect(b.says()[0]).not.toMatch(/own text/)
    }
  })

  it.each(['rejected', 'cancelled'] as const)(
    'a wallet that was %s stays the reader’s choice',
    async (kind) => {
      const b = bar()
      wallet(kind)()
      await b.press()
      expect(b.says()).toEqual(['cancelled'])
      expect(sent).toEqual([])
    }
  )
})

describe('a wallet with no account on Stellar testnet', () => {
  it('is named on the network’s own answer', async () => {
    const b = bar()
    noAccountRead()
    ledger(async () => ({ entries: [], latestLedger: 1 }))
    await b.press()
    expect(b.says()).toEqual([
      'Your wallet has no testnet XLM yet. Nothing was sent.',
      'another',
    ])
    expect(accountReads).toBe(1)
    expect(names()).toEqual(['prepare', 'recordSendFailed'])
    expect(asked).toBe(0)
    expect(sent).toEqual([])
  })

  it('a read that failed too names nothing', async () => {
    const b = bar()
    noAccountRead()
    ledger(async () => {
      throw new Error('Network request failed')
    })
    await b.press()
    expect(b.says()).toEqual(PLAIN)
    expect(accountReads).toBe(1)
  })

  // The page's clock moves only when it is told to.
  it.each<[string, () => Promise<unknown>]>([
    ['never comes', () => new Promise(() => {})],
    [
      'comes a moment too late',
      () =>
        new Promise((resolve) =>
          setTimeout(resolve, 2_001, { entries: [], latestLedger: 1 })
        ),
    ],
  ])(
    'an answer that %s: no words at 1,999 ms, the plain sentence at 2,000',
    async (_, answer) => {
      vi.useFakeTimers()
      const b = bar()
      noAccountRead()
      ledger(answer)
      const pressed = b.press()
      await vi.advanceTimersByTimeAsync(1_999)
      expect(accountReads).toBe(1)
      expect(b.says()).toEqual(['preparing'])
      await vi.advanceTimersByTimeAsync(1)
      await pressed
      expect(b.says()).toEqual(PLAIN)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(b.says()).toEqual(PLAIN)
      expect(sends).toBe(0)
    }
  )

  it('an answer at 1,999 ms is still in time', async () => {
    vi.useFakeTimers()
    const b = bar()
    noAccountRead()
    ledger(
      () =>
        new Promise((resolve) =>
          setTimeout(resolve, 1_999, { entries: [], latestLedger: 1 })
        )
    )
    const pressed = b.press()
    await vi.advanceTimersByTimeAsync(1_999)
    await pressed
    expect(b.says()[0]).toBe(STOPPED.noAccount)
  })

  it('a read refused after a second says so at once', async () => {
    vi.useFakeTimers()
    const b = bar()
    noAccountRead()
    ledger(
      () =>
        new Promise((_, reject) =>
          setTimeout(reject, 1_000, new Error('Refused'))
        )
    )
    const pressed = b.press()
    await vi.advanceTimersByTimeAsync(1_000)
    await pressed
    expect(b.says()).toEqual(PLAIN)
  })
})

describe('the wallet changed while the tip was stopping', () => {
  const moves = (now: unknown) => () => {
    at.wallet.now = now
  }
  const toAnother = () =>
    moves({ address: other.publicKey(), walletId: 'varial' })
  /** As the server is told of the stop, which takes its own time. */
  const asTold = (move: () => void) => {
    whenTold = move
  }

  it.each<[string, () => void, readonly string[]]>([
    ['too little in it', fails(named(TOKEN, 10)), LOW],
    ['another account signed', wallet('wrong-account'), [STOPPED.signer]],
    ['locked', wallet('locked'), [STOPPED.locked]],
    ['on another network', wallet('wrong-network'), [STOPPED.network]],
    ['no answer', wallet('timeout'), [STOPPED.noAnswer]],
    ['its window blocked', wallet('popup-blocked'), [STOPPED.popup]],
  ])(
    '%s: another account by then, or none, gets no words of it',
    async (_, stop, own) => {
      const still = bar()
      stop()
      await still.press()
      expect(still.says()[0]).toBe(own[0])

      for (const now of [
        { address: other.publicKey(), walletId: 'varial' },
        // The same account, in another wallet.
        { address: payer.publicKey(), walletId: 'xbull' },
        // Disconnected here, or by the phone it is on.
        null,
      ]) {
        at.wallet.now = { address: payer.publicKey(), walletId: 'varial' }
        const b = bar()
        asTold(moves(now))
        await b.press()
        expect(b.says()).toEqual(PLAIN)
        expect(sends).toBe(0)
      }
    }
  )

  it('too little in it: changed while the network was still asked', async () => {
    const b = bar()
    const move = toAnother()
    at.server.simulateTransaction = async () => {
      move()
      return {
        id: '1',
        latestLedger: 1,
        _parsed: true,
        ...named(TOKEN, 10),
      }
    }
    await b.press()
    expect(b.says()).toEqual(PLAIN)
  })

  it('another account signed, and only then the wallet moved: it is not said to have moved before', async () => {
    const b = bar()
    at.wallet.sign = async () => {
      toAnother()()
      throw new WalletError('wrong-account', 'signed with another', {
        expectedAddress: payer.publicKey(),
      })
    }
    await b.press()
    expect(b.says()).toEqual(PLAIN)
  })

  it('moved before signing, and back by then: what happened is still said', async () => {
    const b = bar()
    movedBeforeSigning(other.publicKey())()
    asTold(moves({ address: payer.publicKey(), walletId: 'varial' }))
    await b.press()
    expect(b.says()).toEqual([STOPPED.moved, 'again'])
  })

  it.each<[string, number, () => () => void]>([
    ['changed before the read', 0, toAnother],
    ['changed during the read', 900, toAnother],
    ['changed in the moment of its answer', 1_500, toAnother],
    ['disconnected during the read', 900, () => moves(null)],
    ['disconnected in the moment of its answer', 1_500, () => moves(null)],
  ])('no account: %s', async (_, when, change) => {
    vi.useFakeTimers()
    const b = bar()
    noAccountRead()
    const move = change()
    ledger(async () => {
      if (when === 0) move()
      else if (when < 1_500) setTimeout(move, when)
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      if (when === 1_500) move()
      return { entries: [], latestLedger: 1 }
    })
    const pressed = b.press()
    await vi.advanceTimersByTimeAsync(1_499)
    expect(b.says()).toEqual(['preparing'])
    await vi.advanceTimersByTimeAsync(1)
    await pressed
    expect(b.says()).toEqual(PLAIN)
    expect(accountReads).toBe(1)
  })
})

describe('the way on after a stop', () => {
  it('Try again is one new tip, with its own request', async () => {
    const b = bar()
    const sign = at.wallet.sign
    wallet('locked')()
    await b.press()
    at.wallet.sign = sign
    await b.press()
    expect(b.says()).toEqual(['sending'])
    expect(names()).toEqual([
      'prepare',
      'recordSendFailed',
      'prepare',
      'recordSubmitted',
    ])
    const [first, closed, second, submitted] = told.map(([, args]) => args)
    expect(second!.requestId).not.toBe(first!.requestId)
    expect(closed!.submissionId).toBe(`sub-${first!.requestId as string}`)
    expect(submitted!.submissionId).toBe(`sub-${second!.requestId as string}`)
    expect(asked).toBe(1)
    expect(sent).toEqual([payer.publicKey()])
  })

  it.each([
    ['another wallet', other.publicKey()],
    ['the same wallet again', payer.publicKey()],
  ])(
    'the list opens and asks nothing; %s is then one tip from it',
    async (_, address) => {
      const b = bar()
      const simulate = at.server.simulateTransaction
      fails(named(TOKEN, 10))()
      await b.press()
      expect(b.says()[1]).toBe('another')
      at.server.simulateTransaction = simulate
      const before = told.length
      const run = await b.press({ ask: true })
      expect(b.says()).toEqual(['choose'])
      expect(told.length).toBe(before)
      expect(asked).toBe(0)
      at.wallet.connect = async () => {
        at.wallet.now = { address, walletId: 'varial' }
        return at.wallet.now
      }
      await run.choose({ id: 'varial' })
      expect(b.says()).toEqual(['sending'])
      expect(told[before]![1]).toMatchObject({
        requestId: 'wt-2',
        payerAddress: address,
      })
      expect(names().slice(before)).toEqual(['prepare', 'recordSubmitted'])
      expect(asked).toBe(1)
      expect(sent).toEqual([address])
    }
  )

  it('with no wallet left, Try again opens the list and asks nothing', async () => {
    const b = bar()
    wallet('locked')()
    whenTold = () => {
      at.wallet.now = null
    }
    await b.press()
    expect(b.says()).toEqual(PLAIN)
    const before = told.length
    await b.press()
    expect(b.says()).toEqual(['choose'])
    expect(told.length).toBe(before)
    expect(asked).toBe(0)
  })

  it('a wallet that moved to another account tips from that one', async () => {
    const b = bar()
    const sign = at.wallet.sign
    movedBeforeSigning(other.publicKey())()
    await b.press()
    at.wallet.sign = sign
    await b.press()
    expect(b.says()).toEqual(['sending'])
    expect(sent).toEqual([other.publicKey()])
  })
})

describe('once the network was given the tip', () => {
  const answers = (answer: () => unknown) => {
    at.server.sendTransaction = async () => {
      sends += 1
      return answer()
    }
  }
  const causes = Object.values(STOPPED) as string[]

  it.each<[string, () => unknown]>([
    ['no answer', () => Promise.reject(new Error('Network request failed'))],
    ['taken', () => ({ status: 'PENDING', hash: 'f'.repeat(64) })],
    ['taken before', () => ({ status: 'DUPLICATE', hash: 'f'.repeat(64) })],
  ])('%s: it is followed, and nothing offers another', async (_, answer) => {
    const b = bar()
    answers(answer)
    await b.press()
    expect(b.says()).toEqual(['sending'])
    expect(sends).toBe(1)
    expect(names()).toEqual(['prepare', 'recordSubmitted'])
    expect(b.kept()).not.toBeNull()
    // A press meanwhile shows the same tip: no second request.
    await b.press()
    expect(b.says()).toEqual(['sending'])
    expect(names().filter((name) => name === 'prepare')).toHaveLength(1)
    expect(asked).toBe(1)
    expect(sends).toBe(1)
  })

  it.each([
    'txInsufficientBalance',
    'txBadSeq',
    'txInsufficientFee',
    'txNoAccount',
    'txBadAuth',
    'txSorobanInvalid',
    null,
  ])(
    'refused (%s): the plain sentence, and no cause of the wallet’s',
    async (type) => {
      for (const by of [payer, other]) {
        told = []
        sends = 0
        at.wallet.now = { address: payer.publicKey(), walletId: 'varial' }
        whenTold = () => {
          at.wallet.now = { address: by.publicKey(), walletId: 'varial' }
        }
        const b = bar()
        answers(() => ({
          status: 'ERROR',
          ...(type ? { errorResult: { result: { type } } } : {}),
        }))
        await b.press()
        expect(b.says()).toEqual(PLAIN)
        expect(causes).not.toContain(b.says()[0])
        expect(sends).toBe(1)
        expect(failure()).toBe('send_error')
        expect(b.kept()).toBeNull()
      }
    }
  )

  // Each of the six answers says that the network did not take the tip, and
  // one with no answer is followed at once: the signed tip is on this page
  // only, which drops it.
  it('not taken at any try: the plain sentence', async () => {
    vi.useFakeTimers()
    const b = bar()
    answers(() => ({ status: 'TRY_AGAIN_LATER' }))
    const pressed = b.press()
    await vi.advanceTimersByTimeAsync(60_000)
    await pressed
    expect(b.says()).toEqual(PLAIN)
    expect(asked).toBe(1)
    expect(failure()).toBe('send_error')
  })

  it('no end by the time it can land: not called unsent, and no way on but to read', async () => {
    vi.useFakeTimers()
    const b = bar()
    answers(() => Promise.reject(new Error('Network request failed')))
    await b.press()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(b.says()).toEqual([WORDS.unconfirmed, 'leave'])
    expect(b.says()[0]).not.toMatch(/Nothing was sent/)
    expect(sends).toBe(1)
  })
})
