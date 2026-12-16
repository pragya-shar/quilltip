// @vitest-environment happy-dom
/**
 * The passkey writer's tips block with its real hooks
 * (hooks/write/passkeyTips.ts, hooks/passkey/useTurnOnTips.ts), as the
 * Publish sheet and the editor mount it; only the backend, the build's
 * chain and the ledger reading are stood in for:
 * - a mount asks for nothing: no request and no ledger reading, until the
 *   writer presses Turn on tips;
 * - the request carries the article's own version and anchored Arweave id;
 * - a deploy record whose verifier is not the build's, a build with no
 *   verifier, or a record naming another account: tips are not available,
 *   and nothing is asked;
 * - an answer for another article or by another author: nothing is asked;
 * - no answer and no connection: said plainly after the bound, and the
 *   block comes back with the connection.
 */
import { createElement, Profiler, type ReactElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  /** `passkeys.myPasskey`. */
  mine: null as unknown,
  /** `articles.getArticleById`. */
  row: null as unknown,
  /** What the build's chain names as the verifier; null: no chain. */
  verifier: null as string | null,
  prepares: [] as Record<string, unknown>[],
  ledgerReads: 0,
  /** The backend's connection. */
  connected: true,
  /** The client's connection-state subscribers. */
  onConnection: new Set<() => void>(),
}))

vi.mock('convex/react', async () => {
  const { getFunctionName } = await import('convex/server')
  const action = async (ref: never, args: Record<string, unknown>) => {
    if (getFunctionName(ref) === 'sponsor:prepareArticleRegistration') {
      h.prepares.push(args)
      // The answer never comes: the request is with the server.
      return new Promise(() => {})
    }
    throw new Error('not in this test')
  }
  // One client for the page's life, as the provider's.
  const convex = {
    action,
    query: async () => null,
    connectionState: () => ({ isWebSocketConnected: h.connected }),
    subscribeToConnectionState: (changed: () => void) => {
      h.onConnection.add(changed)
      return () => h.onConnection.delete(changed)
    },
  }
  return {
    useConvex: () => convex,
    useQuery: (ref: never, args: unknown) => {
      if (args === 'skip') return undefined
      const name = getFunctionName(ref)
      if (name === 'passkeys:myPasskey') return h.mine
      if (name === 'users:getCurrentUser') return { _id: 'u1' }
      if (name === 'articles:getArticleById') return h.row
      if (name === 'walletLink:getMyWalletLink') return { state: 'none' }
      if (name === 'publishing:registrationState')
        return { state: 'not_registered', published: true, next: 'turn_on' }
      return undefined
    },
    useQuery_experimental: ({
      query,
      args,
    }: {
      query: never
      args: unknown
    }) => {
      if (args === 'skip') return { status: 'pending' }
      const name = getFunctionName(query)
      if (name === 'sponsorStore:passkeyWriterAvailability')
        return {
          status: 'success',
          data: { registration: true, turnOnTips: true },
        }
      if (name === 'chain/articles:getRegistration')
        return { status: 'success', data: { registration: null } }
      return { status: 'pending' }
    },
    useMutation: () => async () => null,
    useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {} }) }))
// The Publish sheet is closed: the editor draws its own tips step.
vi.mock('@/shell/sheetStack', () => ({
  sheetStack: {
    get: () => [],
    subscribe: () => () => {},
    open: () => true,
  },
}))
vi.mock('@/lib/passkey/tipsChain', async () => {
  const { Networks } = await import('@stellar/stellar-sdk')
  return {
    buildTipsChain: () =>
      h.verifier === null
        ? null
        : {
            chain: {
              networkPassphrase: Networks.TESTNET,
              coreContractId: CORE,
              tabContractId: TAB,
              tokenContractId: TOKEN,
              verifierContractId: h.verifier,
            },
            rpcUrl: 'https://rpc.invalid',
          },
  }
})
vi.mock('@/lib/passkey/ledgerClock', () => ({
  createLedgerClock: () => ({
    refresh: async () => {
      h.ledgerReads++
      return { sequence: 5_000_000, readAt: Date.now() }
    },
    current: () => null,
  }),
}))

import { StrKey } from '@stellar/stellar-sdk'
import { Buffer } from 'buffer'
import { accountBirthHash } from '@/lib/passkey/approve'
import { arweaveIdHex, ARTICLE_SCHEMA } from '@/convex/lib/chain/ids'
import { TIPS_NOT_HERE_STEP } from '@/lib/drafts/tipsRegistrar'
import { OFFLINE_AFTER_MS, PASSKEY_TIPS_WORDS } from '@/lib/drafts/passkeyTips'

