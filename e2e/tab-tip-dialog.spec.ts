import { test, expect, type Locator, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { installVarialEmulator } from './helpers/varialEmulator'
import { expectNoticeTookFocus } from './helpers/noticeFocus'
import {
  POINTERS,
  animationsSettled,
  cancelledPress,
  expectClicked,
  expectNotClicked,
  markClick,
  penUnsupported,
  pressWith,
} from './helpers/press'
import { expectFixtureReady } from './fixtures/tab-ui/ready'
import {
  SEND_FROM_TAB,
  SEND_TIP,
  SEND_TIP_FROM_WALLET,
} from './helpers/sendButton'
import { ESTIMATE, quoteCopy } from '../lib/copy/payment-states'
import { forwardKeygenLines } from './fixtures/keygen-console'

/** The estimate's caption as shown: the line also holds unseen sizer copies
    of its other captions (#701). */
const SHOWN_CAPTION = '.pay-amount-caption-line:not([data-sizer])'

// Counts the fixtures' retried Ed25519 support checks (#658).
test.beforeEach(({ context }) => forwardKeygenLines(context))

/**
 * The tab tip section of the article and passage tip dialogs (issue #546),
 * on the tab UI fixture's dialog page (port 4183, `/dialog`): the real tip
 * dialogs, the real tab section and browser tab library, a stand-in tab
 * backend for the scenario `state`, and the v2 tip fixture's stand-ins for
 * the wallet tip.
 *
 *   bun e2e/fixtures/tab-ui/server.mjs
 *   bunx playwright test --config e2e/fixtures/tab-ui/playwright.config.ts e2e/tab-tip-dialog.spec.ts
 *
 * Set TAB_DIALOG_SCREENSHOTS=<dir> to save each state at 375, 768 and 1440 px.
 */

const SHOTS = process.env.TAB_DIALOG_SCREENSHOTS
if (SHOTS) mkdirSync(SHOTS, { recursive: true })
const UNUSED = 'GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI'

type Variant = 'article' | 'passage'
const VARIANTS: Variant[] = ['article', 'passage']

async function open(page: Page, state: string, query = '') {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  await page.addInitScript(installVarialEmulator, {
    mode: 'connected' as const,
    address: UNUSED,
  })
  await page.goto(`/dialog?state=${state}${query ? `&${query}` : ''}`)
  await expectFixtureReady(page)
  return errors
}

async function openDialog(page: Page, variant: Variant): Promise<Locator> {
  await page
    .getByRole('button', {
      name: variant === 'article' ? 'Tip article' : 'Tip passage',
    })
    .click()
  const dialog = page.getByRole('dialog', {
    name: variant === 'article' ? 'Tip this article' : 'Tip this passage',
  })
  await expect(dialog).toBeVisible()
  return dialog
}

/** The dialog's tab section, once it loaded. */
const tabSection = (dialog: Locator) =>
  dialog.getByRole('region', { name: 'From your tab' })

/** The stand-in tab backend's state for this page's session. */
async function backend(page: Page): Promise<{ calls: string[] }> {
  const session = new URL(page.url()).searchParams.get('session')
  const res = await page.request.get(`/api/state?session=${session}`)
  return res.json()
}

async function presets(dialog: Locator): Promise<string[]> {
  return dialog
    .getByRole('group', { name: 'Preset amounts' })
    .getByRole('button')
    .allTextContents()
}

async function axe(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (a) =>
          a.playState !== 'running' ||
          a.effect?.getTiming().iterations === Infinity
      )
  )
  const results = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .exclude('stellar-wallets-modal')
    .analyze()
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
  )
}

const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )

/** Saves the dialog at 375, 768 and 1440 px when TAB_DIALOG_SCREENSHOTS is set. */
async function shot(page: Page, id: string) {
  if (!SHOTS) return
  const { width, height } = page.viewportSize()!
  for (const w of [375, 768, 1440]) {
    await page.setViewportSize({ width: w, height: 1000 })
    await page.waitForTimeout(150)
    await page.getByRole('dialog').screenshot({
      path: path.join(SHOTS, `${id}-${w}.png`),
      animations: 'disabled',
    })
  }
  await page.setViewportSize({ width, height })
}

/** Chooses an amount in the dialog's one amount field. */
async function chooseAmount(dialog: Locator, dollars: string) {
  await dialog.getByLabel('Other amount').fill(dollars)
}

// --- Every state, in both dialogs ---------------------------------------------

type StateCase = {
  state: string
  /** What the dialog shows once the tab section has its state. */
  expect: (dialog: Locator) => Promise<void>
  /** Runs before the expectation: choose an amount, send. */
  act?: (dialog: Locator) => Promise<void>
  query?: string
}

const sendFromTab = async (dialog: Locator) => {
  await tabSection(dialog).getByRole('button', { name: SEND_FROM_TAB }).click()
}

const STATES: Record<string, StateCase> = {
  loading: {
    state: 'dialog-loading',
    expect: async (dialog) => {
      await expect(
        dialog.getByRole('status').filter({ hasText: 'Checking your tab…' })
      ).toBeAttached()
      await expect(tabSection(dialog)).toHaveCount(0)
    },
  },
  'no-tab': {
    state: 'tip-no-tab',
    expect: async (dialog) => {
      await expect(
        dialog.getByText('Tip without a wallet prompt from a prepaid tab.')
      ).toBeVisible()
      await expect(
        dialog.getByRole('link', { name: 'Open a tab' })
      ).toHaveAttribute('href', '/dashboard/tab')
      // The wallet tip stays the primary action, under its usual name.
      await expect(
        dialog.getByRole('button', { name: 'Connect wallet' })
      ).toBeVisible()
      await expect(tabSection(dialog)).toHaveCount(0)
    },
  },
  'no-key': {
    state: 'tip-key-none',
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText(
          'Quick tips aren’t set up on this device',
          { exact: true }
        )
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByRole('link', { name: 'Set up quick tips' })
      ).toBeVisible()
    },
  },
  'settlement-off': {
    state: 'tip-settlement-off',
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText(
          /is not accepting tips from tabs on Stellar testnet right now/
        )
      ).toBeVisible()
      await expect(tabSection(dialog).getByRole('button')).toHaveCount(0)
    },
  },
  ready: {
    state: 'tip-ready',
    expect: async (dialog) => {
      await expect(tabSection(dialog).getByText('20 XLM free')).toBeVisible()
      // The free amount carries the network beside it (#676).
      await expect(
        tabSection(dialog).locator('.tip-tab-free').getByText('Stellar testnet')
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByRole('button', {
          name: 'Send $0.10 from your tab',
        })
      ).toBeVisible()
      await expect(
        dialog
          .getByText(
            'Tab tips go up to 5 XLM, worth about $0.50 if this were real XLM.',
            { exact: false }
          )
          .filter({ visible: true })
      ).toBeVisible()
      await expect(dialog.getByText(/today’s XLM price/)).toHaveCount(0)
      // A tab tip has no wallet prompt: the estimate does not promise one.
      const caption = dialog.locator(SHOWN_CAPTION)
      await expect(caption).toContainText(ESTIMATE.tabCaption)
      await expect(caption).not.toContainText(ESTIMATE.caption)
    },
  },
  'above-max': {
    state: 'tip-ready',
    act: (dialog) => chooseAmount(dialog, '0.75'),
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText('Tab tips go up to 5 XLM', {
          exact: true,
        })
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByRole('button', {
          name: 'Send $0.75 from your tab',
        })
      ).toHaveAttribute('aria-disabled', 'true')
      // Only the wallet can send this amount, so the wallet sentence holds.
      await expect(dialog.locator(SHOWN_CAPTION)).toContainText(
        ESTIMATE.caption
      )
    },
  },
  short: {
    state: 'tip-short',
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText('Your tab is short', { exact: true })
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByText(
          'Tips you already sent need 0.3 XLM more than your tab holds.',
          { exact: false }
        )
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByRole('link', { name: 'Top up' })
      ).toBeVisible()
      // No free figure and no send button while the tab is short (#617).
      await expect(tabSection(dialog).getByText(/free$/)).toHaveCount(0)
      await expect(
        tabSection(dialog).getByRole('button', { name: /from your tab$/ })
      ).toHaveCount(0)
    },
  },
  'not-enough': {
    state: 'tip-over-balance',
    act: (dialog) =>
      dialog.getByRole('button', { name: '$0.25', exact: true }).click(),
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText('Not enough in your tab', { exact: true })
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByRole('link', { name: 'Top up' })
      ).toBeVisible()
    },
  },
  accepted: {
    state: 'tip-accepted',
    act: sendFromTab,
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText('Tip sent from your tab', { exact: true })
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByText('1 XLM to Ada Lovelace')
      ).toBeVisible()
      // The amount and the wallet tip step aside while the result shows.
      await expect(
        dialog.getByRole('group', { name: 'Preset amounts' })
      ).toHaveCount(0)
      await expect(dialog.getByRole('button', { name: /wallet/i })).toHaveCount(
        0
      )
    },
  },
  settled: {
    state: 'tip-ready',
    act: sendFromTab,
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText('Tip settled', { exact: true })
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByRole('link', { name: /View the transaction/ })
      ).toBeVisible()
    },
  },
  rejected: {
    state: 'tip-rejected',
    act: sendFromTab,
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText('Not settled', { exact: true })
      ).toBeVisible()
    },
  },
  splits: {
    state: 'tip-splits',
    expect: async (dialog) => {
      await expect(
        tabSection(dialog).getByText(/shares tips with co-authors/)
      ).toBeVisible()
      await expect(tabSection(dialog).getByRole('button')).toHaveCount(0)
      await expect(
        dialog.getByRole('button', { name: 'Connect wallet' })
      ).toBeVisible()
    },
  },
}

