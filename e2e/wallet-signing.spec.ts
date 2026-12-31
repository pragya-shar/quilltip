import {
  Keypair,
  TransactionBuilder,
  type Transaction,
} from '@stellar/stellar-sdk'
import { test, expect, type Page } from './helpers/consoleGuard'
import {
  installVarialEmulator,
  type VarialMode,
} from './helpers/varialEmulator'
import {
  installWalletEmulator,
  type EmulatedWallet,
  type EmulatorMode,
} from './helpers/walletEmulators'
import { serveXbullWeb } from './helpers/xbullWeb'

/**
 * Emulated wallets only. A green run is no proof with a real xBull, Rabet,
 * Hana, Scopuly, D'CENT, Varial or phone wallet.
 *
 * What each wallet signs for Quilltip, asked by the two live services: a tip
 * paid from the wallet, and the proof that the wallet is the reader's. The
 * real wallet runtime and Wallets Kit modules run against stand-ins for each
 * wallet, on a page with one button for each (`?view=signing`,
 * e2e/fixtures/wallet/SigningButtons.tsx). Nothing reaches a network.
 *
 *   bun e2e/fixtures/wallet/server.mjs
 *   WALLET_FIXTURES=1 QUILLTIP_E2E_FIXTURES=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:4177 bunx playwright test e2e/wallet-signing.spec.ts
 */
test.skip(
  process.env.WALLET_FIXTURES !== '1',
  'Start e2e/fixtures/wallet/server.mjs and set WALLET_FIXTURES=1.'
)

const TESTNET = 'Test SDF Network ; September 2015'
const OTHER_NETWORK =
  'Your wallet is on another network. Switch it to Testnet, then try again. Nothing was sent.'
const NO_ANSWER =
  'Your wallet did not answer. Open it, then try again. Nothing was sent.'

type Log = {
  prepared: number
  signedXdr: string | null
  proofs: string[]
  ended: string[]
}
/** What reached the stand-ins for the server and the network. */
const log = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __walletFixture: Log }).__walletFixture
  )
const address = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __fixtureWallet: { address: string } })
        .__fixtureWallet.address
  )
const said = (page: Page) =>
  page.getByRole('region', { name: 'Signing' }).getByRole('status')
const pay = (page: Page) =>
  page.getByRole('button', { name: 'Sign a payment' }).click()
const prove = (page: Page) =>
  page.getByRole('button', { name: 'Sign a proof' }).click()

async function connect(page: Page, wallet: RegExp) {
  await page.getByRole('button', { name: 'Connect Wallet' }).click()
  await page
    .getByRole('dialog', { name: 'Choose a wallet' })
    .getByRole('button', { name: wallet })
    .click()
  await expect(
    page.getByRole('button', { name: 'Open wallet menu' })
  ).toBeVisible()
}

/** One prepared tip, signed once by the connected wallet: a contract call
 * from its address, for testnet. */
async function paidOnce(page: Page) {
  await expect.poll(async () => (await log(page)).signedXdr).toBeTruthy()
  await expect(said(page)).toHaveText('sent')
  const { prepared, signedXdr, ended } = await log(page)
  expect({ prepared, ended }).toEqual({ prepared: 1, ended: [] })
  const signed = TransactionBuilder.fromXDR(signedXdr!, TESTNET) as Transaction
  const payer = await address(page)
  expect(signed.source).toBe(payer)
  expect(signed.operations.map((op) => op.type)).toEqual(['invokeHostFunction'])
  expect(signed.signatures).toHaveLength(1)
  expect(
    Keypair.fromPublicKey(payer).verify(
      signed.hash(),
      signed.signatures[0]!.signature
    )
  ).toBe(true)
}

/** Nothing left for the network, and the server was told that it ended. */
async function stopped(page: Page, words: string) {
  await expect(said(page)).toHaveText(words)
  expect(await log(page)).toEqual({
    prepared: 1,
    signedXdr: null,
    proofs: [],
    ended: ['wallet_rejected'],
  })
}

async function proved(page: Page, kind: 'message' | 'transaction') {
  await expect(said(page)).toHaveText(`proved ${await address(page)}`)
  expect((await log(page)).proofs).toEqual([kind])
}

async function notProved(page: Page) {
  await expect(said(page)).toHaveText('cancelled')
  expect((await log(page)).proofs).toEqual([])
}

const EXTENSIONS: {
  wallet: EmulatedWallet
  name: string
  proof: 'message' | 'transaction'
  /** It reports its network, so a wrong one is refused when it connects. */
  reportsNetwork: boolean
}[] = [
  { wallet: 'xbull', name: 'xBull', proof: 'message', reportsNetwork: false },
  {
    wallet: 'rabet',
    name: 'Rabet',
    proof: 'transaction',
    reportsNetwork: false,
  },
  { wallet: 'hana', name: 'Hana', proof: 'message', reportsNetwork: false },
  {
    wallet: 'scopuly',
    name: 'Scopuly',
    proof: 'message',
    reportsNetwork: true,
  },
  { wallet: 'dcent', name: "D'CENT", proof: 'message', reportsNetwork: true },
]