const contract = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n))
const CORE = contract(31)
const TAB = contract(21)
const TOKEN = contract(22)
const VERIFIER = contract(30)
const ACCOUNT = contract(7)
const CREDENTIAL = 'BQUFBQUFBQUFBQUFBQUFBQ'
const PUBLIC_KEY = `04${'11'.repeat(64)}`
const TX = 'A'.repeat(42) + 'E'
const HASH = 'ab'.repeat(32)

/** A ready passkey account whose record was made with `verifier`. */
function account(verifier: string, contractId = ACCOUNT) {
  return {
    account: {
      stage: 'ready',
      contractId: ACCOUNT,
      birth: {
        credentialId: CREDENTIAL,
        publicKey: PUBLIC_KEY,
        contractId,
        birthConstructorArgsHash: accountBirthHash(
          CREDENTIAL,
          PUBLIC_KEY,
          verifier
        ),
      },
    },
  }
}

const published = {
  _id: 'a1',
  authorId: 'u1',
  title: 'The shelf',
  content: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Oak.' }] }],
  },
  contentVersion: 4,
  published: true,
  slug: 'the-shelf',
  authorUsername: 'kim',
  contentHashSchema: ARTICLE_SCHEMA,
  contentHash: HASH,
  arweaveStatus: 'verified',
  arweaveTxId: TX,
  arweaveContentHash: HASH,
}

let host: HTMLDivElement
let root: Root
const draw = (element: ReactElement) =>
  act(async () => {
    root.render(element)
  })

/** The Publish sheet's tips step, as it mounts once published. */
async function inPublishSheet() {
  const { TipsStep } = await import('@/components/write/sheets/TipsStep')
  await draw(
    createElement(TipsStep, {
      articleId: 'a1',
      title: 'The shelf',
      path: '/kim/the-shelf',
      onGo: () => {},
    })
  )
}
/** A published article opened in the editor. */
async function inEditor() {
  const { PublishedNotice } =
    await import('@/components/write/editor/PublishedNotice')
  await draw(
    createElement(PublishedNotice, { articleId: 'a1', title: 'The shelf' })
  )
}

/**
 * Lets the block's own loads (the build's chain, the check, and after a
 * press the code it loads) go on until `ready` holds. A loaded machine can
 * take far longer than a fixed wait, so the wait is for the state itself;
 * it fails, naming `what`, past a bound inside the test's own 5 s.
 */
async function until(ready: () => boolean, what: string, bound = 4_000) {
  const end = Date.now() + bound
  while (!ready()) {
    if (Date.now() > end) throw new Error(`no ${what} after ${bound} ms`)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
  }
}
/** The block is drawn with its button, its own loads done. */
const offered = () => tipsButton()?.textContent === 'Turn on tips'
/** A few turns for a check that nothing happens. */
async function settle(times = 2) {
  for (let i = 0; i < times; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5))
    })
}
const tipsButton = () =>
  [...host.querySelectorAll('button')].find((b) =>
    /Turn on tips|Preparing…|Approve with passkey|Try again/.test(
      b.textContent ?? ''
    )
  )
const text = () => host.textContent ?? ''
/** The client's connection goes down or comes back. */
function setConnected(up: boolean) {
  h.connected = up
  for (const changed of h.onConnection) changed()
}