for (const variant of VARIANTS) {
  test.describe(`${variant} dialog`, () => {
    test.use({ viewport: { width: 1440, height: 1000 } })
    for (const [name, c] of Object.entries(STATES)) {
      test(`${name}: designed, labelled and passes axe`, async ({ page }) => {
        const errors = await open(page, c.state, c.query)
        const dialog = await openDialog(page, variant)
        if (c.act) {
          await expect(
            tabSection(dialog).getByRole('heading', { name: 'From your tab' })
          ).toBeVisible()
          await c.act(dialog)
        }
        await c.expect(dialog)
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        expect(await axe(page)).toEqual([])
        await shot(page, `${variant}-${name}`)
        expect(errors).toEqual([])
      })
    }
  })
}

// --- One amount choice and the tab tip maximum --------------------------------

test.describe('one amount for the dialog', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('no preset is above the tab tip maximum, and the tab shows none of its own', async ({
    page,
  }) => {
    await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await expect(tabSection(dialog)).toBeVisible()
    // $1, $2 and $5 are 10, 20 and 50 XLM: all above the 5 XLM maximum.
    await expect
      .poll(() => presets(dialog))
      .toEqual(['$0.10', '$0.25', '$0.50'])
    await expect(
      dialog.getByRole('group', { name: 'Preset amounts' })
    ).toHaveCount(1)
    await expect(dialog.locator('.tab-presets')).toHaveCount(0)
  })

  test('a lower maximum lowers the presets with it', async ({ page }) => {
    await open(page, 'dialog-low-max')
    const dialog = await openDialog(page, 'passage')
    await expect(tabSection(dialog)).toBeVisible()
    await expect
      .poll(() => presets(dialog))
      .toEqual(['$0.05', '$0.10', '$0.25'])
    // A limit that is not a whole number of XLM, in the app's number form.
    await expect(
      dialog
        .getByText(
          'Tab tips go up to 2.5 XLM, worth about $0.25 if this were real XLM.',
          { exact: false }
        )
        .filter({ visible: true })
    ).toBeVisible()
    await chooseAmount(dialog, '0.3')
    await expect(
      tabSection(dialog).getByText('Tab tips go up to 2.5 XLM', { exact: true })
    ).toBeVisible()
    await expect(
      tabSection(dialog).getByText(
        'That is about $0.25 if this were real XLM. Choose $0.25 or less, or send this amount from your wallet.',
        { exact: true }
      )
    ).toBeVisible()
    // The notice states the XLM limit, so it carries the network (#676).
    await expect(
      tabSection(dialog).locator('.pay-panel').getByText('Stellar testnet')
    ).toBeVisible()
  })

  test('a whole-dollar maximum is written without cents (#676)', async ({
    page,
  }) => {
    await open(page, 'dialog-whole-max')
    const dialog = await openDialog(page, 'article')
    await expect(tabSection(dialog)).toBeVisible()
    await expect(
      dialog
        .getByText(
          'Tab tips go up to 40 XLM, worth about $4 if this were real XLM.',
          { exact: false }
        )
        .filter({ visible: true })
    ).toBeVisible()
    await chooseAmount(dialog, '5')
    await expect(
      tabSection(dialog).getByText(
        'That is about $4 if this were real XLM. Choose $4 or less, or send this amount from your wallet.',
        { exact: true }
      )
    ).toBeVisible()
    await expect(dialog.getByText(/\$4\.00/)).toHaveCount(0)
    // The quote and the tab button write the amount the same way.
    await expect(
      tabSection(dialog).getByRole('button', { name: 'Send $5 from your tab' })
    ).toBeVisible()
    await expect(dialog.locator(SHOWN_CAPTION)).toContainText(quoteCopy('$5'))
    await expect(dialog.getByText(/\$5\.00/)).toHaveCount(0)
  })

  test('without a tab, the presets stay as they are', async ({ page }) => {
    await open(page, 'tip-no-tab')
    const dialog = await openDialog(page, 'article')
    await expect(dialog.getByRole('link', { name: 'Open a tab' })).toBeVisible()
    expect(await presets(dialog)).toEqual(['$1', '$2', '$5'])
  })

  test('the chosen amount is the amount the tab sends', async ({ page }) => {
    await open(page, 'tip-accepted')
    const dialog = await openDialog(page, 'article')
    await dialog.getByRole('button', { name: '$0.25', exact: true }).click()
    await tabSection(dialog)
      .getByRole('button', { name: 'Send $0.25 from your tab' })
      .click()
    await expect(
      tabSection(dialog).getByText('2.5 XLM to Ada Lovelace')
    ).toBeVisible()
  })

  test('an amount above the maximum is explained and never sent', async ({
    page,
  }) => {
    const errors = await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await chooseAmount(dialog, '0.75')
    const send = tabSection(dialog).getByRole('button', {
      name: 'Send $0.75 from your tab',
    })
    await expect(send).toHaveAttribute('aria-disabled', 'true')
    // The reason is the button's description, for screen readers too.
    await expect(send).toHaveAccessibleDescription(
      'Tab tips go up to 5 XLM. That is about $0.50 if this were real XLM. Choose $0.50 or less, or send this amount from your wallet.'
    )
    await send.click({ force: true })
    await page.waitForTimeout(400)
    expect((await backend(page)).calls).not.toContain('prepareTip')
    // The wallet can still send it.
    await expect(
      dialog.getByRole('button', { name: 'Connect wallet' })
    ).toBeVisible()
    expect(errors).toEqual([])
  })

  test('the tab and wallet buttons write one dollar amount the same way (#676)', async ({
    page,
  }) => {
    await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await dialog.getByRole('button', { name: 'Connect wallet' }).click()
    await page
      .getByRole('dialog', { name: 'Choose a wallet' })
      .getByRole('button', { name: /^Varial/ })
      .click()
    await expect(
      dialog.getByRole('button', { name: SEND_TIP_FROM_WALLET })
    ).toBeVisible()
    // Whole dollars: no cents on either button.
    await chooseAmount(dialog, '1')
    const tab = tabSection(dialog).getByRole('button', { name: SEND_FROM_TAB })
    await expect(tab).toHaveAccessibleName('Send $1 from your tab')
    await expect(
      dialog.getByRole('button', { name: SEND_TIP })
    ).toHaveAccessibleName('Send $1 tip')
    // Cents: two digits on both.
    await chooseAmount(dialog, '0.25')
    await expect(tab).toHaveAccessibleName('Send $0.25 from your tab')
    await expect(
      dialog.getByRole('button', { name: SEND_TIP_FROM_WALLET })
    ).toHaveAccessibleName('Send $0.25 tip from your wallet')
  })

  test('limits other than the maximum are explained before sending', async ({
    page,
  }) => {
    await open(page, 'dialog-daily-left')
    let dialog = await openDialog(page, 'article')
    await expect(
      tabSection(dialog).getByText('This is over today’s tab limit', {
        exact: true,
      })
    ).toBeVisible()
    await expect(
      tabSection(dialog)
        .locator('.pay-panel')
        .getByText(/You can tip 0\.5 XLM more from your tab today/)
    ).toBeVisible()
    // The notice states an XLM amount, so it carries the network (#676).
    await expect(
      tabSection(dialog).locator('.pay-panel').getByText('Stellar testnet')
    ).toBeVisible()

    await open(page, 'dialog-key-limit')
    dialog = await openDialog(page, 'article')
    await expect(
      tabSection(dialog).getByText(
        'This is over this device’s quick-tip limit',
        { exact: true }
      )
    ).toBeVisible()
    await expect(
      tabSection(dialog).locator('.pay-panel').getByText('Stellar testnet')
    ).toBeVisible()

    await open(page, 'dialog-no-price')
    dialog = await openDialog(page, 'article')
    await expect(
      tabSection(dialog).getByText('No XLM price right now', { exact: true })
    ).toBeVisible()
    // No price, no dollar figure for the maximum: the hint says nothing
    // rather than a figure it cannot know (#676).
    await expect(
      dialog.getByText(/Tab tips go up to/).filter({ visible: true })
    ).toHaveCount(0)
    expect((await backend(page)).calls).not.toContain('prepareTip')
  })

  test('the tab button with no valid amount asks for one at the amount field', async ({
    page,
  }) => {
    await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await chooseAmount(dialog, 'abc')
    await tabSection(dialog)
      .getByRole('button', { name: 'From your tab' })
      .click()
    await expect(dialog.getByLabel('Other amount')).toBeFocused()
    await expect(dialog.getByLabel('Other amount')).toHaveAttribute(
      'aria-invalid',
      'true'
    )
  })

  test.describe('with the dialog at its full height', () => {
    // The dialog fills the window and scrolls, so anything that grew above
    // a button would move it by its full height. The amount's error takes
    // the hint's place, so the buttons under the field stay where a press
    // started for every pointer (#658).
    test.use({ viewport: { width: 1280, height: 720 } })

    const amountAsked = async (dialog: Locator) => {
      await expect(dialog.getByLabel('Other amount')).toBeFocused()
      await expect(dialog.getByLabel('Other amount')).toHaveAttribute(
        'aria-invalid',
        'true'
      )
    }

    const connectWallet = async (page: Page, dialog: Locator) => {
      await dialog.getByRole('button', { name: 'Connect wallet' }).click()
      const chooser = page.getByRole('dialog', { name: 'Choose a wallet' })
      await chooser.getByRole('button', { name: /^Varial/ }).click()
      // Closed, so the press below reaches the tip dialog, not the chooser.
      await expect(chooser).toBeHidden()
      await expect(
        dialog.getByRole('button', { name: SEND_TIP_FROM_WALLET })
      ).toBeVisible()
    }

    const BUTTONS: {
      name: string
      /** Runs before the amount is chosen: connects the wallet. */
      before?: (page: Page, dialog: Locator) => Promise<void>
      /** Marked unavailable until the amount is valid, yet still pressable. */
      ariaDisabled?: true
      /** What the press does with an amount below the minimum. */
      result: (page: Page, dialog: Locator) => Promise<void>
    }[] = [
      { name: 'From your tab', result: (_page, dialog) => amountAsked(dialog) },
      {
        name: 'Connect wallet',
        result: (page) =>
          expect(
            page.getByRole('dialog', { name: 'Choose a wallet' })
          ).toBeVisible(),
      },
      {
        name: 'Send from your wallet',
        before: connectWallet,
        ariaDisabled: true,
        result: (_page, dialog) => amountAsked(dialog),
      },
      {
        name: 'Add to tip basket',
        result: (_page, dialog) => amountAsked(dialog),
      },
    ]
    const find = (dialog: Locator, name: string) =>
      name === 'From your tab'
        ? tabSection(dialog).getByRole('button', { name })
        : dialog.getByRole('button', { name, exact: true })

    async function openReady(page: Page) {
      await open(page, 'tip-ready')
      const dialog = await openDialog(page, 'article')
      await expect(tabSection(dialog)).toBeVisible()
      return dialog
    }

    for (const pointer of POINTERS) {
      test.describe(`${pointer} press`, () => {
        if (pointer === 'touch') test.use({ hasTouch: true })

        for (const button of BUTTONS) {
          test(`with an amount below the minimum, a ${pointer} press on ${button.name} reaches it`, async ({
            page,
            browserName,
          }) => {
            test.skip(
              penUnsupported(pointer, browserName),
              'Pen input needs the Chromium DevTools protocol.'
            )
            const dialog = await openReady(page)
            await button.before?.(page, dialog)
            await chooseAmount(dialog, '0.01')
            const target = find(dialog, button.name)
            await markClick(target, button.name)
            await pressWith(page, target, pointer, {
              force: button.ariaDisabled,
            })
            await expectClicked(page, button.name)
            await button.result(page, dialog)
          })
        }
      })
    }

    test('the error takes the hint’s place: the buttons under the field do not move', async ({
      page,
    }) => {
      const dialog = await openReady(page)
      const field = dialog.getByLabel('Other amount')
      const buttons = [
        find(dialog, 'From your tab'),
        find(dialog, 'Connect wallet'),
        find(dialog, 'Add to tip basket'),
      ]
      await animationsSettled(dialog)
      const tops = () =>
        Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y))
      for (const amount of ['abc', '0.01', '200']) {
        await chooseAmount(dialog, amount)
        const before = await tops()
        await field.blur()
        await expect(field).toHaveAttribute('aria-invalid', 'true')
        expect(await tops()).toEqual(before)
        await chooseAmount(dialog, '')
      }
      // The hint is still the field's description, after the error, and
      // the range is read once: the error's own copy of it is seen only.
      await chooseAmount(dialog, 'abc')
      await field.blur()
      await expect(field).toHaveAccessibleDescription(
        /^Enter an amount in dollars, for example 1\.50\. From \$0\.03 to \$100\. The XLM amount is set when you send\./
      )
      await expect(
        dialog
          .getByText(/Tips go from \$0\.03 to \$100\./)
          .filter({ visible: true })
      ).toBeVisible()
    })

    test('a press that leaves the button before its release does nothing', async ({
      page,
    }) => {
      const dialog = await openReady(page)
      await chooseAmount(dialog, '0.01')
      const target = find(dialog, 'From your tab')
      await markClick(target, 'From your tab')
      await cancelledPress(page, target)
      await expect(dialog).toBeVisible()
      await expectNotClicked(page)
      await expect(dialog.getByLabel('Other amount')).not.toBeFocused()
    })

    test('Tab away from an amount below the minimum shows its error at once', async ({
      page,
    }) => {
      const dialog = await openReady(page)
      const field = dialog.getByLabel('Other amount')
      await chooseAmount(dialog, '0.01')
      await page.keyboard.press('Tab')
      await expect(field).toHaveAttribute('aria-invalid', 'true', {
        timeout: 500,
      })
      await expect(
        dialog.getByText('The smallest tip right now is $0.03.', {
          exact: true,
        })
      ).toBeVisible()
    })

    test('a preset pressed after an invalid amount is chosen, with no error left', async ({
      page,
    }) => {
      const dialog = await openReady(page)
      const field = dialog.getByLabel('Other amount')
      await chooseAmount(dialog, 'abc')
      // The preset sits above the field: the press moves focus off it.
      const preset = dialog
        .getByRole('group', { name: 'Preset amounts' })
        .getByRole('button', { name: '$0.25' })
      await preset.click()
      await expect(preset).toHaveAttribute('aria-pressed', 'true')
      await expect(field).toHaveValue('')
      await expect(field).not.toHaveAttribute('aria-invalid', 'true')
      await expect(
        dialog
          .getByText(/^Enter an amount in dollars/)
          .filter({ visible: true })
      ).toHaveCount(0)
    })

    test('an amount corrected after its error is shown: the press still reaches Connect wallet', async ({
      page,
    }) => {
      const dialog = await openReady(page)
      const field = dialog.getByLabel('Other amount')
      await chooseAmount(dialog, '0.01')
      await field.blur()
      await expect(field).toHaveAttribute('aria-invalid', 'true')
      // The error clears while the reader types, before the press.
      await chooseAmount(dialog, '3')
      await expect(field).not.toHaveAttribute('aria-invalid', 'true')
      const connect = find(dialog, 'Connect wallet')
      await markClick(connect, 'Connect wallet')
      await connect.click()
      await expectClicked(page, 'Connect wallet')
      await expect(
        page.getByRole('dialog', { name: 'Choose a wallet' })
      ).toBeVisible()
    })
  })

  test.describe('at 320 px without a tab', () => {
    // The narrowest layout: the longest amount error wraps to more lines
    // than the hint, so the box keeps room for it (#658).
    test.use({ viewport: { width: 320, height: 568 } })

    test('the amount error does not move Connect wallet or Add to tip basket', async ({
      page,
    }) => {
      await open(page, 'tip-no-tab')
      const dialog = await openDialog(page, 'article')
      const field = dialog.getByLabel('Other amount')
      await expect(field).toBeVisible()
      const buttons = [
        dialog.getByRole('button', { name: 'Connect wallet' }),
        dialog.getByRole('button', { name: 'Add to tip basket' }),
      ]
      await animationsSettled(dialog)
      const tops = () =>
        Promise.all(buttons.map(async (b) => (await b.boundingBox())!.y))
      for (const amount of ['abc', '0.01', '200']) {
        await chooseAmount(dialog, amount)
        const before = await tops()
        await field.blur()
        await expect(field).toHaveAttribute('aria-invalid', 'true')
        expect(await tops()).toEqual(before)
        await chooseAmount(dialog, '')
      }
    })
  })

  test('with a ready tab, the tab sends first and the wallet second', async ({
    page,
  }) => {
    await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await expect(tabSection(dialog)).toBeVisible()
    await expect(
      dialog.getByRole('heading', { name: 'From your wallet' })
    ).toBeVisible()
    // One primary action: the gate's own button steps down.
    await expect(
      dialog.getByRole('button', { name: 'Connect wallet' })
    ).toHaveCSS('background-color', 'rgb(249, 240, 226)')
    await dialog.getByRole('button', { name: 'Connect wallet' }).click()
    const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
    await picker.getByRole('button', { name: /^Varial/ }).click()
    const wallet = dialog.getByRole('button', { name: SEND_TIP_FROM_WALLET })
    await expect(wallet).toHaveAccessibleName('Send $0.10 tip from your wallet')
    await expect(wallet).toHaveClass(/tip-v2-secondary/)
    await expect(
      tabSection(dialog).getByRole('button', {
        name: 'Send $0.10 from your tab',
      })
    ).toHaveClass(/tip-primary/)
    // An amount the tab cannot send makes the wallet primary again.
    await chooseAmount(dialog, '0.75')
    const walletAgain = dialog.getByRole('button', { name: SEND_TIP })
    await expect(walletAgain).toHaveClass(/tip-primary/)
    await expect(
      tabSection(dialog).getByRole('button', {
        name: 'Send $0.75 from your tab',
      })
    ).toHaveCSS('opacity', '0.5')
  })

  test('a passage tip from the tab carries the passage', async ({ page }) => {
    await open(page, 'tip-accepted')
    const dialog = await openDialog(page, 'passage')
    const prepared = page.waitForRequest((r) =>
      r.url().includes('/api/prepareTip')
    )
    await sendFromTab(dialog)
    const body = (await prepared).postDataJSON() as {
      highlight?: { text: string } | null
    }
    expect(body.highlight?.text).toBe(
      'The quick brown fox jumps over the lazy dog'
    )
  })
})