for (const { wallet, name, proof, reportsNetwork } of EXTENSIONS)
  test.describe(name, () => {
    const open = async (page: Page, mode: EmulatorMode) => {
      await page.addInitScript(installWalletEmulator, { wallet, mode })
      await page.goto('/?view=signing')
      await connect(page, new RegExp(`^${name}`))
    }

    test('signs one payment, for testnet', async ({ page }) => {
      await open(page, 'connected')
      await pay(page)
      await paidOnce(page)
      const asked = await page.evaluate(() =>
        (
          window as unknown as {
            __walletRequests: { method: string; network?: string }[]
          }
        ).__walletRequests.filter((r) => /sign/i.test(r.method))
      )
      expect(asked).toHaveLength(1)
      // Rabet takes a network name; the others take the passphrase.
      expect([TESTNET, 'testnet']).toContain(asked[0]!.network)
    })

    test('a payment refused in the wallet', async ({ page }) => {
      await open(page, 'reject')
      await pay(page)
      await stopped(page, 'cancelled')
    })

    if (!reportsNetwork)
      test('a payment signed for another network is not sent', async ({
        page,
      }) => {
        await open(page, 'wrong-network')
        await pay(page)
        await stopped(page, OTHER_NETWORK)
      })

    test(`proves its address with a signed ${proof}`, async ({ page }) => {
      await open(page, 'connected')
      await prove(page)
      await proved(page, proof)
    })

    test('a proof refused in the wallet', async ({ page }) => {
      await open(page, 'reject')
      await prove(page)
      await notProved(page)
    })
  })

test.describe('Varial', () => {
  const open = async (page: Page, mode: VarialMode) => {
    await page.addInitScript(installVarialEmulator, { mode, address: '' })
    await page.goto('/?view=signing')
    await connect(page, /^Varial/)
  }

  test('signs one payment, for testnet', async ({ page }) => {
    await open(page, 'connected')
    await pay(page)
    await paidOnce(page)
    const asked = await page.evaluate(() =>
      (
        window as unknown as {
          __varialRequests: { type: string; networkPassphrase?: string }[]
        }
      ).__varialRequests.filter((r) => r.type === 'SUBMIT_TRANSACTION')
    )
    expect(asked.map((r) => r.networkPassphrase)).toEqual([TESTNET])
  })

  test('a payment refused in the wallet', async ({ page }) => {
    await open(page, 'reject-sign')
    await pay(page)
    await stopped(page, 'cancelled')
  })

  test('a payment that the wallet never answers', async ({ page }) => {
    await page.clock.install()
    await open(page, 'timeout-sign')
    await pay(page)
    await expect(said(page)).toHaveText('asking the wallet')
    await page.clock.fastForward(121_000)
    await stopped(page, NO_ANSWER)
  })

  test('proves its address with a signed message', async ({ page }) => {
    await open(page, 'connected')
    await prove(page)
    await proved(page, 'message')
  })

  test('proves its address with a transaction where it signs no message', async ({
    page,
  }) => {
    await open(page, 'no-message-signing')
    await prove(page)
    await proved(page, 'transaction')
  })

  test('a proof refused in the wallet', async ({ page }) => {
    await open(page, 'reject-sign')
    await prove(page)
    await notProved(page)
  })
})

test.describe('xBull in its own window', () => {
  const secret = Keypair.random().secret()
  const open = async (page: Page, mode: 'approve' | 'wrong-network') => {
    await serveXbullWeb(page.context(), secret, mode)
    await page.goto(`/?view=signing&secret=${secret}`)
    await connect(page, /^xBull/)
  }

  test('signs one payment, for testnet', async ({ page }) => {
    await open(page, 'approve')
    let windows = 0
    page.on('popup', () => (windows += 1))
    await pay(page)
    await paidOnce(page)
    // Each request of this wallet opens a window: it was asked once.
    expect(windows).toBe(1)
  })

  test('a payment signed for another network is not sent', async ({ page }) => {
    await open(page, 'wrong-network')
    await pay(page)
    await stopped(page, OTHER_NETWORK)
  })

  test('proves its address with a signed message', async ({ page }) => {
    await open(page, 'approve')
    await prove(page)
    await proved(page, 'message')
  })
})

test.describe('a wallet on a phone', () => {
  const phone = (page: Page, method: string, arg?: unknown) =>
    page.evaluate(
      ([name, value]) =>
        (
          window as unknown as {
            __wcFake: Record<string, (arg?: unknown) => void>
          }
        ).__wcFake[name as string]!(value),
      [method, arg] as const
    )
  const open = async (page: Page, approval?: { methods: string[] }) => {
    await page.goto('/?wc=1&view=signing')
    await page.getByRole('button', { name: 'Connect Wallet' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
    await picker.getByRole('button', { name: /^Mobile wallet/ }).click()
    await expect(
      picker.getByRole('heading', { name: 'Connect a mobile wallet' })
    ).toBeFocused()
    await phone(page, 'approve', approval)
    await expect(
      page.getByRole('button', { name: 'Open wallet menu' })
    ).toBeVisible()
  }

  test('signs one payment, for testnet', async ({ page }) => {
    await open(page)
    await pay(page)
    await paidOnce(page)
    expect(
      await page.evaluate(
        () =>
          (
            window as unknown as {
              __wcFake: { state: { requests: unknown[] } }
            }
          ).__wcFake.state.requests
      )
    ).toEqual([{ method: 'stellar_signXDR', chainId: 'stellar:testnet' }])
  })

  for (const [answer, words] of [
    ['reject', 'cancelled'],
    ['mainnet', OTHER_NETWORK],
    ['switch', OTHER_NETWORK],
  ] as const)
    test(`a payment that the phone answers with "${answer}"`, async ({
      page,
    }) => {
      await open(page)
      await phone(page, 'setSignMode', answer)
      await pay(page)
      await stopped(page, words)
    })

  test('proves its address with a signed message', async ({ page }) => {
    await open(page)
    await prove(page)
    await proved(page, 'message')
  })

  test('proves its address with a transaction where it signs no message', async ({
    page,
  }) => {
    await open(page, { methods: ['stellar_signXDR'] })
    await prove(page)
    await proved(page, 'transaction')
  })
})
