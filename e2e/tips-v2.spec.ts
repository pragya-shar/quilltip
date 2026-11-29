import { test, expect, type Locator, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import {
  Networks,
  TransactionBuilder,
  type Transaction,
} from '@stellar/stellar-sdk'
import {
  installVarialEmulator,
  type VarialMode,
} from './helpers/varialEmulator'
import { SEND_TIP, sendBasket } from './helpers/sendButton'
import {
  ESTIMATE,
  TESTNET_LABEL_DETAIL,
  quoteCopy,
} from '../lib/copy/payment-states'
import {
  expectNoticeAnnounced,
  expectNoticeQuiet,
  expectNoticeTookFocus,
} from './helpers/noticeFocus'
import {
  expectEscapeReturnsTo,
  expectFocusWraps,
  expectOpensOnTitle,
} from './helpers/dialogFocus'

/** The estimate's caption as shown: the line also holds unseen sizer copies
    of its other captions (#701). */
const SHOWN_CAPTION = '.pay-amount-caption-line:not([data-sizer])'

/**
 * The v2 article, highlight and basket tip flows in every state: the real
 * tip components, payment kit, runner, call encoder, wallet runtime and
 * Wallets Kit, against an emulated Varial wallet that signs with a throwaway
 * key. The fixture stands in for Convex and Stellar RPC; nothing leaves the
 * page.
 *
 *   bun e2e/fixtures/tips-v2/server.mjs
 *   TIPS_V2_FIXTURES=1 PLAYWRIGHT_BASE_URL=http://127.0.0.1:4179 bunx playwright test e2e/tips-v2.spec.ts
 *
 * Set TIPS_V2_SCREENSHOTS=<dir> to also save each state at 375, 768 and
 * 1440 px.
 */
test.skip(
  process.env.TIPS_V2_FIXTURES !== '1',
  'Start e2e/fixtures/tips-v2/server.mjs and set TIPS_V2_FIXTURES=1.'
)

const SHOTS = process.env.TIPS_V2_SCREENSHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const WIDTHS = SHOTS ? ([375, 768, 1440] as const) : ([375, 1440] as const)
const UNUSED = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI'

type FixtureLog = {
  prepared: Array<{ name: string; args: Record<string, unknown> }>
  submitted: Array<{ submissionId: string; txHash: string }>
  failed: Array<{ submissionId: string; reason: string; detail?: string }>
  signed: string[]
  sent: string[]
}

const log = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tipsV2: FixtureLog }).__tipsV2)