// --- Keyboard, focus, motion ----------------------------------------------------

test.describe('keyboard and screen readers', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('a tab tip runs from the keyboard, and the result takes focus', async ({
    page,
    browserName,
  }) => {
    await open(page, 'tip-accepted')
    const dialog = await openDialog(page, 'article')
    const send = tabSection(dialog).getByRole('button', {
      name: 'Send $0.10 from your tab',
    })
    await expect(send).toBeVisible()
    // The dialog opens on its title. Safari's Tab skips buttons and links
    // with default settings; Option+Tab reaches them.
    const next = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
    for (let i = 0; i < 20; i++) {
      if (await send.evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press(next)
    }
    await expect(send).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(
      tabSection(dialog).getByText('Tip sent from your tab', { exact: true })
    ).toBeVisible()
    const focused = await page.evaluate(
      () => document.activeElement?.textContent
    )
    expect(focused).toContain('Tip sent from your tab')
    // Done closes the dialog.
    await tabSection(dialog).getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()
  })

  test('a tab tip started with a click moves focus to its result', async ({
    page,
  }) => {
    await open(page, 'tip-accepted')
    const dialog = await openDialog(page, 'article')
    await tabSection(dialog)
      .getByRole('button', { name: 'Send $0.10 from your tab' })
      .click()
    // Safari does not focus a button on click, so focus starts on the dialog.
    await expect(
      tabSection(dialog).locator('.pay-panel-title', {
        hasText: 'Tip sent from your tab',
      })
    ).toBeFocused()
  })

  for (const how of ['click', 'Enter'] as const) {
    test(`a refused tab tip takes focus on the refusal title (${how})`, async ({
      page,
    }) => {
      // The server refuses every quick tip with its daily limit.
      await open(page, 'tip-daily-limit')
      const dialog = await openDialog(page, 'article')
      const send = tabSection(dialog).getByRole('button', {
        name: SEND_FROM_TAB,
      })
      await expect(send).toBeVisible()
      if (how === 'click') await send.click()
      else {
        await send.focus()
        await page.keyboard.press('Enter')
      }
      await expectNoticeTookFocus(
        page,
        tabSection(dialog),
        'Daily quick-tip limit reached',
        {
          level: 4,
          description: 'Tip from your wallet, or try again tomorrow.',
        }
      )
    })
  }

  test('the dialog cannot close while a tab tip is sending', async ({
    page,
  }) => {
    await open(page, 'tip-accepted')
    const dialog = await openDialog(page, 'article')
    await page.route('**/api/submitTip*', async (route) => {
      await new Promise((r) => setTimeout(r, 800))
      await route.continue()
    })
    await sendFromTab(dialog)
    // Held open from the press itself, not a render later.
    expect(await dialog.getAttribute('aria-busy')).toBe('true')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeVisible()
    await expect(
      tabSection(dialog).getByText('Tip sent from your tab', { exact: true })
    ).toBeVisible()
  })
})