beforeEach(() => {
  vi.resetModules()
  h.mine = account(VERIFIER)
  h.row = published
  h.verifier = VERIFIER
  h.prepares = []
  h.ledgerReads = 0
  h.connected = true
  h.onConnection.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('mounting the tips block asks for nothing', () => {
  for (const [where, mount] of [
    ['the Publish sheet', inPublishSheet],
    ['the editor', inEditor],
  ] as const) {
    it(`in ${where}: no request and no ledger reading until the press`, async () => {
      await mount()
      await until(offered, 'Turn on tips button')
      expect(tipsButton()?.textContent).toBe('Turn on tips')
      expect(text()).toContain(PASSKEY_TIPS_WORDS.off)
      // A render, and a second mount, ask for nothing either.
      await mount()
      await act(async () => root.unmount())
      root = createRoot(host)
      await mount()
      await until(offered, 'Turn on tips button after a second mount')
      await settle()
      expect(h.prepares).toEqual([])
      expect(h.ledgerReads).toBe(0)

      // The press: one request, for the version and Arweave id published.
      await act(async () => tipsButton()!.click())
      await until(() => h.prepares.length > 0, 'request after the press')
      await settle()
      expect(h.prepares).toHaveLength(1)
      expect(h.prepares[0]).toMatchObject({
        articleId: 'a1',
        contentVersion: 4,
        arweaveId: arweaveIdHex(TX),
      })
      expect(h.ledgerReads).toBeGreaterThan(0)
      expect(tipsButton()?.textContent).toBe('Preparing…')
      expect(text()).toContain(PASSKEY_TIPS_WORDS.preparing)
    })
  }
})

describe('this page cannot sign for the account: not available, nothing asked', () => {
  const closedCases: [string, () => void][] = [
    [
      'a record made with another verifier',
      () => {
        h.mine = account(contract(40))
      },
    ],
    [
      'a build with no verifier',
      () => {
        h.verifier = null
      },
    ],
    [
      'a record naming another account',
      () => {
        h.mine = account(VERIFIER, contract(9))
      },
    ],
  ]
  for (const [name, arrange] of closedCases) {
    it(name, async () => {
      arrange()
      await inPublishSheet()
      await until(() => text().includes(TIPS_NOT_HERE_STEP), 'closed step')
      await settle()
      expect(text()).toContain(TIPS_NOT_HERE_STEP)
      expect(tipsButton()).toBeUndefined()
      expect(h.prepares).toEqual([])
      expect(h.ledgerReads).toBe(0)
    })
  }
})

describe('an answer for another article, or by another author', () => {
  for (const [name, row] of [
    ['another article', { ...published, _id: 'b2' }],
    ['another author', { ...published, authorId: 'u2' }],
    ['another title', { ...published, title: 'Another title' }],
  ] as const) {
    it(`${name}: nothing is asked, and no button`, async () => {
      h.row = row
      await inPublishSheet()
      await until(
        () => text().includes(PASSKEY_TIPS_WORDS.notChecked),
        'not-checked words'
      )
      await settle()
      expect(text()).toContain(PASSKEY_TIPS_WORDS.notChecked)
      expect(tipsButton()).toBeUndefined()
      expect(h.prepares).toEqual([])
    })
  }
})

describe('no answer and no connection', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('after the press: said plainly past the bound, with no button; back with the connection', async () => {
    await inPublishSheet()
    await until(offered, 'Turn on tips button')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const steps = async (n: number, ms = 5) => {
      for (let i = 0; i < n; i++)
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms)
        })
    }
    setConnected(false)
    await act(async () => tipsButton()!.click())
    await steps(20)
    expect(tipsButton()?.textContent).toBe('Preparing…')
    expect(text()).not.toContain(PASSKEY_TIPS_WORDS.offline)
    await steps(1, OFFLINE_AFTER_MS)
    expect(text()).toContain(PASSKEY_TIPS_WORDS.offline)
    expect(tipsButton()).toBeUndefined()
    // The connection is back: the client says so, and the block says what
    // it is doing again, with no new render from outside.
    await act(async () => setConnected(true))
    await steps(2)
    expect(text()).not.toContain(PASSKEY_TIPS_WORDS.offline)
    expect(tipsButton()?.textContent).toBe('Preparing…')
  })

  it('connected, a slow answer is not called a lost connection', async () => {
    await inPublishSheet()
    await until(offered, 'Turn on tips button')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await act(async () => tipsButton()!.click())
    for (let i = 0; i < 20; i++)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5)
      })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(OFFLINE_AFTER_MS * 2)
    })
    expect(text()).not.toContain(PASSKEY_TIPS_WORDS.offline)
    expect(tipsButton()?.textContent).toBe('Preparing…')
  })
})

describe('the connection, read from the client', () => {
  it('requests coming and going do not draw the block again: the answer is one boolean', async () => {
    const { TipsStep } = await import('@/components/write/sheets/TipsStep')
    let commits = 0
    await draw(
      createElement(
        Profiler,
        { id: 'tips', onRender: () => commits++ },
        createElement(TipsStep, {
          articleId: 'a1',
          title: 'The shelf',
          path: '/kim/the-shelf',
          onGo: () => {},
        })
      )
    )
    await until(offered, 'Turn on tips button')
    await settle()
    expect(h.onConnection.size).toBeGreaterThan(0)
    const before = commits
    // The client tells its subscribers on every change of its state (each
    // request in flight); the socket stays up throughout.
    await act(async () => {
      for (let i = 0; i < 50; i++) setConnected(true)
    })
    await settle()
    expect(commits).toBe(before)
    // The socket going down is one change, drawn once.
    await act(async () => setConnected(false))
    expect(commits).toBe(before + 1)
  })
})