async function open(
  page: Page,
  query = '',
  mode: VarialMode = 'connected'
): Promise<string[]> {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(installVarialEmulator, { mode, address: UNUSED })
  await page.goto(`/?${query}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  return errors
}

/**
 * The key that moves focus to the next button or link. Safari's Tab, with
 * default settings, reaches only text fields and a few other controls;
 * Option+Tab reaches buttons and links too.
 */
const nextKey = (browserName: string) =>
  browserName === 'webkit' ? 'Alt+Tab' : 'Tab'

const tipDialog = (page: Page) =>
  page.getByRole('dialog', { name: /Tip this (article|passage)/ })

async function openArticleTip(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Tip article' }).click()
  const dialog = tipDialog(page)
  await expect(dialog).toBeVisible()
  return dialog
}

async function chooseVarial(page: Page) {
  const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
  await picker.getByRole('button', { name: /^Varial/ }).click()
  await expect(picker).toBeHidden()
}

/** Connects the emulated wallet through the gate, when the gate asks. */
async function connect(scope: Locator) {
  const page = scope.page()
  await scope.getByRole('button', { name: 'Connect wallet' }).click()
  await chooseVarial(page)
}

async function sendTip(page: Page, scope: Locator = tipDialog(page)) {
  await connect(scope)
  await scope.getByRole('button', { name: SEND_TIP }).click()
}

async function overflow(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth
  )
}

async function axe(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    // The emulated wallet picker is the Wallets Kit's, owned elsewhere.
    .exclude('stellar-wallets-modal')
    .analyze()
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
  )
}

async function shot(page: Page, id: string, width: number) {
  if (!SHOTS) return
  await page.screenshot({
    path: path.join(SHOTS, `${id}-${width}.png`),
    fullPage: false,
    animations: 'disabled',
  })
}

/**
 * Text the reader sees. The payment kit repeats each notice and result as
 * "title. detail" in a visually hidden live region, filled a moment later,
 * so a plain text query matches one element or two depending on timing.
 */
const seen = (scope: Locator, text: string | RegExp) =>
  scope.getByText(text).and(scope.page().locator(':not(.sr-only)'))

/** A refusal: the panel the reader sees, read once through its focused title. */
async function expectRefusal(scope: Locator, title: string, detail: string) {
  const notice = scope.locator('.pay-notice[data-state="refused"]')
  const panel = notice.locator('.pay-panel')
  const heading = panel.locator('.pay-panel-title')
  await expect(heading).toHaveText(title)
  await expect(heading).toBeVisible()
  const note = panel.locator('.pay-panel-detail')
  await expect(note).toHaveText(detail)
  await expect(note).toBeVisible()
  // A visually hidden detail (1 px, clipped) also counts as visible.
  expect((await note.boundingBox())!.height).toBeGreaterThan(8)
  // The refusal replaced the progress that had focus, so its title takes
  // focus and reads the notice, described by its detail; the live region
  // stays empty, so it is read once (#610).
  await expect(heading).toBeFocused()
  await expect(heading).toHaveAccessibleDescription(detail)
  await scope.page().waitForTimeout(400)
  await expect(notice.getByRole('status')).toHaveText('')
}

/**
 * Every visible amount and transaction link in the dialog carries the label.
 * The check reads the kit's label itself: other copy also says "Stellar
 * testnet", and a visually hidden label (1 px, clipped) still counts as
 * visible.
 */
async function expectTestnetLabel(scope: Locator) {
  const label = scope
    .locator('.pay-network-name')
    .filter({ visible: true })
    .first()
  await expect(label).toHaveText('Stellar testnet')
  expect((await label.boundingBox())!.height).toBeGreaterThan(8)
}

type State = {
  id: string
  query?: string
  mode?: VarialMode
  run: (page: Page) => Promise<Locator>
  check: (scope: Locator, page: Page) => Promise<void>
}

const STATES: State[] = [
  {
    id: 'form',
    run: openArticleTip,
    check: async (dialog) => {
      await expect(
        dialog.getByRole('button', { name: '$1', exact: true })
      ).toHaveAttribute('aria-pressed', 'true')
      await expect(dialog.getByText('About 4 XLM')).toBeVisible()
      // The button and the quote write the amount the same way (#676).
      await expect(dialog.getByText(quoteCopy('$1'))).toBeVisible()
      await expect(dialog.locator(SHOWN_CAPTION)).toContainText(
        ESTIMATE.caption
      )
      // With an amount chosen, the label keeps its detail (#670).
      await expect(
        dialog.locator(SHOWN_CAPTION).getByText(TESTNET_LABEL_DETAIL)
      ).toBeVisible()
      await expectTestnetLabel(dialog)
      await expect(
        dialog.locator('.pay-panel-title', { hasText: 'Connect your wallet' })
      ).toBeVisible()
    },
  },
  {
    id: 'signed-out',
    query: 'auth=out',
    run: openArticleTip,
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', { hasText: 'Sign in to continue' })
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Add to tip basket' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'no-wallet',
    mode: 'missing',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await dialog.getByRole('button', { name: 'Connect wallet' }).click()
      return dialog
    },
    check: async (dialog, page) => {
      // With no extension, the picker offers the web wallets and the
      // install links (#532); the tip dialog waits behind it.
      const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
      await expect(
        picker.getByRole('region', { name: 'No install needed' })
      ).toBeVisible()
      await expect(picker.getByRole('button', { name: /^xBull/ })).toBeVisible()
      await expect(
        picker.getByRole('link', { name: /Get Varial/ })
      ).toBeVisible()
      await expect(dialog).toHaveAttribute('data-state', 'open')
    },
  },
  {
    id: 'locked',
    mode: 'locked',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await connect(dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', { hasText: 'Your wallet is locked' })
      ).toBeVisible()
    },
  },
  {
    id: 'wrong-network',
    mode: 'wrong-network',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await connect(dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', {
          hasText: 'Switch your wallet to Testnet',
        })
      ).toBeVisible()
      await expect(
        dialog.locator('.pay-panel').getByText(/Switch it to Testnet/)
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Check again' })
      ).toBeVisible()
    },
  },
  {
    id: 'unverified',
    query: 'link=unverified',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await connect(dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.locator('.pay-panel-title', {
          hasText: 'Confirm this wallet is yours',
        })
      ).toBeVisible()
      await dialog.getByRole('button', { name: 'Confirm wallet' }).click()
      await expect(dialog.getByRole('button', { name: SEND_TIP })).toBeFocused()
      expect((await log(page)).prepared).toEqual([])
    },
  },
  {
    id: 'insufficient-balance',
    query: 'sim=balance',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.locator('.pay-panel-title', {
          hasText: 'Not enough XLM in your wallet',
        })
      ).toBeVisible()
      await expect(
        dialog.locator('.pay-panel').getByText(/Your wallet can spend 2 XLM/)
      ).toBeVisible()
      await expectTestnetLabel(dialog)
      expect((await log(page)).failed).toEqual([
        expect.objectContaining({
          reason: 'simulation_failed',
          detail: 'BalanceError',
        }),
      ])
      // The form stays, so the reader can choose less.
      await expect(
        dialog.getByRole('button', { name: '$2', exact: true })
      ).toBeVisible()
    },
  },
  {
    id: 'below-minimum',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await dialog.getByLabel('Other amount').fill('0.01')
      await dialog.getByRole('button', { name: 'Add to tip basket' }).click()
      return dialog
    },
    check: async (dialog, page) => {
      const input = dialog.getByLabel('Other amount')
      await expect(input).toHaveAttribute('aria-invalid', 'true')
      // Wait until the field points at its error and its hint, then check
      // the note it points at, which is the one the reader sees and hears.
      await expect(input).toHaveAttribute('aria-describedby', /^\S+ \S+$/)
      const [noteId, hintId] = (await input.getAttribute(
        'aria-describedby'
      ))!.split(' ')
      const note = dialog.locator(`[id="${noteId}"]`)
      await expect(note).toHaveText('The smallest tip right now is $0.03.')
      await expect(note).toBeVisible()
      // A visually hidden note (1 px, clipped) also counts as visible.
      expect((await note.boundingBox())!.height).toBeGreaterThan(8)
      await expect(dialog.locator(`[id="${hintId}"]`)).toContainText(
        'From $0.03 to'
      )
      await expect(input).toBeFocused()
      expect((await log(page)).prepared).toEqual([])
    },
  },
  {
    id: 'below-minimum-server',
    query: 'prepare=below',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expectRefusal(
        dialog,
        'This tip is below the minimum',
        'The smallest tip right now is $0.03. Choose a larger amount. Nothing was paid.'
      )
    },
  },
  {
    id: 'price-unavailable',
    query: 'article=price',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await connect(dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.locator('.pay-panel-title', {
          hasText: 'No XLM price right now',
        })
      ).toBeVisible()
      const send = dialog.getByRole('button', { name: SEND_TIP })
      await expect(send).toHaveAttribute('aria-disabled', 'true')
      await send.click({ force: true })
      expect((await log(page)).prepared).toEqual([])
    },
  },
  {
    id: 'rate-limited',
    query: 'prepare=rate',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expectRefusal(
        dialog,
        'Too many tips in a short time',
        'Wait 42 seconds, then try again. Nothing was paid.'
      )
    },
  },
  {
    id: 'not-registered',
    query: 'article=unregistered',
    run: async (page) => page.locator('.reader-support'),
    check: async (scope) => {
      await expect(
        scope.getByText('Tips aren’t on for this article yet.')
      ).toBeVisible()
      await expect(
        scope.getByRole('button', { name: 'Tip article' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'registration-pending',
    query: 'article=pending',
    run: async (page) => page.locator('.reader-support'),
    check: async (scope) => {
      await expect(
        scope.getByText('Tips for this article turn on in a moment.')
      ).toBeVisible()
    },
  },
  {
    id: 'writer-without-payout-address',
    query: 'article=payout',
    run: async (page) => page.locator('.reader-support'),
    check: async (scope) => {
      await expect(
        scope.getByText(
          'Tips are paused while the writer updates their wallet.'
        )
      ).toBeVisible()
    },
  },
  {
    id: 'v1-tips-paused',
    query: 'article=v1-paused',
    run: async (page) => page.locator('main'),
    check: async (scope) => {
      // No flow can take a tip (`paused`): a note replaces both tip
      // buttons, and no basket appears.
      await expect(
        scope
          .locator('.reader-support')
          .getByText(
            'Tips are paused for a short time while payments are updated.'
          )
      ).toBeVisible()
      await expect(
        scope.getByText(
          'Tips are paused for a short time while payments are updated.'
        )
      ).toHaveCount(2)
      await expect(
        scope.getByRole('button', { name: /Tip (article|passage)/ })
      ).toHaveCount(0)
      await expect(
        scope.page().getByRole('button', { name: /Tip basket/ })
      ).toHaveCount(0)
    },
  },
  {
    id: 'own-article',
    query: 'article=own',
    run: async (page) => page.locator('main'),
    check: async (scope) => {
      await expect(
        scope.getByRole('button', { name: 'Tip article' })
      ).toHaveCount(0)
      await expect(
        scope.getByRole('button', { name: 'Tip passage' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'paused',
    query: 'article=paused',
    run: openArticleTip,
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', { hasText: 'Payments are paused' })
      ).toBeVisible()
      await expect(dialog.getByRole('button', { name: SEND_TIP })).toHaveCount(
        0
      )
    },
  },
  {
    id: 'paused-on-chain',
    query: 'sim=paused',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', { hasText: 'Payments are paused' })
      ).toBeVisible()
    },
  },
  {
    id: 'v2-disabled',
    query: 'v2=off',
    run: async (page) => page.locator('main'),
    check: async (scope) => {
      // Payments v2 off (`disabled`): the paused note in place of both tip
      // buttons; no basket.
      await expect(
        scope.getByText(
          'Tips are paused for a short time while payments are updated.'
        )
      ).toHaveCount(2)
      await expect(
        scope.getByRole('button', { name: /Tip (article|passage)/ })
      ).toHaveCount(0)
      await expect(
        scope.page().getByRole('button', { name: /Tip basket/ })
      ).toHaveCount(0)
    },
  },
  {
    id: 'v2-disabled-at-prepare',
    query: 'prepare=v2off',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', {
          hasText: 'Tips on Stellar testnet are not on here',
        })
      ).toBeVisible()
    },
  },
  {
    id: 'pending-prepare',
    query: 'sim=slow',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-progress-sentence', {
          hasText: 'Checking the details…',
        })
      ).toBeVisible()
      await expect(
        dialog.getByRole('listitem').filter({ hasText: 'Prepare' })
      ).toHaveAttribute('aria-current', 'step')
    },
  },
  {
    id: 'pending-wallet',
    mode: 'timeout-sign',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-progress-sentence', {
          hasText:
            'Approve the request in your wallet. It shows the network fee.',
        })
      ).toBeVisible()
      await expect(
        dialog.getByText('Don’t see the request? Open your wallet extension.')
      ).toBeVisible()
      await expect(dialog).toHaveAttribute('aria-busy', 'true')
      // A wallet step is running: neither Escape nor a click outside closes
      // the dialog. Each check waits past the close animation (200 ms).
      const page = dialog.page()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(500)
      await expect(dialog).toHaveAttribute('data-state', 'open')
      await page.mouse.click(4, 4)
      await page.waitForTimeout(500)
      await expect(dialog).toHaveAttribute('data-state', 'open')
    },
  },
  {
    id: 'pending-send',
    query: 'send=slow',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-progress-sentence', { hasText: 'Sending…' })
      ).toBeVisible()
    },
  },
  {
    id: 'pending-checking',
    query: 'result=never',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.locator('.pay-progress-sentence', {
          hasText: /Waiting for confirmation\. You can close this/,
        })
      ).toBeVisible()
      await expect(
        dialog.getByRole('link', { name: /View the transaction/ })
      ).toBeVisible()
      await expectTestnetLabel(dialog)
      const entry = await log(page)
      expect(entry.submitted).toHaveLength(1)
      expect(entry.submitted[0]!.txHash).toBe(entry.sent[0])
    },
  },
  {
    id: 'declined',
    mode: 'reject-sign',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.getByRole('heading', { name: 'Request declined in your wallet' })
      ).toBeVisible()
      await expect(seen(dialog, 'Nothing was signed or sent.')).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toBeVisible()
      expect((await log(page)).failed).toEqual([
        expect.objectContaining({
          reason: 'wallet_rejected',
          detail: 'rejected',
        }),
      ])
    },
  },
  {
    id: 'send-error',
    query: 'send=error',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.getByRole('heading', { name: 'Not sent' })
      ).toBeVisible()
      await expect(
        dialog.locator('.pay-panel').getByText(/Nothing was (paid|sent)\./)
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toBeVisible()
      expect((await log(page)).failed[0]).toMatchObject({
        reason: 'send_error',
      })
    },
  },
  {
    id: 'network-busy',
    query: 'send=busy',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-panel-title', {
          hasText: 'Stellar testnet is busy',
        })
      ).toBeVisible({ timeout: 20_000 })
    },
  },
  {
    id: 'expired',
    query: 'result=expired',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.getByRole('heading', { name: 'This request timed out' })
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toBeVisible()
    },
  },
  {
    id: 'confirmed',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog, page) => {
      const title = dialog.getByRole('heading', { name: 'Tip confirmed' })
      await expect(title).toBeVisible()
      await expect(title).toBeFocused()
      // 97.5% of 4 XLM, from the chain values, to the author.
      await expect(dialog.getByText('3.9 XLM to Ada Lovelace')).toBeVisible()
      await expectTestnetLabel(dialog)
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
      const entry = await log(page)
      expect(entry.prepared.map((p) => p.name)).toEqual([
        'tipsV2.prepareDirectTip',
      ])
      expect(entry.signed).toHaveLength(1)
      const tx = TransactionBuilder.fromXDR(
        entry.signed[0]!,
        Networks.TESTNET
      ) as Transaction
      const fn = (
        tx.operations[0] as unknown as {
          func: { invokeContract: { functionName: { toString(): string } } }
        }
      ).func.invokeContract.functionName.toString()
      expect(fn).toBe('tip')
      expect(tx.timeBounds?.minTime).toBe('0')
    },
  },
  {
    id: 'sent-to-registered-author',
    query: 'result=author',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.getByRole('heading', {
          name: 'Tip sent to the article’s registered payout address',
        })
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'under-review',
    query: 'result=review',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.getByRole('heading', { name: 'Sent, but under review' })
      ).toBeVisible()
      await expect(dialog.getByText(/Reference/)).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'under-review-after-failure',
    query: 'result=late-event',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog) => {
      // The server flagged a FAILED record: money may have moved.
      await expect(
        dialog.getByRole('heading', { name: 'Sent, but under review' })
      ).toBeVisible()
      await expect(dialog.getByText(/Nothing was paid/)).toHaveCount(0)
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'reload-prepared',
    query: 'reload=prepared',
    run: async (page) => {
      await expect(
        page.getByText('Your last tip is being checked.')
      ).toBeVisible()
      await page.getByRole('button', { name: 'View your last tip' }).click()
      return tipDialog(page)
    },
    check: async (dialog) => {
      await expect(
        dialog.getByText(/Checking whether this payment went through/)
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'reload-sent',
    query: 'reload=prepared-hash',
    run: async (page) => {
      await page.getByRole('button', { name: 'View your last tip' }).click()
      return tipDialog(page)
    },
    check: async (dialog, page) => {
      await expect(
        dialog.getByRole('heading', { name: 'Tip confirmed' })
      ).toBeVisible()
      // The stored hash was recorded again; nothing was signed again.
      const entry = await log(page)
      expect(entry.submitted).toEqual([
        { submissionId: 'sub-reload', txHash: 'b8'.repeat(32) },
      ])
      expect(entry.signed).toEqual([])
    },
  },
  {
    id: 'reload-checking',
    query: 'reload=submitted',
    run: async (page) => {
      await page.getByRole('button', { name: 'View your last tip' }).click()
      return tipDialog(page)
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-progress-sentence', {
          hasText: /Waiting for confirmation/,
        })
      ).toBeVisible()
    },
  },
  {
    id: 'pending-slow',
    query: 'reload=slow',
    run: async (page) => {
      await page.getByRole('button', { name: 'View your last tip' }).click()
      return tipDialog(page)
    },
    check: async (dialog) => {
      await expect(
        dialog.locator('.pay-progress-sentence', { hasText: /Still checking/ })
      ).toBeVisible()
      await expect(
        seen(dialog, /cannot be charged twice/).first()
      ).toBeVisible()
      await expect(
        dialog.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
    },
  },
  {
    id: 'highlight-confirmed',
    run: async (page) => {
      await page.getByRole('button', { name: 'Tip passage' }).click()
      const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
      await sendTip(page, dialog)
      return dialog
    },
    check: async (dialog, page) => {
      await expect(
        dialog.getByRole('heading', { name: 'Highlight tip confirmed' })
      ).toBeVisible()
      const entry = await log(page)
      expect(entry.prepared[0]!.name).toBe('tipsV2.prepareHighlightTip')
      expect(entry.prepared[0]!.args.highlight).toMatchObject({
        text: 'The quick brown fox jumps over the lazy dog',
      })
    },
  },
  {
    id: 'basket-review',
    query: 'basket=2',
    run: async (page) => {
      await page.getByRole('button', { name: /Tip basket/ }).click()
      return page.getByRole('dialog', { name: 'Tip basket' })
    },
    check: async (sheet) => {
      await expect(sheet.getByRole('list', { name: 'Tips' })).toBeVisible()
      await expect(
        sheet.getByText('2 of 10 tips · 8 of 24 transfers')
      ).toBeVisible()
      await expect(sheet.getByText(/^About/).first()).toBeVisible()
      await expectTestnetLabel(sheet)
    },
  },
  {
    id: 'basket-confirmed',
    query: 'basket=2',
    run: async (page) => {
      await page.getByRole('button', { name: /Tip basket/ }).click()
      const sheet = page.getByRole('dialog', { name: 'Tip basket' })
      await connect(sheet)
      await sheet.getByRole('button', { name: sendBasket(2) }).click()
      return sheet
    },
    check: async (sheet, page) => {
      await expect(
        sheet.getByRole('heading', { name: /Tips confirmed/ })
      ).toBeVisible()
      // $1.00 + $1.25 at $0.25 is 9 XLM gross. The fee is
      // floor(90,000,000 × 250 / 10,000) stroops: 0.225 XLM, so the writers
      // get 8.775 XLM. Both figures come from the chain totals.
      const line = (label: string) =>
        sheet.locator('.pay-amount-breakdown > div', {
          has: page.getByText(label, { exact: true }),
        })
      await expect(line('To the writers')).toContainText('8.775')
      await expect(line('Platform fee')).toContainText('0.225')
      await expectTestnetLabel(sheet)
    },
  },
  {
    id: 'basket-confirmed-one-in-review',
    query: 'basket=3&result=batch-review',
    run: async (page) => {
      await page.getByRole('button', { name: /Tip basket/ }).click()
      const sheet = page.getByRole('dialog', { name: 'Tip basket' })
      await connect(sheet)
      await sheet.getByRole('button', { name: sendBasket(3) }).click()
      return sheet
    },
    check: async (sheet, page) => {
      await expect(
        sheet.getByRole('heading', { name: 'Sent, but under review' })
      ).toBeVisible()
      const rows = sheet.getByRole('list', { name: 'Tips in this payment' })
      await expect(rows.getByText('Confirmed', { exact: true })).toHaveCount(2)
      await expect(rows.getByText('Under review', { exact: true })).toHaveCount(
        1
      )
      await expect(
        sheet.getByRole('button', { name: 'Try again' })
      ).toHaveCount(0)
      const entry = await log(page)
      expect(entry.prepared[0]!.name).toBe('tipsV2.prepareBatch')
      expect(entry.signed).toHaveLength(1)
    },
  },
  {
    id: 'basket-item-unavailable',
    query: 'basket=3&prepare=item',
    run: async (page) => {
      await page.getByRole('button', { name: /Tip basket/ }).click()
      const sheet = page.getByRole('dialog', { name: 'Tip basket' })
      await connect(sheet)
      await sheet.getByRole('button', { name: sendBasket(3) }).click()
      return sheet
    },
    check: async (sheet) => {
      await expect(
        sheet.locator('.pay-panel-title', {
          hasText: 'An article in your basket can’t take tips right now',
        })
      ).toBeVisible()
      await expect(
        sheet.getByText('Can’t take tips right now', { exact: true })
      ).toHaveCount(1)
      await sheet.getByRole('button', { name: 'Remove it' }).click()
      await expect(
        sheet.getByText('2 of 10 tips', { exact: false })
      ).toBeVisible()
    },
  },
  {
    id: 'basket-full',
    query: 'basket=full',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await dialog.getByRole('button', { name: 'Add to tip basket' }).click()
      return dialog
    },
    check: async (dialog) => {
      await expect(dialog.getByText(/Your basket is full\./)).toBeVisible()
    },
  },
  {
    id: 'basket-no-transfers-left',
    query: 'basket=transfers',
    run: async (page) => {
      const dialog = await openArticleTip(page)
      await dialog.getByRole('button', { name: 'Add to tip basket' }).click()
      return dialog
    },
    check: async (dialog) => {
      await expect(
        dialog.getByText(/It needs 2 transfers and 0 are left of 24/)
      ).toBeVisible()
    },
  },
]

for (const width of WIDTHS) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })
    for (const state of STATES) {
      test(state.id, async ({ page }) => {
        const errors = await open(page, state.query, state.mode)
        const scope = await state.run(page)
        await state.check(scope, page)
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        expect(await axe(page)).toEqual([])
        await shot(page, state.id, width)
        expect(errors).toEqual([])
      })
    }
  })
}

test.describe('keyboard, focus and announcements', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('a tip runs from the keyboard alone', async ({ page, browserName }) => {
    const next = nextKey(browserName)
    await open(page)
    const trigger = page.getByRole('button', { name: 'Tip article' })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const dialog = tipDialog(page)
    await expect(dialog).toBeVisible()
    // Choose $2 with Tab and Space. The dialog opens on its title.
    const two = dialog.getByRole('button', { name: '$2', exact: true })
    await expect(two).toBeVisible()
    await expectOpensOnTitle(dialog)
    for (
      let i = 0;
      i < 8 && !(await two.evaluate((el) => el === document.activeElement));
      i++
    ) {
      await page.keyboard.press(next)
    }
    await page.keyboard.press('Space')
    await expect(two).toHaveAttribute('aria-pressed', 'true')
    // Connect through the gate and the wallet picker.
    const connectButton = dialog.getByRole('button', { name: 'Connect wallet' })
    await connectButton.focus()
    await page.keyboard.press('Enter')
    const varial = page
      .getByRole('dialog', { name: 'Choose a wallet' })
      .getByRole('button', { name: /^Varial/ })
    // The picker opens on the first wallet the reader can use.
    await expect(varial).toBeFocused()
    for (
      let i = 0;
      i < 8 && !(await varial.evaluate((el) => el === document.activeElement));
      i++
    ) {
      await page.keyboard.press(next)
    }
    await page.keyboard.press('Enter')
    // The gate hands focus to the action it was guarding.
    const send = dialog.getByRole('button', { name: SEND_TIP })
    await expect(send).toBeFocused()
    await page.keyboard.press('Enter')
    const result = dialog.getByRole('heading', { name: 'Tip confirmed' })
    await expect(result).toBeFocused()
    // The explorer link is reachable by Tab from the result.
    const link = dialog.getByRole('link', { name: /View the transaction/ })
    for (
      let i = 0;
      i < 4 && !(await link.evaluate((el) => el === document.activeElement));
      i++
    ) {
      await page.keyboard.press(next)
    }
    await expect(link).toBeFocused()
    // Done closes the dialog and returns focus to the trigger.
    await dialog.getByRole('button', { name: 'Done' }).focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
  })

  test('the amount field is labelled, validated on submit and linked to its error', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    const input = dialog.getByLabel('Other amount')
    await input.fill('abc')
    await input.press('Enter')
    await expect(input).toHaveAttribute('aria-invalid', 'true')
    const describedBy = await input.getAttribute('aria-describedby')
    const ids = describedBy!.split(' ')
    // The error takes the hint's place, so it states the range too (#658).
    await expect(page.locator(`[id="${ids[0]}"]`)).toHaveText(
      'Enter an amount in dollars, for example 1.50. Tips go from $0.03 to $100.'
    )
    // Fixing it clears the error at once.
    await input.fill('1.50')
    await expect(input).not.toHaveAttribute('aria-invalid', 'true')
    expect(
      await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))
    ).toBeGreaterThanOrEqual(16)
  })

  test('"Added to your tip basket" is announced, and the basket opens', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    const region = dialog.locator('.tip-v2-added[role="status"]')
    await expect(region).toHaveText('')
    await dialog.getByRole('button', { name: 'Add to tip basket' }).click()
    await expect(region).toContainText('Added to your tip basket')
    await dialog.getByRole('button', { name: 'Open basket' }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('list', { name: 'Tips' })).toContainText(
      'On Writing Well, Again'
    )
    // Remove keeps focus in the basket.
    await sheet.getByRole('button', { name: /Remove the tip for/ }).click()
    await expect(sheet.getByText(/Your tip basket is empty/)).toBeVisible()
  })

  test('focus follows the payment; a focused title is not announced twice', async ({
    page,
  }) => {
    await open(page, 'result=never', 'connected')
    const dialog = await openArticleTip(page)
    await sendTip(page, dialog)
    // While it runs, the hidden progress heading holds focus.
    await expect(
      dialog.getByRole('heading', { name: 'Payment progress' })
    ).toBeFocused()
    await expect(
      dialog.locator('.pay-progress-sentence', {
        hasText: /Waiting for confirmation/,
      })
    ).toBeVisible()
  })

  test('a refusal takes focus on its title and is not read twice', async ({
    page,
  }) => {
    await open(page, '', 'reject-sign')
    const dialog = await openArticleTip(page)
    await sendTip(page, dialog)
    const title = dialog.getByRole('heading', {
      name: 'Request declined in your wallet',
    })
    await expect(title).toBeFocused()
    await expect(dialog.locator('.pay-progress [role="alert"]')).toHaveText('')
  })

  test('a control the reader moves to keeps focus when the result arrives', async ({
    page,
  }) => {
    await open(page, 'delay=2500')
    const dialog = await openArticleTip(page)
    await sendTip(page, dialog)
    await expect(
      dialog.getByRole('heading', { name: 'Payment progress' })
    ).toBeFocused()
    const close = dialog.getByRole('button', { name: 'Close' })
    await close.focus()
    await expect(
      dialog.getByRole('heading', { name: 'Tip confirmed' })
    ).toBeVisible()
    await expect(close).toBeFocused()
    // Focus stayed on Close, so the polite region reads the result once.
    await expect(dialog.locator('.pay-progress [role="status"]')).toHaveText(
      /^Tip confirmed\. /
    )
    await expect(dialog.locator('.pay-progress [role="alert"]')).toHaveText('')
  })

  test('the basket button is in the tab order after the tip button', async ({
    page,
    browserName,
  }) => {
    const next = nextKey(browserName)
    await open(page, 'basket=2')
    const trigger = page.getByRole('button', { name: 'Tip article' })
    const basket = page.getByRole('button', { name: 'Tip basket, 2 tips' })
    await expect(basket).toBeVisible()
    await trigger.focus()
    await page.keyboard.press(next)
    await expect(basket).toBeFocused()
    const box = await basket.boundingBox()
    expect(box!.height).toBeGreaterThanOrEqual(44)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog', { name: 'Tip basket' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(basket).toBeFocused()
  })
})

test.describe('dialog focus', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the tip dialog opens on its title, wraps focus and returns it on Escape', async ({
    page,
  }) => {
    await open(page)
    const trigger = page.getByRole('button', { name: 'Tip article' })
    const dialog = await openArticleTip(page)
    await expect(
      dialog.getByRole('button', { name: 'Connect wallet' })
    ).toBeVisible()
    await expectOpensOnTitle(dialog)
    await expectFocusWraps(page, dialog)
    await expectEscapeReturnsTo(page, dialog, trigger)
  })

  test('Tab from the last text control stays in the dialog', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    // In Safari, Tab skips buttons, so after "Note to the writer" it has
    // nowhere left in the dialog and wraps to the start.
    const note = dialog.getByText('Note to the writer (optional)')
    await expect(note).toBeVisible()
    await note.focus()
    for (let i = 0; i < 3; i++) {
      const before = await page.evaluateHandle(() => document.activeElement)
      await page.keyboard.press('Tab')
      await expect
        .poll(() =>
          dialog.evaluate(
            (root, was) =>
              root.contains(document.activeElement) &&
              document.activeElement !== was,
            before
          )
        )
        .toBe(true)
    }
  })

  test('a refusal that arrives while the picker closes keeps its focus', async ({
    page,
  }) => {
    await open(page, 'prepare=rate')
    const dialog = await openArticleTip(page)
    await dialog.getByRole('button', { name: 'Connect wallet' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
    await expect(picker.getByRole('button', { name: /^Varial/ })).toBeFocused()
    // Choose the wallet and send in one step inside the page, so the refusal
    // arrives while the picker is still running its exit animation.
    const pickerOpenAtSend = await picker.evaluate(async (box) => {
      box
        .querySelector<HTMLButtonElement>('button[data-wallet-choice]')!
        .click()
      const send = await new Promise<HTMLButtonElement>((resolve) => {
        const timer = setInterval(() => {
          const button = [...document.querySelectorAll('button')].find((b) =>
            /^Send \$[\d.,]+ tip$/.test(b.textContent?.trim() ?? '')
          )
          if (button) {
            clearInterval(timer)
            resolve(button)
          }
        }, 5)
      })
      const stillThere = box.isConnected
      send.focus()
      send.click()
      return stillThere
    })
    expect(pickerOpenAtSend).toBe(true)
    await expect(
      dialog.locator('.pay-panel-title', {
        hasText: 'Too many tips in a short time',
      })
    ).toBeVisible()
    await expect(picker).toHaveCount(0)
    // The refusal replaces the progress and its title takes focus (#610).
    // The picker's close leaves it there.
    await page.waitForTimeout(400)
    await expect(
      dialog.getByRole('heading', { name: 'Too many tips in a short time' })
    ).toBeFocused()
  })

  test('the passage dialog returns focus to the passage button', async ({
    page,
  }) => {
    await open(page)
    const trigger = page.getByRole('button', { name: 'Tip passage' })
    await trigger.click()
    const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
    await expect(
      dialog.getByRole('button', { name: 'Connect wallet' })
    ).toBeVisible()
    await expectOpensOnTitle(dialog)
    await expectFocusWraps(page, dialog)
    await expectEscapeReturnsTo(page, dialog, trigger)
  })

  test('the basket sheet opens on its title, wraps focus and returns it on Escape', async ({
    page,
  }) => {
    await open(page, 'basket=2')
    const trigger = page.getByRole('button', { name: /Tip basket/ })
    await trigger.click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await expect(
      sheet.getByRole('button', { name: 'Connect wallet' })
    ).toBeVisible()
    await expectOpensOnTitle(sheet)
    await expectFocusWraps(page, sheet)
    await expectEscapeReturnsTo(page, sheet, trigger)
  })

  test('a dialog opened from "View your last tip" returns focus to it', async ({
    page,
  }) => {
    await open(page, 'reload=prepared')
    const opener = page.getByRole('button', { name: 'View your last tip' })
    await opener.click()
    const dialog = tipDialog(page)
    await expect(dialog).toBeVisible()
    await expectOpensOnTitle(dialog)
    await expectEscapeReturnsTo(page, dialog, opener)
  })

  test('the wallet picker opens on the first wallet and returns focus to Connect wallet', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    const connectButton = dialog.getByRole('button', { name: 'Connect wallet' })
    await connectButton.click()
    const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
    await expect(picker.getByRole('button', { name: /^Varial/ })).toBeFocused()
    await expectFocusWraps(page, picker)
    await expectEscapeReturnsTo(page, picker, connectButton)
  })
})

test.describe('send button name', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  /** The dialog's send button, whatever its name says. */
  const sendIn = (scope: Locator) =>
    scope.getByRole('button', { name: /^Send (\$[\d.,]+ tip|tip)$/ })

  test('the tip button names the amount, and none until it is valid', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    // At open the dialog reads its title and description (the writer), as
    // before (#606).
    await expectOpensOnTitle(dialog)
    await expect(dialog).toHaveAccessibleDescription(/For Ada Lovelace/)
    await connect(dialog)
    const send = sendIn(dialog)
    // The amount is in the visible label and the name, not also described.
    await expect(send).toHaveAccessibleName('Send $1 tip')
    await expect(send).toHaveText('Send $1 tip')
    await expect(send).toHaveAccessibleDescription('')
    await expect(send).not.toHaveAttribute('aria-disabled', 'true')
    // No live region on or around it: the name changes quietly.
    expect(await send.evaluate((b) => b.closest('[aria-live]'))).toBeNull()

    await dialog.getByRole('button', { name: '$2', exact: true }).click()
    await expect(send).toHaveAccessibleName('Send $2 tip')
    const field = dialog.getByLabel('Other amount')
    for (const [typed, name, valid] of [
      ['12.5', 'Send $12.50 tip', true],
      ['abc', 'Send tip', false],
      ['0.01', 'Send tip', false],
      ['100', 'Send $100 tip', true],
    ] as const) {
      await field.fill(typed)
      await expect(send).toHaveAccessibleName(name)
      if (valid) {
        await expect(send).not.toHaveAttribute('aria-disabled', 'true')
      } else {
        await expect(send).toHaveAttribute('aria-disabled', 'true')
      }
    }
    // Pressed while not valid, it explains instead of sending.
    await field.fill('abc')
    await send.focus()
    await page.keyboard.press('Enter')
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    expect((await log(page)).prepared).toEqual([])
  })

  test('the passage tip button names the amount', async ({ page }) => {
    await open(page)
    await page.getByRole('button', { name: 'Tip passage' }).click()
    const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
    await connect(dialog)
    await expect(sendIn(dialog)).toHaveAccessibleName('Send $1 tip')
  })

  test('the basket button names its total and count', async ({ page }) => {
    await open(page, 'basket=2')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await connect(sheet)
    const send = sheet.getByRole('button', { name: sendBasket(2) })
    await expect(send).toHaveAccessibleName('Send $2.25 in 2 tips')
    await expect(send).toHaveText('Send $2.25 in 2 tips')
  })

  test('the basket button says "1 tip" for one tip', async ({ page }) => {
    await open(page, 'basket=1')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await connect(sheet)
    const send = sheet.getByRole('button', { name: sendBasket(1) })
    await expect(send).toHaveAccessibleName('Send $1 in 1 tip')
    await expect(send).toHaveText('Send $1 in 1 tip')
  })
})

const RATE_TITLE = 'Too many tips in a short time'
const RATE_HEADING = {
  level: 3,
  description: 'Wait 42 seconds, then try again. Nothing was paid.',
} as const

test.describe('refusal focus', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const how of ['click', 'Enter'] as const) {
    const press = async (page: Page, button: Locator) => {
      await expect(button).toBeVisible()
      if (how === 'click') return button.click()
      await button.focus()
      await page.keyboard.press('Enter')
    }

    test(`a refused tip takes focus on the refusal title (${how})`, async ({
      page,
    }) => {
      await open(page, 'prepare=rate')
      const dialog = await openArticleTip(page)
      await connect(dialog)
      await press(page, dialog.getByRole('button', { name: SEND_TIP }))
      await expectNoticeTookFocus(page, dialog, RATE_TITLE, RATE_HEADING)
    })

    test(`a refused passage tip takes focus on the refusal title (${how})`, async ({
      page,
    }) => {
      await open(page, 'prepare=rate')
      await page.getByRole('button', { name: 'Tip passage' }).click()
      const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
      await connect(dialog)
      await press(page, dialog.getByRole('button', { name: SEND_TIP }))
      await expectNoticeTookFocus(page, dialog, RATE_TITLE, RATE_HEADING)
    })

    test(`a refused basket takes focus on the refusal title (${how})`, async ({
      page,
    }) => {
      await open(page, 'basket=2&prepare=rate')
      await page.getByRole('button', { name: /Tip basket/ }).click()
      const sheet = page.getByRole('dialog', { name: 'Tip basket' })
      await connect(sheet)
      await press(page, sheet.getByRole('button', { name: sendBasket(2) }))
      await expectNoticeTookFocus(page, sheet, RATE_TITLE, RATE_HEADING)
    })
  }

  test('an article that cannot take tips at send takes focus on that note', async ({
    page,
  }) => {
    await open(page, 'prepare=unregistered')
    const dialog = await openArticleTip(page)
    await connect(dialog)
    await dialog.getByRole('button', { name: SEND_TIP }).click()
    await expectNoticeTookFocus(
      page,
      dialog,
      'Tips aren’t on for this article yet.',
      { level: 3, description: null }
    )
  })

  test('a refusal that arrives after the reader moved on is read, not focused', async ({
    page,
  }) => {
    await open(page, 'prepare=rate&prepareDelay=1500')
    const dialog = await openArticleTip(page)
    await connect(dialog)
    await dialog.getByRole('button', { name: SEND_TIP }).click()
    const close = dialog.getByRole('button', { name: 'Close' })
    await close.focus()
    await expectNoticeAnnounced(dialog, RATE_TITLE)
    await expect(close).toBeFocused()
  })

  test('a notice that is there when the dialog opens is not a heading and takes no focus', async ({
    page,
  }) => {
    await open(page, 'article=price')
    const dialog = await openArticleTip(page)
    await expectOpensOnTitle(dialog)
    // A standing condition of the article, shown with the form: not the
    // result of pressing anything.
    await connect(dialog)
    await expectNoticeQuiet(page, dialog, 'No XLM price right now')
  })
})

const basketKeys = (page: Page) =>
  page.evaluate(() =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith('quilltip:tip-basket:v2:')
    )
  )

test.describe('one payment per activation', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('two activations of Send tip in one task prepare and sign once', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    await connect(dialog)
    // Both clicks run before React renders again, as some assistive tools
    // and test drivers fire them.
    await dialog
      .getByRole('button', { name: SEND_TIP })
      .evaluate((button: HTMLButtonElement) => {
        button.click()
        button.click()
      })
    await expect(
      dialog.getByRole('heading', { name: 'Tip confirmed' })
    ).toBeVisible()
    const entry = await log(page)
    expect(entry.prepared).toHaveLength(1)
    expect(entry.signed).toHaveLength(1)
    expect(entry.sent).toHaveLength(1)
    expect(entry.submitted).toHaveLength(1)
  })

  test('two activations of the basket payment in one task pay once', async ({
    page,
  }) => {
    await open(page, 'basket=2')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await connect(sheet)
    await sheet
      .getByRole('button', { name: sendBasket(2) })
      .evaluate((button: HTMLButtonElement) => {
        button.click()
        button.click()
      })
    await expect(
      sheet.getByRole('heading', { name: /Tips confirmed/ })
    ).toBeVisible()
    const entry = await log(page)
    expect(entry.prepared).toHaveLength(1)
    expect(entry.signed).toHaveLength(1)
    expect(entry.sent).toHaveLength(1)
  })

  test('tips sent under review leave the basket on Done', async ({ page }) => {
    await open(page, 'basket=3&result=batch-review')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await connect(sheet)
    await sheet.getByRole('button', { name: sendBasket(3) }).click()
    await expect(
      sheet.getByRole('heading', { name: 'Sent, but under review' })
    ).toBeVisible()
    expect(await basketKeys(page)).toHaveLength(1)
    await sheet.getByRole('button', { name: 'Done' }).click()
    // Money may have moved, so none of the three can be sent again.
    await expect(page.getByRole('button', { name: /Tip basket/ })).toHaveCount(
      0
    )
    expect(await basketKeys(page)).toEqual([])
    await page.reload()
    // After the reload the page reads the basket from storage: nothing there.
    expect(await basketKeys(page)).toEqual([])
    // The basket button renders with the tip area, which loads after the
    // heading: wait for the area, so the next check can see a basket.
    await expect(
      page.getByRole('button', { name: 'Tip article' })
    ).toBeVisible()
    await expect(page.getByRole('button', { name: /Tip basket/ })).toHaveCount(
      0
    )
  })
})

test.describe('small screens', () => {
  test.use({ viewport: { width: 375, height: 812 } })

  test('the basket is a bottom sheet clear of the home indicator', async ({
    page,
  }) => {
    await open(page, 'basket=2')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await expect(sheet).toHaveAttribute('data-side', 'bottom')
    // Let the slide-in finish before measuring.
    await sheet.evaluate((el) =>
      Promise.all(el.getAnimations().map((animation) => animation.finished))
    )
    const box = await sheet.boundingBox()
    expect(Math.round(box!.y + box!.height)).toBe(812)
    expect(box!.height).toBeLessThanOrEqual(812 * 0.85 + 1)
  })

  test('the basket button spans the screen with 16 px gutters', async ({
    page,
  }) => {
    await open(page, 'basket=1')
    const box = await page
      .getByRole('button', { name: /Tip basket/ })
      .boundingBox()
    expect(Math.round(box!.x)).toBe(16)
    expect(Math.round(box!.width)).toBe(375 - 32)
  })
})

test.describe('reflow at 320 px (400 % zoom of 1280)', () => {
  test.use({ viewport: { width: 320, height: 640 } })

  test('the dialog and the basket fit without sideways scrolling', async ({
    page,
  }) => {
    await open(page, 'basket=transfers')
    const dialog = await openArticleTip(page)
    await dialog.getByLabel('Other amount').fill('12345.67')
    await dialog.getByRole('button', { name: 'Add to tip basket' }).click()
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    const box = await dialog.boundingBox()
    expect(box!.width).toBeLessThanOrEqual(320)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await expect(sheet.getByRole('list', { name: 'Tips' })).toBeVisible()
    expect(await overflow(page)).toBeLessThanOrEqual(0)
    expect(await axe(page)).toEqual([])
  })
})

test.describe('reduced motion', () => {
  test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })

  test('the dialog, sheet and result do not animate', async ({ page }) => {
    await open(page, 'basket=1')
    const dialog = await openArticleTip(page)
    await sendTip(page, dialog)
    await expect(
      dialog.getByRole('heading', { name: 'Tip confirmed' })
    ).toBeVisible()
    const animated = await page.evaluate(
      () =>
        [
          ...document.querySelectorAll<HTMLElement>(
            '.tip-dialog, .tip-dialog *, .tip-basket-button'
          ),
        ].filter((el) => {
          const style = getComputedStyle(el)
          return (
            (style.animationName !== 'none' &&
              parseFloat(style.animationDuration) > 0) ||
            parseFloat(style.transitionDuration) > 0
          )
        }).length
    )
    expect(animated).toBe(0)
  })
})

for (const width of [320, 1440] as const) {
  test.describe(`worst-case data at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    for (const dir of ['ltr', 'rtl'] as const) {
      test(`long, unbroken and non-Latin text holds up (${dir})`, async ({
        page,
      }) => {
        const errors = await open(page, `data=worst&basket=full&dir=${dir}`)
        await page.getByRole('button', { name: 'Tip passage' }).click()
        const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
        await expect(dialog).toBeVisible()
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        expect(await axe(page)).toEqual([])
        await shot(page, `worst-dialog-${dir}`, width)
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: /Tip basket, 10 tips/ }).click()
        const sheet = page.getByRole('dialog', { name: 'Tip basket' })
        await expect(sheet.getByRole('listitem')).toHaveCount(10)
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        // Every Remove control stays inside the sheet.
        const sheetBox = (await sheet.boundingBox())!
        for (const remove of await sheet
          .getByRole('button', { name: /^Remove the tip/ })
          .all()) {
          const box = (await remove.boundingBox())!
          expect(box.x).toBeGreaterThanOrEqual(sheetBox.x)
          expect(box.x + box.width).toBeLessThanOrEqual(
            sheetBox.x + sheetBox.width + 0.5
          )
        }
        expect(await axe(page)).toEqual([])
        await shot(page, `worst-basket-${dir}`, width)
        expect(errors).toEqual([])
      })
    }
  })
}