test.describe('reduced motion', () => {
  test.use({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })

  test('the tab section and its result do not animate', async ({ page }) => {
    await open(page, 'tip-accepted')
    const dialog = await openDialog(page, 'article')
    await sendFromTab(dialog)
    await expect(
      tabSection(dialog).getByText('Tip sent from your tab', { exact: true })
    ).toBeVisible()
    const running = await page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === 'running' &&
              (a.effect as KeyframeEffect | null)?.target?.closest?.('.tip-tab')
          ).length
    )
    expect(running).toBe(0)
  })
})

// --- Widths and worst-case data --------------------------------------------------

/**
 * The height of `selector` in the tip dialog as a painted frame shows it:
 * after the dialog's entry animation and the fonts, the element is looked up
 * in an animation frame once two more frames were painted, as the frame
 * recorder does (#878). It is looked up there, not held from before: the tab
 * section's placeholder is drawn first while the section's code loads and
 * then by the section itself, two different elements, and an element held
 * from the first measures 0 once it is replaced. If no frame is painted
 * within 5 s, or the element is not in it, the test fails here.
 */
async function paintedHeight(dialog: Locator, selector: string) {
  await dialog.locator(selector).waitFor()
  await animationsSettled(dialog)
  return dialog.page().evaluate(
    (selector) =>
      new Promise<number>((resolve, reject) => {
        const limit = setTimeout(
          () => reject(new Error('No frame was painted within 5 s.')),
          5_000
        )
        void document.fonts.ready.then(() =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              clearTimeout(limit)
              const element = document.querySelector(`.tip-dialog ${selector}`)
              if (element) resolve(element.getBoundingClientRect().height)
              else reject(new Error(`No ${selector} in the painted frame.`))
            })
          )
        )
      }),
    selector
  )
}

for (const width of [320, 375, 768, 1440]) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    for (const variant of VARIANTS) {
      test(`${variant}: the ready section fits, with 44 px targets`, async ({
        page,
      }) => {
        await open(page, 'tip-ready')
        const dialog = await openDialog(page, variant)
        const send = tabSection(dialog).getByRole('button', {
          name: 'Send $0.10 from your tab',
        })
        await send.scrollIntoViewIfNeeded()
        expect((await send.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        const box = (await dialog.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      })
    }

    test('worst-case names, passage and balance do not break the layout', async ({
      page,
    }) => {
      const errors = await open(page, 'dialog-large-balance', 'data=worst')
      for (const variant of VARIANTS) {
        const dialog = await openDialog(page, variant)
        await expect(tabSection(dialog)).toBeVisible()
        await expect(
          tabSection(dialog).getByText(
            /12,345,678,901\.2345678 XLM free|12345678901\.2345678 XLM free/
          )
        ).toBeVisible()
        expect(await overflow(page)).toBeLessThanOrEqual(0)
        const free = tabSection(dialog).locator('.tip-tab-free')
        const section = (await tabSection(dialog).boundingBox())!
        const freeBox = (await free.boundingBox())!
        expect(freeBox.x + freeBox.width).toBeLessThanOrEqual(
          section.x + section.width + 1
        )
        await shot(page, `worst-${variant}`)
        await page.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
      }
      expect(errors).toEqual([])
    })

    test('the placeholder holds the height of the no-tab line', async ({
      page,
    }) => {
      await open(page, 'dialog-loading')
      let dialog = await openDialog(page, 'article')
      const placeholder = await paintedHeight(dialog, '.tip-tab-loading')
      await open(page, 'tip-no-tab')
      dialog = await openDialog(page, 'article')
      const link = dialog.getByRole('link', { name: 'Open a tab' })
      await expect(link).toBeVisible()
      const line = await paintedHeight(dialog, '.tip-tab-line')
      expect(Math.abs(line - placeholder)).toBeLessThanOrEqual(1)
      // The link keeps a 44 px target inside the line (read after the
      // entry animation, which scales it).
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    })

    test('a one-stroop balance says so with the amount', async ({ page }) => {
      await open(page, 'dialog-tiny-balance')
      const dialog = await openDialog(page, 'article')
      await expect(
        tabSection(dialog).getByText('0.0000001 XLM free', { exact: true })
      ).toBeVisible()
      await expect(
        tabSection(dialog).getByText('Not enough in your tab', { exact: true })
      ).toBeVisible()
      expect(await overflow(page)).toBeLessThanOrEqual(0)
    })
  })
}

test.describe('signed out', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('a signed-out reader sees no tab section; the dialog asks to sign in', async ({
    page,
  }) => {
    await open(page, 'tip-signed-out', 'auth=out')
    const dialog = await openDialog(page, 'article')
    await expect(dialog.getByRole('button', { name: /Sign in/ })).toBeVisible()
    await page.waitForTimeout(500)
    await expect(tabSection(dialog)).toHaveCount(0)
    await expect(dialog.getByText('Tip without a wallet prompt')).toHaveCount(0)
  })
})

// --- Review of #550: time, presets and refusals --------------------------------

/** The page's session id, for the stand-in backend. */
const sessionOf = (page: Page) =>
  new URL(page.url()).searchParams.get('session')!

/** Changes the tab's tip limits in the stand-in backend, as an update would. */
async function patchTipLimits(page: Page, patch: Record<string, unknown>) {
  const session = sessionOf(page)
  const state = await (
    await page.request.get(`/api/state?session=${session}`)
  ).json()
  await page.request.post(`/api/control?session=${session}`, {
    data: {
      patch: {
        tab: { ...state.tab, tipLimits: { ...state.tab.tipLimits, ...patch } },
      },
    },
  })
}

test.describe('the clock with the dialog open', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test("today's limit lifts at 00:00 UTC without a reload", async ({
    page,
  }) => {
    // 19.5 of 20 XLM accepted today: $0.10 (1 XLM) is over what is left.
    const day = new Date().toISOString().slice(0, 10)
    const beforeMidnight = Date.parse(`${day}T23:59:00.000Z`)
    await page.clock.install({ time: beforeMidnight })
    await open(page, 'dialog-daily-left')
    // The cached price was fetched a minute ago by this clock.
    await patchTipLimits(page, { priceFetchedAt: beforeMidnight - 60_000 })
    const dialog = await openDialog(page, 'article')
    const send = tabSection(dialog).getByRole('button', {
      name: 'Send $0.10 from your tab',
    })
    await expect(
      tabSection(dialog).getByText('This is over today’s tab limit', {
        exact: true,
      })
    ).toBeVisible()
    await expect(send).toHaveAttribute('aria-disabled', 'true')
    await page.clock.fastForward('01:30')
    await expect(
      tabSection(dialog).getByText('This is over today’s tab limit', {
        exact: true,
      })
    ).toHaveCount(0)
    await expect(send).not.toHaveAttribute('aria-disabled', 'true')
  })

  test('a price that turns stale while the dialog is open is explained, and nothing is sent', async ({
    page,
  }) => {
    const start = Date.now()
    await page.clock.install({ time: start })
    await open(page, 'tip-ready')
    await patchTipLimits(page, { priceFetchedAt: start })
    const dialog = await openDialog(page, 'article')
    // The label follows the chosen amount, which the presets reset below.
    const send = tabSection(dialog).getByRole('button', {
      name: SEND_FROM_TAB,
    })
    await expect(send).not.toHaveAttribute('aria-disabled', 'true')
    await expect
      .poll(() => presets(dialog))
      .toEqual(['$0.10', '$0.25', '$0.50'])
    // Past prepare's 30-minute limit for a cached price.
    await page.clock.fastForward('30:01')
    await expect(
      tabSection(dialog).getByText('No XLM price right now', { exact: true })
    ).toBeVisible()
    await expect(send).toHaveAttribute('aria-disabled', 'true')
    // With no tab maximum to follow, the presets are the wallet's again.
    await expect.poll(() => presets(dialog)).toEqual(['$1', '$2', '$5'])
    await send.click({ force: true })
    await page.waitForTimeout(300)
    expect((await backend(page)).calls).not.toContain('prepareTip')
  })

  test('a price stale at the press, before the page timer runs, sends nothing', async ({
    page,
  }) => {
    const start = Date.now()
    await page.clock.install({ time: start })
    await open(page, 'tip-ready')
    await patchTipLimits(page, { priceFetchedAt: start })
    const dialog = await openDialog(page, 'article')
    const send = tabSection(dialog).getByRole('button', {
      name: SEND_FROM_TAB,
    })
    await expect(send).not.toHaveAttribute('aria-disabled', 'true')
    // The clock passes the price's age without running timers, as in a
    // throttled background tab: only the check at the press can see it.
    // Pause first, so the page's own timer cannot fire before the press on a
    // slow runner, and press with a plain click event (Playwright's click
    // waits on animation frames, which a paused clock holds).
    await page.clock.pauseAt(start + 60_000)
    await page.clock.setSystemTime(start + 30 * 60 * 1000 + 5_000)
    await send.dispatchEvent('click')
    await expect(
      tabSection(dialog).getByText('No XLM price right now', { exact: true })
    ).toBeVisible()
    await expect(send).toHaveAttribute('aria-disabled', 'true')
    expect((await backend(page)).calls).not.toContain('prepareTip')
  })
})