// --- Follow-ups from the testnet wallet run (#547) -------------------------

test.describe('testnet wallet run follow-ups (#547)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('Done after a passage tip closes the passage slip too', async ({
    page,
  }) => {
    await open(page, 'popover=1')
    const slip = page.getByRole('dialog', { name: 'Create highlight' })
    await expect(slip).toBeVisible()
    await slip.getByRole('button', { name: 'Highlight & tip' }).click()
    const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
    await sendTip(page, dialog)
    await expect(
      dialog.getByRole('heading', { name: 'Highlight tip confirmed' })
    ).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()
    await expect(slip).toBeHidden()
    await expect(page.getByTestId('slip-closed')).toBeVisible()
  })

  test('a passage in the basket is titled with its article', async ({
    page,
  }) => {
    await open(page)
    await page.getByRole('button', { name: 'Tip passage' }).click()
    const dialog = page.getByRole('dialog', { name: 'Tip this passage' })
    await dialog.getByRole('button', { name: 'Add to tip basket' }).click()
    await dialog.getByRole('button', { name: 'Open basket' }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    const row = sheet.getByRole('listitem')
    await expect(row.locator('.tip-basket-row-title')).toHaveText(
      'On Writing Well, Again'
    )
    await expect(
      row.getByRole('button', {
        name: 'Remove the tip for the passage in On Writing Well, Again',
      })
    ).toBeVisible()
  })

  test('a hovered amount looks different from the chosen one', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    const chosen = dialog.getByRole('button', { name: '$1', exact: true })
    const other = dialog.getByRole('button', { name: '$5', exact: true })
    await expect(chosen).toHaveAttribute('aria-pressed', 'true')
    const look = (l: Locator) =>
      l.evaluate((el) => {
        const s = getComputedStyle(el)
        return `${s.backgroundColor}|${s.color}`
      })
    const selected = await look(chosen)
    await other.hover()
    // Read the settled colours, after the 150 ms background transition.
    await page.waitForTimeout(400)
    expect(await look(other)).not.toBe(selected)
    // Pressing it still selects it.
    await other.click()
    await expect(other).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.move(0, 0)
    await page.waitForTimeout(400)
    expect(await look(other)).toBe(selected)
  })

  test('a confirmed basket stops counting its tips before Done', async ({
    page,
  }) => {
    await open(page, 'basket=2')
    await page.getByRole('button', { name: /Tip basket/ }).click()
    const sheet = page.getByRole('dialog', { name: 'Tip basket' })
    await connect(sheet)
    await sheet.getByRole('button', { name: sendBasket(2) }).click()
    await expect(
      sheet.getByRole('heading', { name: /Tips confirmed/ })
    ).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(
      page.getByRole('button', { name: 'Tip basket, tips sent' })
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Tip basket, 2 tips/ })
    ).toHaveCount(0)
  })

  test('after a reload, a confirmed basket still does not count its tips', async ({
    page,
  }) => {
    await open(page, 'basket=sent')
    await expect(
      page.getByRole('button', { name: 'Tip basket, tips sent' })
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: /Tip basket, \d+ tips?$/ })
    ).toHaveCount(0)
  })
})