test.describe('presets, headings and refusals', () => {
  test.use({ viewport: { width: 1440, height: 1000 } })

  test('presets do not follow a tab that cannot send here', async ({
    page,
  }) => {
    await open(page, 'tip-key-none')
    const dialog = await openDialog(page, 'article')
    await expect(
      tabSection(dialog).getByText('Quick tips aren’t set up on this device', {
        exact: true,
      })
    ).toBeVisible()
    await page.waitForTimeout(400)
    expect(await presets(dialog)).toEqual(['$1', '$2', '$5'])
    await expect(
      dialog.getByText(/Tab tips go up to/).filter({ visible: true })
    ).toHaveCount(0)
  })

  test('a pressed preset that no longer fits becomes the largest that does', async ({
    page,
  }) => {
    await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await dialog.getByRole('button', { name: '$0.50', exact: true }).click()
    await expect(
      tabSection(dialog).getByRole('button', {
        name: 'Send $0.50 from your tab',
      })
    ).toBeVisible()
    // The maximum drops to 2.5 XLM ($0.25).
    await patchTipLimits(page, { tipMax: '25000000', tipMaxCents: 25 })
    await expect
      .poll(() => presets(dialog))
      .toEqual(['$0.05', '$0.10', '$0.25'])
    await expect(
      dialog.getByRole('button', { name: '$0.25', exact: true })
    ).toHaveAttribute('aria-pressed', 'true')
    await expect(
      tabSection(dialog).getByRole('button', {
        name: 'Send $0.25 from your tab',
      })
    ).toBeVisible()
  })

  test('the wallet keeps its heading when the tab is blocked', async ({
    page,
  }) => {
    await open(page, 'tip-ready')
    const dialog = await openDialog(page, 'article')
    await expect(
      dialog.getByRole('heading', { name: 'From your wallet' })
    ).toBeVisible()
    await chooseAmount(dialog, '0.75')
    await expect(
      tabSection(dialog).getByText('Tab tips go up to 5 XLM', {
        exact: true,
      })
    ).toBeVisible()
    await expect(
      dialog.getByRole('heading', { name: 'From your wallet' })
    ).toBeVisible()
  })

  test('a refusal clears when the amount changes', async ({ page }) => {
    // The server refuses every quick tip with its daily limit.
    await open(page, 'tip-daily-limit')
    const dialog = await openDialog(page, 'article')
    await sendFromTab(dialog)
    const refusal = tabSection(dialog)
      .locator('.pay-panel')
      .getByText('Daily quick-tip limit reached', { exact: true })
    await expect(refusal).toBeVisible()
    await dialog.getByRole('button', { name: '$0.25', exact: true }).click()
    await expect(refusal).toHaveCount(0)
    await expect(
      tabSection(dialog).getByRole('button', {
        name: 'Send $0.25 from your tab',
      })
    ).toBeVisible()
  })
})

test.describe('the dialog keeps its shape while the tab loads (#701)', () => {
  type Geometry = {
    loading: boolean
    /** The form waits for the reader's tab (#701), not for its code. */
    held: boolean
    dialog: number
    field: number
    presets: number
    estimate: number
    estimateHeight: number
    maxLine: number
    tabArea: number
    walletSend: number | null
    /** The wallet tip's heading, which a tab section brings with it. */
    walletTitle: number
  } | null

  /**
   * Before the page loads: the tip dialog's geometry on every animation
   * frame, kept when it changes. Positions are in the dialog's content (its
   * scroll aside); the dialog's own top is in the viewport.
   *
   * Only painted frames count: a layout read on a change to the page can be
   * one the browser never paints (two changes a few milliseconds apart, or
   * a layout before the fonts apply while WebKit has stopped painting). So a
   * test reads the record only after the browser has painted again
   * (`paintedFrames`).
   */
  function recordFrames() {
    const frames: { t: number; g: Geometry }[] = []
    ;(window as unknown as { __frames: typeof frames }).__frames = frames
    let last = ''
    const round = (v: number) => Math.round(v * 2) / 2
    const read = (): Geometry => {
      const dialog = document.querySelector('.tip-dialog')
      if (!dialog) return null
      const box = dialog.getBoundingClientRect()
      const at = (el: Element | null | undefined) =>
        el
          ? round(el.getBoundingClientRect().top - box.top + dialog.scrollTop)
          : -1
      const height = (el: Element | null | undefined) =>
        el ? round(el.getBoundingClientRect().height) : 0
      const form = dialog.querySelector('.tip-v2-form')
      const estimate = form?.querySelector('.pay-amount')
      const tabArea = form?.querySelector(
        ':scope > .tip-tab, :scope > .tip-tab-line'
      )
      const walletSend = [...(form?.querySelectorAll('button') ?? [])].find(
        (b) =>
          /^Send .*tip( from your wallet)?$/.test(b.textContent?.trim() ?? '')
      )
      return {
        loading: !!dialog.querySelector('.tip-v2-loading'),
        held: !!dialog.querySelector('.tip-v2-loading[data-wait="tab"]'),
        dialog: round(box.top),
        field: at(form?.querySelector('.tip-input')),
        presets: at(form?.querySelector('.tip-presets')),
        estimate: at(estimate),
        estimateHeight: height(estimate),
        maxLine: height(form?.querySelector('.tip-v2-tab-max')),
        tabArea: height(tabArea),
        walletSend: walletSend ? at(walletSend) : null,
        walletTitle: at(form?.querySelector('.tip-wallet-title')),
      }
    }
    const sample = () => {
      const g = read()
      const key = JSON.stringify(g)
      if (key !== last) {
        frames.push({ t: performance.now(), g })
        last = key
      }
    }
    // The tab section's phase on each painted frame, kept apart from the
    // geometry (it changes when only the words do).
    const phases: string[] = []
    ;(window as unknown as { __tabPhases: typeof phases }).__tabPhases = phases
    // The title's layout height on each painted frame, and whether its font
    // had loaded, kept apart from the geometry too (#888).
    const titles: { height: number; font: boolean }[] = []
    ;(window as unknown as { __titles: typeof titles }).__titles = titles
    const titleFontLoaded = () =>
      [...document.fonts].some(
        (face) =>
          face.family.replace(/["']/g, '') === 'Tip Alegreya' &&
          face.status === 'loaded'
      )
    const tick = () => {
      sample()
      const phase =
        document
          .querySelector('.tip-dialog .tip-v2-form > .tip-tab')
          ?.getAttribute('data-phase') ?? ''
      if (phase && phases[phases.length - 1] !== phase) phases.push(phase)
      const title = document.querySelector<HTMLElement>('.tip-dialog h2')
      if (title) {
        const now = { height: title.offsetHeight, font: titleFontLoaded() }
        const before = titles[titles.length - 1]
        if (before?.height !== now.height || before.font !== now.font)
          titles.push(now)
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }
  /**
   * Waits until the browser has painted two more frames, so the record holds
   * what a reader saw when the test looked (#878). A check of the page can
   * see a change before the next frame paints it, and WebKit can stop
   * painting for a second or more (seen in the Linux image). If no frame is
   * painted within 5 s the test fails here.
   */
  const paintedFrames = (page: Page) =>
    page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const limit = setTimeout(
            () => reject(new Error('No frame was painted within 5 s.')),
            5_000
          )
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              clearTimeout(limit)
              resolve()
            })
          )
        })
    )
  /** The frames since the form first showed. */
  const formFrames = async (page: Page) => {
    await paintedFrames(page)
    return (
      await page.evaluate(
        () => (window as unknown as { __frames: { g: Geometry }[] }).__frames
      )
    )
      .map((f) => f.g)
      .filter((g): g is NonNullable<Geometry> => !!g && g.field >= 0)
  }

  const DOUBLE = 'html{font-size:32px!important}'

  for (const [width, large] of [
    // The no-tab line wraps to three lines here on macOS too, and to two
    // without its link, so a placeholder of the wrong height fails on every
    // engine, not only with Linux font metrics.
    [300, true],
    [320, true],
    [375, false],
    [768, false],
    [1440, false],
  ] as const) {
    test.describe(`at ${width} px${large ? ' with doubled text' : ''}`, () => {
      test.use({ viewport: { width, height: width < 768 ? 812 : 900 } })

      /**
       * The tab section's code, held back as a slow network would, until the
       * form has been recorded with the section's placeholder: both phases
       * are seen on every run. Polled, with a time limit.
       */
      const holdTabCode = async (page: Page) => {
        const gate = { released: '' as '' | 'after a form frame' | 'timed out' }
        await page.route(/\/chunk-[^/]+\.js$/, async (route) => {
          const response = await route.fetch()
          const body = await response.text()
          if (
            body.includes('TabTipDialogSection') &&
            !body.includes('TipDialogV2')
          ) {
            const until = Date.now() + 10_000
            while (!gate.released && Date.now() < until) {
              const seen = await page
                .evaluate(() =>
                  (
                    (
                      window as unknown as {
                        __frames?: { g: { field: number } | null }[]
                      }
                    ).__frames ?? []
                  ).some((f) => !!f.g && f.g.field >= 0)
                )
                .catch(() => false)
              if (seen) gate.released = 'after a form frame'
              else await new Promise((resolve) => setTimeout(resolve, 50))
            }
            gate.released ||= 'timed out'
          }
          await route.fulfill({ response, body })
        })
        return gate
      }

      const start = async (
        page: Page,
        state: string,
        query = '',
        variant: Variant = 'article'
      ) => {
        await page.addInitScript(recordFrames)
        if (large) {
          await page.addInitScript((css) => {
            addEventListener('DOMContentLoaded', () => {
              const style = document.createElement('style')
              style.textContent = css
              document.head.append(style)
            })
          }, DOUBLE)
        }
        const errors = await open(page, state, query)
        return { errors, dialog: await openDialog(page, variant) }
      }

      /**
       * The tip form's code, held back until the recorder has a frame of the
       * dialog with its loading bars: the loading phase is seen on every run.
       * Polled, with a time limit.
       */
      const holdFormCode = async (page: Page) => {
        const gate = {
          released: '' as '' | 'after a loading frame' | 'timed out',
        }
        await page.route(/\/chunk-[^/]+\.js$/, async (route) => {
          const response = await route.fetch()
          const body = await response.text()
          if (body.includes('tip-v2-body')) {
            const until = Date.now() + 10_000
            while (!gate.released && Date.now() < until) {
              const seen = await page
                .evaluate(() =>
                  (
                    (
                      window as unknown as {
                        __frames?: { g: { loading: boolean } | null }[]
                      }
                    ).__frames ?? []
                  ).some((f) => !!f.g?.loading)
                )
                .catch(() => false)
              if (seen) gate.released = 'after a loading frame'
              else await new Promise((resolve) => setTimeout(resolve, 50))
            }
            gate.released ||= 'timed out'
          }
          await route.fulfill({ response, body })
        })
        return gate
      }

      if (width === 320 || width === 375 || width === 768) {
        for (const variant of ['article', 'passage'] as const) {
          test(`${variant}: the dialog's top holds from the loading bars to the result (#855)`, async ({
            page,
          }) => {
            const gate = await holdFormCode(page)
            const { errors, dialog } = await start(
              page,
              'tip-ready',
              '',
              variant
            )
            const send = tabSection(dialog).getByRole('button', {
              name: /from your tab$/,
            })
            await expect(send).toBeVisible({ timeout: 15_000 })
            await send.click()
            await expect(
              tabSection(dialog).getByText('Tip sent from your tab', {
                exact: true,
              })
            ).toBeVisible({ timeout: 15_000 })
            await page.waitForTimeout(300)
            await paintedFrames(page)
            const all = (
              await page.evaluate(
                () =>
                  (window as unknown as { __frames: { g: Geometry }[] })
                    .__frames
              )
            )
              .map((f) => f.g)
              .filter((g): g is NonNullable<Geometry> => !!g)
            expect(gate.released).toBe('after a loading frame')
            // The loading bars, the form and the result were all painted.
            expect(all.some((g) => g.loading)).toBe(true)
            expect(all.some((g) => g.field >= 0)).toBe(true)
            expect(
              await page.evaluate(
                () =>
                  (window as unknown as { __tabPhases: string[] }).__tabPhases
              )
            ).toContain('result')
            // One top in every frame, from the bars to the result.
            expect([...new Set(all.map((g) => g.dialog))]).toEqual([
              all[0]!.dialog,
            ])
            expect(errors).toEqual([])
          })
        }
      }

      /**
       * The title font's file, held back as a slow network would, until the
       * title has been recorded in its fallback face: both faces are seen on
       * every run. Polled, with a time limit.
       */
      const holdTitleFont = async (page: Page) => {
        const gate = {
          released: '' as '' | 'after a fallback frame' | 'timed out',
        }
        await page.route(
          /\/landing\/fonts\/alegreya-latin-400-normal\.woff2$/,
          async (route) => {
            const until = Date.now() + 10_000
            while (!gate.released && Date.now() < until) {
              const seen = await page
                .evaluate(() =>
                  (
                    (
                      window as unknown as {
                        __titles?: { font: boolean }[]
                      }
                    ).__titles ?? []
                  ).some((t) => !t.font)
                )
                .catch(() => false)
              if (seen) gate.released = 'after a fallback frame'
              else await new Promise((resolve) => setTimeout(resolve, 50))
            }
            gate.released ||= 'timed out'
            await route.continue()
          }
        )
        return gate
      }

      if (width === 320) {
        for (const variant of ['article', 'passage'] as const) {
          test(`${variant}: the title keeps its lines when its font loads (#888)`, async ({
            page,
          }) => {
            const gate = await holdTitleFont(page)
            const { errors, dialog } = await start(
              page,
              'tip-ready',
              '',
              variant
            )
            await expect(tabSection(dialog)).toBeVisible({ timeout: 15_000 })
            await page.waitForFunction(() =>
              [...document.fonts].some(
                (face) =>
                  face.family.replace(/["']/g, '') === 'Tip Alegreya' &&
                  face.status === 'loaded'
              )
            )
            await paintedFrames(page)
            const titles = await page.evaluate(
              () =>
                (
                  window as unknown as {
                    __titles: { height: number; font: boolean }[]
                  }
                ).__titles
            )
            expect(gate.released).toBe('after a fallback frame')
            // The title was painted in its fallback face and in its font.
            expect(titles.some((t) => !t.font)).toBe(true)
            expect(titles.some((t) => t.font)).toBe(true)
            // One height in both, so the same lines and nothing below moves.
            expect([...new Set(titles.map((t) => t.height))]).toEqual([
              titles[0]!.height,
            ])
            expect(errors).toEqual([])
          })
        }
      }

      for (const state of ['tip-ready', 'tip-no-tab']) {
        test(`${state}: one shape from the first paint (#701)`, async ({
          page,
        }) => {
          const { errors, dialog } = await start(page, state)
          if (state === 'tip-ready') {
            await expect(tabSection(dialog)).toBeVisible()
          } else {
            await expect(dialog.locator('.tip-tab-line')).not.toHaveClass(
              /tip-tab-loading/
            )
          }
          await page.waitForTimeout(500)
          const frames = await formFrames(page)
          expect(frames.length).toBeGreaterThan(0)
          expect(frames.filter((g) => g.loading)).toEqual([])
          // Every frame since the form showed has the same geometry.
          expect(new Set(frames.map((g) => JSON.stringify(g))).size).toBe(1)
          if (state === 'tip-ready')
            expect(frames[0]!.maxLine).toBeGreaterThan(0)
          expect(errors).toEqual([])
        })
      }

      test('tip-ready, the tab code late: one shape from the first paint (#701)', async ({
        page,
      }) => {
        const gate = await holdTabCode(page)
        const { errors, dialog } = await start(page, 'tip-ready')
        await expect(tabSection(dialog)).toBeVisible({ timeout: 15_000 })
        await page.waitForTimeout(300)
        const frames = await formFrames(page)
        // The form showed before the section's code: its placeholder, and
        // the wallet's heading, were there first.
        expect(gate.released).toBe('after a form frame')
        expect(frames.length).toBeGreaterThan(0)
        expect(frames[0]!.walletTitle).toBeGreaterThan(0)
        expect(new Set(frames.map((g) => JSON.stringify(g))).size).toBe(1)
        expect(errors).toEqual([])
      })

      for (const [state, query] of [
        ['tip-ready', 'myTab=late'],
        ['tip-key-none', ''],
      ] as const) {
        test(`${state}${query ? ` (${query})` : ''}: one change, nothing above it moves (#701)`, async ({
          page,
        }) => {
          const { errors, dialog } = await start(page, state, query)
          await expect(tabSection(dialog)).toBeVisible({ timeout: 10_000 })
          await page.waitForTimeout(500)
          const frames = await formFrames(page)
          expect(frames.length).toBeGreaterThan(0)
          const shapes = [...new Set(frames.map((g) => JSON.stringify(g)))].map(
            (k) => JSON.parse(k) as NonNullable<Geometry>
          )
          expect(shapes.length).toBeLessThanOrEqual(2)
          const above = (g: NonNullable<Geometry>) => ({
            dialog: g.dialog,
            field: g.field,
            presets: g.presets,
            estimate: g.estimate,
            estimateHeight: g.estimateHeight,
            maxLine: g.maxLine,
          })
          for (const g of shapes) expect(above(g)).toEqual(above(shapes[0]!))
          expect(errors).toEqual([])
        })
      }

      test('getMyTab never answers: the form shows, the wallet tip works (#701)', async ({
        page,
      }) => {
        const { errors, dialog } = await start(page, 'tip-ready', 'myTab=never')
        await expect(
          dialog.getByRole('textbox', { name: 'Other amount' })
        ).toBeVisible()
        await expect(dialog.locator('.tip-v2-loading')).toHaveCount(0)
        // The wallet tip goes on without the tab: a preset, its estimate and
        // the wallet's first step.
        await dialog.getByRole('button', { name: '$2', exact: true }).click()
        await expect(
          dialog.getByRole('button', { name: '$2', exact: true })
        ).toHaveAttribute('aria-pressed', 'true')
        await expect(dialog.locator(SHOWN_CAPTION)).toContainText(
          'Worth about $2'
        )
        await expect(
          dialog.getByRole('button', { name: 'Connect wallet' })
        ).toBeEnabled()
        expect(errors).toEqual([])
      })

      test('signed out: the form shows with no loading state (#701)', async ({
        page,
      }) => {
        const { errors, dialog } = await start(
          page,
          'tip-signed-out',
          'auth=out'
        )
        await expect(
          dialog.getByRole('button', { name: /Sign in/ })
        ).toBeVisible()
        await paintedFrames(page)
        const all = await page.evaluate(
          () => (window as unknown as { __frames: { g: Geometry }[] }).__frames
        )
        // The code's own placeholder may show while it loads; the wait for
        // a tab never does: a signed-out reader has none.
        expect(all.filter((f) => f.g?.held)).toEqual([])
        expect(all.some((f) => f.g && f.g.field >= 0)).toBe(true)
        expect(errors).toEqual([])
      })
    })
  }
})