test.describe('the wallet account before signing (#547)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('a wallet that switched accounts is asked to switch back before anything is signed', async ({
    page,
  }) => {
    await open(page)
    const dialog = await openArticleTip(page)
    await connect(dialog)
    // The extension moves to another account without telling the page.
    await page.evaluate(() => {
      ;(
        window as unknown as { __fixtureWallet: { address: string } }
      ).__fixtureWallet.address =
        'GCS5XCIKIBZ3L5CUKJMMAG6IUBBNCCPT5SFTXFW5I4DZOMT4RJ43DUAR'
    })
    await dialog.getByRole('button', { name: SEND_TIP }).click()
    await expect(
      dialog.getByRole('heading', { name: /^Switch your wallet to G/ })
    ).toBeVisible()
    await expect(
      seen(
        dialog,
        /the address linked to your Quilltip account\. Your wallet is on GCS5…DUAR\./
      ).first()
    ).toBeVisible()
    await expect(seen(dialog, /Nothing was signed\./).first()).toBeVisible()
    expect((await log(page)).signed).toEqual([])
  })
})

/**
 * Every place on the article page that offers a tip shows the testnet label
 * beside it, in the same group, from the first frame the button is there
 * (#691). Before, the label appeared first inside the dialog.
 */
test.describe('the testnet label where a tip is offered (#691)', () => {
  /** Counts each moment a tip button is in the page without its label. */
  function watchTipButtons() {
    const state = window as unknown as { __labelMisses: string[] }
    state.__labelMisses = []
    const check = () => {
      for (const button of document.querySelectorAll('button.tip-trigger')) {
        const id = button.getAttribute('aria-describedby')
        const label = id ? document.getElementById(id) : null
        if (!label?.classList.contains('pay-network')) {
          state.__labelMisses.push(button.textContent ?? '')
        }
      }
    }
    new MutationObserver(check).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
    })
  }

  /** The label beside `button`: named as its description, same parent, after it. */
  async function expectLabelled(button: Locator) {
    await expect(button).toBeVisible()
    await expect(button).toHaveAccessibleDescription('Stellar testnet')
    const id = await button.getAttribute('aria-describedby')
    const label = button.page().locator(`[id="${id}"]`)
    await expect(label.locator('.pay-network-name')).toHaveText(
      'Stellar testnet'
    )
    await expect(label).toBeVisible()
    const placement = await button.evaluate((node, labelId) => {
      const tag = document.getElementById(labelId!)!
      return {
        sameGroup: tag.parentElement === node.parentElement,
        after: Boolean(
          node.compareDocumentPosition(tag) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
      }
    }, id)
    expect(placement).toEqual({ sameGroup: true, after: true })
    const [b, l] = [(await button.boundingBox())!, (await label.boundingBox())!]
    expect(l.height).toBeGreaterThan(8)
    const overlap =
      l.x < b.x + b.width &&
      b.x < l.x + l.width &&
      l.y < b.y + b.height &&
      b.y < l.y + l.height
    expect(overlap).toBe(false)
  }

  for (const width of [375, 1440]) {
    test.describe(`at ${width} px`, () => {
      test.use({ viewport: { width, height: width < 768 ? 812 : 900 } })

      test('the tip area labels the "Tip article" button', async ({ page }) => {
        await page.addInitScript(watchTipButtons)
        const errors = await open(page)
        await expectLabelled(page.getByRole('button', { name: 'Tip article' }))
        await expectLabelled(page.getByRole('button', { name: 'Tip passage' }))
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { __labelMisses: string[] }).__labelMisses
          )
        ).toEqual([])
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        expect(await axe(page)).toEqual([])
        expect(errors).toEqual([])
        await page
          .getByRole('button', { name: 'Tip article' })
          .scrollIntoViewIfNeeded()
        await shot(page, 'tip-area-label', width)
      })

      // `tip` holds the area before the tip code loads; `eligibility` holds
      // it inside that code, where the placeholder sits in #669's
      // display: contents wrappers.
      for (const [hold, release, held] of [
        // Before the tip code loads: ArticleTipActions' placeholder.
        [
          'tip',
          '__releaseTipArea',
          '.reader-support > .tip-trigger-placeholder',
        ],
        // Inside it: ArticleTipV2's placeholder, in the wrapper divs.
        [
          'eligibility',
          '__releaseEligibility',
          '.reader-support div .tip-trigger-placeholder',
        ],
      ] as const) {
        test(`the tip area keeps its height when the button arrives (hold=${hold})`, async ({
          page,
        }) => {
          const errors = await open(page, `hold=${hold}`)
          const area = page.locator('.reader-support')
          const button = page.getByRole('button', { name: 'Tip article' })
          // The held placeholder, not one that shows on the way to it.
          await expect(page.locator(held)).toBeAttached()
          await expect(button).toHaveCount(0)
          const height = () =>
            area.evaluate((node) => node.getBoundingClientRect().height)
          const loading = await height()
          // The button's box, relative to the area. A button that loses the
          // reader's styling (#669's wrappers) gets a different one.
          const boxOf = (selector: string) =>
            area.evaluate((node, sel) => {
              const a = node.getBoundingClientRect()
              const b = node.querySelector(sel)!.getBoundingClientRect()
              return [b.x - a.x, b.y - a.y, b.width, b.height]
            }, selector)
          const placeholder = await boxOf('.tip-trigger-placeholder')
          // Every size the area takes from the release on, before each paint.
          await area.evaluate((node, name) => {
            const state = window as unknown as {
              __tipAreaHeights: number[]
            } & Record<string, () => void>
            state.__tipAreaHeights = []
            new ResizeObserver((entries) => {
              for (const entry of entries) {
                state.__tipAreaHeights.push(entry.borderBoxSize[0]!.blockSize)
              }
            }).observe(node)
            state[name]!()
          }, release)
          await expectLabelled(button)
          expect(await height()).toBeCloseTo(loading, 1)
          expect(await boxOf('button.tip-trigger')).toEqual(placeholder)
          const seen = await page.evaluate(
            () =>
              (window as unknown as { __tipAreaHeights: number[] })
                .__tipAreaHeights
          )
          expect(seen.length).toBeGreaterThan(0)
          for (const size of seen) expect(size).toBeCloseTo(loading, 1)
          expect(errors).toEqual([])
        })
      }

      test('the passage tip action has its label while eligibility loads', async ({
        page,
      }) => {
        await page.addInitScript(watchTipButtons)
        const errors = await open(page, 'hold=eligibility')
        const passage = page.getByRole('button', { name: 'Tip passage' })
        // Offered but not usable yet: the eligibility answer is held.
        await expect(passage).toBeDisabled()
        // One read of the DOM: the button and its label in the same moment.
        const held = await passage.evaluate((node) => {
          const id = node.getAttribute('aria-describedby')
          const label = id ? document.getElementById(id) : null
          return {
            label: label?.classList.contains('pay-network') ?? false,
            text: label?.textContent ?? null,
            shown: label ? label.getClientRects().length > 0 : false,
            sameGroup: label?.parentElement === node.parentElement,
          }
        })
        expect(held).toEqual({
          label: true,
          text: 'Stellar testnet',
          shown: true,
          sameGroup: true,
        })
        await page.evaluate(() =>
          (
            window as unknown as { __releaseEligibility: () => void }
          ).__releaseEligibility()
        )
        await expect(passage).toBeEnabled()
        await expectLabelled(passage)
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { __labelMisses: string[] }).__labelMisses
          )
        ).toEqual([])
        expect(errors).toEqual([])
      })

      test('the passage slip labels "Highlight & tip"', async ({ page }) => {
        await page.addInitScript(watchTipButtons)
        const errors = await open(page, 'popover=1')
        const slip = page.getByRole('dialog', { name: 'Create highlight' })
        await expectLabelled(
          slip.getByRole('button', { name: 'Highlight & tip' })
        )
        expect(
          await page.evaluate(
            () =>
              (window as unknown as { __labelMisses: string[] }).__labelMisses
          )
        ).toEqual([])
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        expect(await axe(page)).toEqual([])
        expect(errors).toEqual([])
        await shot(page, 'passage-slip-label', width)
      })
    })
  }
})