// --- The title's fallback face -------------------------------------------------

test.describe("the title's fallback face (#888)", () => {
  test.use({ viewport: { width: 375, height: 812 } })

  /**
   * Until the title font loads, the title is drawn in 'Alegreya Fallback'
   * (app/font-fallbacks.css), whose size adjustment gives it the title
   * font's widths on average text. This measures both titles, each as the
   * dialog styles it, in each face. Summed, they are 0.53 % narrower in the
   * fallback (0.9945 to 0.9949 in Chromium and WebKit on macOS and in WebKit
   * on Linux); without the adjustment 1.09 % narrower, at 97 % 4.3 %
   * narrower and at 104 % 3.2 % wider. The 0.8 % limit sits between the
   * shipped value and the one without the adjustment: it fails when the
   * adjustment drops by more than about 0.3 of a point or rises by more
   * than about 1.3.
   */
  test('the fallback face matches the title font in width', async ({
    page,
    browserName,
  }) => {
    test.skip(
      browserName === 'chromium' && process.platform === 'linux',
      'Chromium on Linux rounds glyph advances to whole pixels, so a change under 1 % does not show there; WebKit runs this test on Linux.'
    )
    await open(page, 'tip-signed-out', 'auth=out')
    const widths: Record<string, { font: number; fallback: number }> = {}
    for (const variant of VARIANTS) {
      const dialog = await openDialog(page, variant)
      widths[variant] = await dialog.locator('h2').evaluate(async (title) => {
        const style = getComputedStyle(title)
        await document.fonts.load(`${style.fontSize} 'Tip Alegreya'`)
        const width = (family: string) => {
          const copy = document.createElement('span')
          copy.textContent = title.textContent
          copy.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${style.fontWeight} ${style.fontSize}/1 ${family};letter-spacing:${style.letterSpacing}`
          document.body.append(copy)
          const w = copy.getBoundingClientRect().width
          copy.remove()
          return w
        }
        return {
          font: width("'Tip Alegreya'"),
          fallback: width("'Alegreya Fallback'"),
        }
      })
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
    }
    const sum = (face: 'font' | 'fallback') =>
      Object.values(widths).reduce((total, w) => total + w[face], 0)
    const ratio = sum('fallback') / sum('font')
    expect(
      Math.abs(ratio - 1),
      `fallback / font: ${ratio.toFixed(4)} (${JSON.stringify(widths)})`
    ).toBeLessThanOrEqual(0.008)
  })
})