test.describe('the article tip button keeps the reader styling (#669)', () => {
  // Expected values come from the base, c1be40a9, before #669 put two
  // TipCodeBoundary elements (display: contents) between .reader-support and
  // the button: reader.css `.reader-support > button` (:143), its :hover
  // (:156) and `width: 100%` at 600 px and below (:415). This fixture renders
  // the real ArticleReaderSupport, so both boundaries are in between.

  /** Resolves reader colour tokens the way the button's colours resolve. */
  const tokens = (page: Page) =>
    page.locator('.reader-support').evaluate((area) => {
      const read = (background: string, color: string) => {
        const probe = document.createElement('span')
        probe.style.background = `var(${background})`
        probe.style.color = `var(${color})`
        area.append(probe)
        const cs = getComputedStyle(probe)
        const out = { background: cs.backgroundColor, color: cs.color }
        probe.remove()
        return out
      }
      return {
        primary: read('--ui-primary', '--ui-primary-foreground'),
        accent: read('--ui-accent', '--ui-accent-foreground'),
      }
    })

  for (const width of [375, 1440]) {
    test.describe(`at ${width} px`, () => {
      test.use({ viewport: { width, height: 900 } })

      test('the tip button has the reader look, and its hover', async ({
        page,
      }) => {
        const errors = await open(page)
        const button = page.getByRole('button', { name: 'Tip article' })
        await expect(button).toBeVisible()
        const want = await tokens(page)
        const look = await button.evaluate((node) => {
          const area = node.closest('.reader-support')!
          const cs = getComputedStyle(node)
          const box = node.getBoundingClientRect()
          return {
            background: cs.backgroundColor,
            color: cs.color,
            edge: cs.borderTopColor,
            minHeight: cs.minHeight,
            minWidth: cs.minWidth,
            radius: cs.borderTopLeftRadius,
            padding: [cs.paddingTop, cs.paddingRight],
            font: [
              cs.fontFamily.split(',')[0]!.replace(/["']/g, '').trim(),
              cs.fontSize,
              cs.fontWeight,
            ],
            height: Math.round(box.height),
            fullWidth: Math.abs(box.width - area.clientWidth) < 0.5,
          }
        })
        expect(look).toEqual({
          background: want.primary.background,
          color: want.primary.color,
          edge: want.primary.background,
          minHeight: '54px',
          minWidth: '224px',
          radius: '999px',
          padding: ['7px', '21px'],
          font: ['Reader Syne', '16px', '500'],
          height: 54,
          fullWidth: width <= 600,
        })
        // The hover rule: a real pointer over the button. The colours
        // transition, so read until they settle.
        await button.hover()
        await expect
          .poll(() =>
            button.evaluate((node) => {
              const cs = getComputedStyle(node)
              return { background: cs.backgroundColor, color: cs.color }
            })
          )
          .toEqual(want.accent)
        expect(errors).toEqual([])
      })

      test('the basket button keeps its own look', async ({ page }) => {
        const errors = await open(page, 'basket=2')
        const basket = page.getByRole('button', { name: /Tip basket/ })
        await expect(basket).toBeVisible()
        // tip-v2.css `.tip-basket-button` on the base: a rule that reached
        // every button in the area would give it the tip button's values.
        const look = await basket.evaluate((node) => {
          const cs = getComputedStyle(node)
          return {
            minHeight: cs.minHeight,
            padding: [
              cs.paddingTop,
              cs.paddingRight,
              cs.paddingBottom,
              cs.paddingLeft,
            ],
            fontSize: cs.fontSize,
          }
        })
        expect(look).toEqual({
          minHeight: '48px',
          padding: ['6px', '8px', '6px', '18px'],
          fontSize: '15px',
        })
        expect(errors).toEqual([])
      })
    })
  }
})

test.describe('the estimate keeps its shape (#701)', () => {
  /**
   * Where the dialog's parts sit in its content (its own scroll aside), and
   * the dialog's top. A part that is not there reads null.
   */
  const shape = (dialog: Locator) =>
    dialog.evaluate((node) => {
      const box = node.getBoundingClientRect()
      const round = (value: number) => Math.round(value * 10) / 10
      const at = (el: Element | null | undefined) =>
        el
          ? round(el.getBoundingClientRect().top - box.top + node.scrollTop)
          : null
      const block = node.querySelector('.pay-amount')
      return {
        dialogTop: round(box.top),
        field: at(node.querySelector('.tip-input')),
        presets: at(node.querySelector('.tip-presets')),
        estimate: at(block),
        estimateHeight: block ? round(block.getBoundingClientRect().height) : 0,
        send: at(
          [...node.querySelectorAll('button')].find((button) =>
            /^Send /.test(button.textContent?.trim() ?? '')
          )
        ),
      }
    })

  /** Records each thing the estimate's live line says, from now on. */
  const listen = (dialog: Locator) =>
    dialog.evaluate((node) => {
      const state = window as unknown as { __estimateNews: string[] }
      state.__estimateNews = []
      const live = node.querySelector('.tip-v2-estimate-news')
      if (!live) return
      new MutationObserver(() => {
        const text = live.textContent ?? ''
        if (text) state.__estimateNews.push(text)
      }).observe(live, { childList: true, characterData: true, subtree: true })
    })
  const news = (page: Page) =>
    page.evaluate(
      () => (window as unknown as { __estimateNews: string[] }).__estimateNews
    )

  for (const width of [375, 768, 1440]) {
    test.describe(`at ${width} px`, () => {
      test.use({ viewport: { width, height: width < 768 ? 812 : 900 } })

      test('nothing moves while the amount goes out of range and back (#701)', async ({
        page,
      }) => {
        const errors = await open(page)
        const dialog = await openArticleTip(page)
        await connect(dialog)
        await expect(
          dialog.getByRole('button', { name: SEND_TIP })
        ).toBeVisible()
        await listen(dialog)
        const valid = await shape(dialog)

        // Typed one key at a time: "500" is over the $100 maximum.
        const field = dialog.getByLabel('Other amount')
        await field.click()
        await field.pressSequentially('500')
        await expect(
          dialog.getByRole('button', { name: 'Send tip', exact: true })
        ).toBeVisible()
        const typing = await shape(dialog)
        // Each figure reads "Not available", not a label with nothing after.
        const tree = await dialog.locator('.pay-amount').ariaSnapshot()
        expect(tree).toMatch(/To the author\s+- definition: Not available/)
        expect(tree).toMatch(/Platform fee\s+- definition: Not available/)
        expect(tree).not.toContain('–')
        await expect(dialog.locator(SHOWN_CAPTION)).toContainText(
          ESTIMATE.noAmount
        )

        // Still out of range: nothing new is said.
        await field.pressSequentially('0')
        await field.blur()
        await expect(field).toHaveAttribute('aria-invalid', 'true')
        const blurred = await shape(dialog)

        await field.fill('2')
        await expect(
          dialog.getByRole('button', { name: 'Send $2 tip' })
        ).toBeVisible()
        const back = await shape(dialog)

        expect(typing).toEqual(valid)
        expect(blurred).toEqual(valid)
        expect(back).toEqual(valid)
        expect(await news(page)).toEqual([ESTIMATE.noAmount])
        expect(errors).toEqual([])
      })

      test('without a price the estimate keeps its size and place (#701)', async ({
        page,
      }) => {
        await open(page)
        const dialog = await openArticleTip(page)
        await expect(
          dialog.getByRole('button', { name: 'Connect wallet' })
        ).toBeVisible()
        const valid = await shape(dialog)

        // Both measured before the wallet step: a wallet connected on the
        // first page would stay connected on the second.
        const other = await page.context().newPage()
        const errors = await open(other, 'article=price')
        const priceless = await openArticleTip(other)
        await expect(
          priceless.getByRole('button', { name: 'Connect wallet' })
        ).toBeVisible()
        await listen(priceless)
        const without = await shape(priceless)
        await expect(priceless.locator(SHOWN_CAPTION)).toContainText(
          ESTIMATE.noPrice
        )
        // The amount's parts keep their distances and the block its height.
        const under = (s: Awaited<ReturnType<typeof shape>>) => ({
          presets: s.presets! - s.field!,
          estimate: s.estimate === null ? null : s.estimate - s.field!,
          estimateHeight: s.estimateHeight,
        })
        expect(under(without)).toEqual(under(valid))
        // Nothing is said on open: the reader did not change anything.
        expect(
          await priceless.locator('.tip-v2-estimate-news').textContent()
        ).toBe('')
        expect(await news(other)).toEqual([])
        // Connected, the reader learns why: the price notice, and the block
        // keeps its height.
        await connect(priceless)
        await expect(
          priceless.locator('.pay-panel-title', {
            hasText: 'No XLM price right now',
          })
        ).toBeVisible()
        expect((await shape(priceless)).estimateHeight).toBe(
          without.estimateHeight
        )
        expect(errors).toEqual([])
      })
    })
  }
})

test.describe("the tip dialog's top stays put (#701)", () => {
  const SHOTS_701 = process.env.TIP_DIALOG_701_SHOTS
  for (const [width, height] of [
    [768, 1024],
    [1440, 900],
    [1920, 1080],
  ] as const) {
    test.describe(`at ${width} x ${height}`, () => {
      test.use({ viewport: { width, height } })

      test('a part that grows moves only what is below it (#701)', async ({
        page,
      }) => {
        const errors = await open(page)
        const dialog = await openArticleTip(page)
        await connect(dialog)
        const send = dialog.getByRole('button', { name: SEND_TIP })
        await expect(send).toBeVisible()
        // Let the entry animation finish before reading positions.
        await dialog.evaluate((node) =>
          Promise.all(node.getAnimations().map((a) => a.finished))
        )
        if (SHOTS_701) {
          await page.screenshot({
            path: `${SHOTS_701}/tip-dialog-${width}x${height}.png`,
          })
        }
        const tops = () =>
          dialog.evaluate((node) => {
            const round = (value: number) => Math.round(value * 10) / 10
            const top = (el: Element | null) =>
              el ? round(el.getBoundingClientRect().top) : null
            return {
              dialog: top(node),
              title: top(node.querySelector('h2')),
              field: top(node.querySelector('.tip-input')),
              presets: top(node.querySelector('.tip-presets')),
              estimate: top(node.querySelector('.pay-amount')),
            }
          })
        const before = await tops()
        // A part at the end of the form grows by 200 px, as a tab notice can.
        await dialog.evaluate((node) => {
          const grow = document.createElement('div')
          grow.style.height = '200px'
          node.querySelector('.tip-v2-body')!.append(grow)
        })
        expect(await tops()).toEqual(before)
        expect(errors).toEqual([])
      })
    })
  }
})
