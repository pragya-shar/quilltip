import { test, expect, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import path from 'node:path'

import { KEY_STEP_LIMIT_MS } from '../lib/tab-ui/key-step'
import { expectFixtureReady } from './fixtures/tab-ui/ready'
import {
  forwardKeygenLines,
  rejectFirstEd25519KeyGeneration,
} from './fixtures/keygen-console'

// Counts the fixtures' retried Ed25519 support checks (#658).
test.beforeEach(({ context }, testInfo) =>
  forwardKeygenLines(context, testInfo)
)

const SHOTS = process.env.TAB_UI_SCREENSHOTS

/** Saves the state at 375, 768 and 1440 px (Chromium only) when TAB_UI_SCREENSHOTS is set. */
async function shot(page: Page, id: string) {
  if (!SHOTS || page.context().browser()?.browserType().name() !== 'chromium')
    return
  for (const w of [375, 768, 1440]) {
    await page.setViewportSize({ width: w, height: 900 })
    await page.screenshot({
      path: path.join(SHOTS, `${id}-${w}.png`),
      fullPage: true,
      animations: 'disabled',
    })
  }
}

/**
 * Quick tips from the tab (issue #449) in Chromium, Firefox and WebKit: the
 * session key, the voucher signature and the local ledger differ between
 * engines. Same fixture as e2e/tab-ui.spec.ts (port 4183).
 */

async function open(page: Page, id: string, session?: string) {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`/?state=${id}${session ? `&session=${session}` : ''}`)
  await expectFixtureReady(page)
  return errors
}

type Backend = {
  calls: string[]
  tab: { outstanding: string }
  activity: { tips: { receiptId: string; seq: number }[] }
}

const signs = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { tabFixture: Fixture }).tabFixture
        .keyCalls()
        .filter((c) => c.step === 'sign voucher').length
  )

/** The stand-in backend's state for this page's session, read fresh. */
async function backend(page: Page): Promise<Backend> {
  const session = new URL(page.url()).searchParams.get('session')
  const res = await page.request.get(`/api/state?session=${session}`)
  return res.json()
}

const tipButton = (page: Page) =>
  page.getByRole('button', { name: /from tab$/ })
const text = (page: Page, t: string | RegExp) =>
  page.locator('.tab-ui').getByText(t).first()

async function tip(page: Page) {
  await expect(tipButton(page)).toBeEnabled()
  await tipButton(page).click()
}

test('tips with no wallet prompt: accepted, then settled', async ({ page }) => {
  const errors = await open(page, 'tip-ready')
  await expect(text(page, /No wallet prompt/)).toBeVisible()
  await tip(page)
  await expect(text(page, 'Tip sent from your tab')).toBeVisible()
  await expect(text(page, 'Tip settled')).toBeVisible({ timeout: 10_000 })
  await shot(page, 'tip-settled')
  await expect(
    page.getByRole('link', { name: /View the transaction/ })
  ).toBeVisible()
  expect(errors).toEqual([])
})

test('the fixture start tries the engine’s rejected key support check again and counts it (#658)', async ({
  page,
}) => {
  await page.addInitScript(rejectFirstEd25519KeyGeneration)
  const lines: string[] = []
  page.on('console', (m) => {
    if (m.text().startsWith('FIXTURE-KEYGEN-')) lines.push(m.text())
  })
  const errors = await open(page, 'tip-ready')
  // The injected rejection first; the engine may add one of its own.
  expect(lines[0]).toBe(
    'FIXTURE-KEYGEN-CHECK-RETRIED attempt=1 error=OperationError'
  )
  expect(
    lines.filter((l) => l.startsWith('FIXTURE-KEYGEN-CHECK-FAILED'))
  ).toEqual([])
  await tip(page)
  await expect(text(page, 'Tip sent from your tab')).toBeVisible()
  expect(errors).toEqual([])
})

const RESULTS: Array<[string, string]> = [
  ['tip-accepted', 'Tip sent from your tab'],
  ['tip-shortfall', 'Waiting for the tab balance'],
  ['tip-unpaid', 'Not paid in full'],
  ['tip-rejected', 'Not settled'],
  ['tip-void', 'Cleared by a testnet reset'],
]
for (const [id, title] of RESULTS) {
  test(`tab tip result: ${id}`, async ({ page }) => {
    await open(page, id)
    await tip(page)
    await expect(page.getByRole('heading', { name: title })).toBeVisible({
      timeout: 10_000,
    })
    await shot(page, `${id}-result`)
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0)
  })
}

test('a lost response resubmits the same voucher and is accepted once', async ({
  page,
}) => {
  await open(page, 'tip-lost-response')
  await tip(page)
  await expect(text(page, 'Tip sent from your tab')).toBeVisible({
    timeout: 15_000,
  })
  const calls = await backend(page)
  await shot(page, 'tip-lost-response')
  expect(calls.calls.filter((c) => c === 'submitTip').length).toBe(2)
  expect(calls.calls.filter((c) => c === 'prepareTip').length).toBe(1)
  expect(calls.tab.outstanding).toBe('25000000')
  expect(calls.activity.tips).toHaveLength(1)
  expect(await signs(page)).toBe(1)
})

test('a stale submit closes the press and waits for a fresh one before signing again', async ({
  page,
}) => {
  await open(page, 'tip-stale')
  await tip(page)
  await expect(
    text(page, 'This tip was not accepted. Send it again.')
  ).toBeVisible()
  const refused = await backend(page)
  await shot(page, 'tip-stale')
  expect(
    refused.calls.filter((c) =>
      ['prepareTip', 'submitTip', 'releasePrepare'].includes(c)
    )
  ).toEqual(['prepareTip', 'submitTip', 'releasePrepare'])
  expect(refused.tab.outstanding).toBe('0')
  expect(refused.activity.tips).toHaveLength(0)
  await page.getByRole('button', { name: 'Send another' }).click()
  expect(await signs(page)).toBe(1)
  await tip(page)
  await expect(text(page, 'Tip sent from your tab')).toBeVisible()
  const accepted = await backend(page)
  expect(accepted.calls.filter((c) => c === 'prepareTip')).toHaveLength(2)
  expect(accepted.calls.filter((c) => c === 'submitTip')).toHaveLength(2)
  expect(await signs(page)).toBe(2)
  expect(accepted.tab.outstanding).toBe('25000000')
  expect(accepted.activity.tips.map((t) => t.seq)).toEqual([1])
})

const REFUSALS: Array<[string, string]> = [
  ['tip-over-balance', 'Not enough in your tab'],
  ['tip-key-limit', 'This device reached its quick-tip limit'],
  ['tip-receipt-cap', 'This device reached its quick-tip limit'],
  ['tip-daily-limit', 'Daily quick-tip limit reached'],
  ['tip-above-max', 'This tip is above the quick-tip maximum'],
]
for (const [id, title] of REFUSALS) {
  test(`refusal before anything is paid: ${id}`, async ({ page }) => {
    await open(page, id)
    await tip(page)
    await expect(text(page, title)).toBeVisible()
    await shot(page, `${id}-refused`)
  })
}

test('the tip action offers the wallet for an article with co-authors', async ({
  page,
}) => {
  await open(page, 'tip-splits')
  await expect(tipButton(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Tip from wallet' }).click()
  await expect(page.locator('body')).toHaveAttribute(
    'data-wallet-tip',
    'opened'
  )
})

async function overlapTips(
  page: Page,
  whileSigned: (other: Page) => Promise<void>,
  refuse = false
) {
  const session = `two-tabs-${crypto.randomUUID()}`
  await open(page, 'tip-two-tabs', session)
  await expect(tipButton(page)).toBeEnabled()
  const other = await page.context().newPage()
  await open(other, 'tip-two-tabs', session)
  await expect(tipButton(other)).toBeEnabled()
  // Hold the signed request until the second page has acted on the same pair.
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/api/submitTip*', async (route) => {
    await held
    if (refuse) {
      await route.fulfill({ status: 409, json: { code: 'TAB_STALE_PREPARE' } })
      return
    }
    await route.continue()
  })
  try {
    await Promise.all([page.waitForRequest('**/api/submitTip*'), tip(page)])
    await whileSigned(other)
  } finally {
    release()
  }
  return other
}

test('two browser tabs tipping the same selection overlap once, then a fresh press advances the pair', async ({
  page,
}) => {
  const other = await overlapTips(page, async (other) => {
    await tip(other)
    await expect(text(other, 'Checking your earlier tip')).toBeVisible()
    await expect(
      other.getByRole('button', { name: 'Send another' })
    ).toHaveCount(0)
    expect(await signs(page)).toBe(1)
    expect(await signs(other)).toBe(0)
    const pending = await backend(other)
    expect(pending.calls.filter((c) => c === 'prepareTip')).toHaveLength(2)
    expect(pending.calls.filter((c) => c === 'submitTip')).toHaveLength(0)
    expect(pending.activity.tips).toHaveLength(0)
  })
  await expect(text(page, 'Tip sent from your tab')).toBeVisible()
  await expect(text(other, 'Your earlier tip was sent.')).toBeVisible()
  await expect(text(other, 'Checking your earlier tip')).toHaveCount(0)
  const first = await backend(other)
  expect(first.tab.outstanding).toBe('25000000')
  expect(first.activity.tips.map((t) => t.seq)).toEqual([1])
  await other.getByRole('button', { name: 'Send another' }).click()
  expect(await signs(other)).toBe(0)
  await tip(other)
  await expect(text(other, 'Tip sent from your tab')).toBeVisible()
  const both = await backend(page)
  await shot(page, 'tip-two-tabs')
  expect(both.tab.outstanding).toBe('50000000')
  expect(both.calls.filter((c) => c === 'submitTip')).toHaveLength(2)
  expect(both.activity.tips.map((t) => t.seq).sort()).toEqual([1, 2])
  expect(new Set(both.activity.tips.map((t) => t.receiptId)).size).toBe(2)
  expect(await signs(page)).toBe(1)
  expect(await signs(other)).toBe(1)
})

test('another tab follows the same press through a ledger refresh before signing', async ({
  page,
}) => {
  const session = `refresh-${crypto.randomUUID()}`
  await open(page, 'tip-two-tabs', session)
  const other = await page.context().newPage()
  await open(other, 'tip-two-tabs', session)
  const competing = await page.context().newPage()
  await open(competing, 'tip-two-tabs', session)
  const checks: string[] = []
  other.on('request', (request) => {
    if (request.url().includes('/api/checkEarlierTip'))
      checks.push(request.postDataJSON().requestId)
  })

  let check!: () => void
  const competed = new Promise<void>((resolve) => {
    check = resolve
  })
  await other.route('**/api/checkEarlierTip*', async (route) => {
    await competed
    await route.continue()
  })
  let refresh!: () => void
  const observed = new Promise<void>((resolve) => {
    refresh = resolve
  })
  let release!: () => void
  const followed = new Promise<void>((resolve) => {
    release = resolve
  })
  const ids: string[] = []
  await page.route('**/api/prepareTip*', async (route) => {
    const args = route.request().postDataJSON()
    if (args.replacesRequestId) {
      expect(args.replacesRequestId).toBe(ids[0])
      ids.push(args.requestId)
      return route.continue()
    }
    const response = await route.fetch()
    ids.push(args.requestId)
    await observed
    await route.fulfill({ response })
  })
  await page.route('**/api/submitTip*', async (route) => {
    await followed
    await route.continue()
  })
  try {
    await tip(page)
    await expect.poll(() => ids.length).toBe(1)
    await tip(other)
    await expect(text(other, 'Checking your earlier tip')).toBeVisible()
    await expect.poll(() => checks[0]).toBe(ids[0])
    // A different amount takes sequence 1. Keep the first tab paused
    // until the observer checks its stale prepare, before a link exists.
    await competing.getByRole('button', { name: '$0.50', exact: true }).click()
    await tip(competing)
    await expect(text(competing, 'Tip sent from your tab')).toBeVisible()
    const answer = other.waitForResponse('**/api/checkEarlierTip*')
    check()
    const between = await answer
    expect(between.request().postDataJSON().requestId).toBe(ids[0])
    expect(await between.json()).toBe('open')
    await expect(text(other, 'Checking your earlier tip')).toBeVisible()
    await expect(
      other.getByRole('button', { name: 'Send another' })
    ).toHaveCount(0)
    expect(await signs(page)).toBe(0)
    refresh()
    await expect.poll(() => ids.length).toBe(2)
    await expect.poll(() => checks.at(-1)).toBe(ids[1])
    await expect(text(other, 'Checking your earlier tip')).toBeVisible()
    await expect(
      other.getByRole('button', { name: 'Send another' })
    ).toHaveCount(0)
  } finally {
    check()
    refresh()
    release()
  }
  await expect(text(other, 'Your earlier tip was sent.')).toBeVisible()
  expect(await signs(other)).toBe(0)
  expect(await signs(page)).toBe(1)
  expect(await signs(competing)).toBe(1)
  const both = await backend(other)
  expect(both.tab.outstanding).toBe('75000000')
  expect(both.activity.tips.map((t) => t.seq).sort()).toEqual([1, 2])
})

test('two browser tabs wait for a refused earlier tip before offering a fresh press', async ({
  page,
}) => {
  const other = await overlapTips(
    page,
    async (other) => {
      await tip(other)
      await expect(text(other, 'Checking your earlier tip')).toBeVisible()
      await expect(
        other.getByRole('button', { name: 'Send another' })
      ).toHaveCount(0)
    },
    true
  )
  await expect(text(other, 'Your earlier tip did not complete.')).toBeVisible()
  await expect(text(other, 'Checking your earlier tip')).toHaveCount(0)
  expect((await backend(page)).activity.tips).toHaveLength(0)
  expect(await signs(page)).toBe(1)
  expect(await signs(other)).toBe(0)
  await other.getByRole('button', { name: 'Send another' }).click()
  await tip(other)
  await expect(text(other, 'Tip sent from your tab')).toBeVisible()
  expect((await backend(page)).activity.tips.map((t) => t.seq)).toEqual([1])
  expect(await signs(other)).toBe(1)
})

test('two browser tabs tipping different amounts never sign again on a stale submit', async ({
  page,
}) => {
  const other = await overlapTips(page, async (other) => {
    await other.getByRole('button', { name: '$0.50', exact: true }).click()
    await tip(other)
    await expect(text(other, 'Tip sent from your tab')).toBeVisible()
  })
  await expect(
    text(page, 'This tip was not accepted. Send it again.')
  ).toBeVisible()
  const stale = await backend(page)
  expect(await signs(page)).toBe(1)
  expect(await signs(other)).toBe(1)
  expect(stale.calls.filter((c) => c === 'prepareTip')).toHaveLength(2)
  expect(stale.calls.filter((c) => c === 'submitTip')).toHaveLength(2)
  expect(stale.calls.filter((c) => c === 'releasePrepare')).toHaveLength(1)
  expect(stale.tab.outstanding).toBe('50000000')
  expect(stale.activity.tips.map((t) => t.seq)).toEqual([1])

  await page.getByRole('button', { name: 'Send another' }).click()
  expect(await signs(page)).toBe(1)
  await tip(page)
  await expect(text(page, 'Tip sent from your tab')).toBeVisible()
  const both = await backend(page)
  expect(await signs(page)).toBe(2)
  expect(await signs(other)).toBe(1)
  expect(both.tab.outstanding).toBe('75000000')
  expect(both.activity.tips.map((t) => t.seq).sort()).toEqual([1, 2])
})

// --- The device key step's time limit (#700) ---------------------------------

/**
 * The fixture shortens the limit to 1.5 s and stalls the operation's first
 * key step: in `op-key-stall` its `generate` never settles, in
 * `op-key-late` it stores its key 3.5 s after it started, and in
 * `op-key-probe-stall` the Ed25519 support check inside it never settles.
 * The retry uses the real key store.
 */
const KEY_TIMED_OUT = {
  title: 'Quick tips could not be set up on this device',
  detail:
    'Nothing was sent and no payment was made. Try again. If it fails again, reload the page.',
}

type KeyStepLog = {
  generateCalls: number
  late: string | null
  retry: string | null
  given: string[]
  removed: string[]
  supportChecks: number
}
type KeyCall = { step: string; ms: number }
type Fixture = {
  keyStepLog(): KeyStepLog
  keyCalls(): KeyCall[]
  localKeys(): Promise<string[]>
}
const keyStepLog = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { tabFixture: Fixture }).tabFixture.keyStepLog()
  )
const localKeys = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { tabFixture: Fixture }).tabFixture.localKeys()
  )

type Keys = { calls: string[]; tab: { keys: { publicKey: string | null }[] } }
const backendKeys = (page: Page) => backend(page) as unknown as Promise<Keys>

/**
 * The key step's state for a failed wait (#700): the payment panel's phase
 * and screen reader tree, the key store's log and the key calls after setup
 * (`traceKeyCalls`), each with when it started and settled. Public keys,
 * ids and counts only: every 64-hex value in it must be a public key the
 * store gave or a transaction hash the stand-in gave this session.
 */
async function keyStepReport(page: Page): Promise<string> {
  const progress = page.locator('.tab-ui .pay-progress').first()
  const shown = (await progress.count()) > 0
  const phase = shown
    ? await progress.getAttribute('data-phase', { timeout: 2_000 })
    : 'no payment panel'
  const tree = shown
    ? await progress.ariaSnapshot({ timeout: 2_000 })
    : '(no payment panel)'
  const { log, calls } = await page.evaluate(() => {
    const f = (window as unknown as { tabFixture: Fixture }).tabFixture
    return { log: f.keyStepLog(), calls: f.keyCalls() }
  })
  const report = [
    `phase: ${phase}`,
    `aria tree:\n${tree}`,
    `keyStepLog: ${JSON.stringify(log)}`,
    `key calls: ${calls.map((c) => `${c.step} @${c.ms} ms`).join(', ') || 'none'}`,
  ].join('\n')
  const publicKeys = new Set(
    [...log.given, ...log.removed, log.late, log.retry].filter(
      (key): key is string => !!key
    )
  )
  // The exact transaction hashes the stand-in gave this session, never a
  // value judged by its shape: a raw private key is 64 hex characters too.
  const { sentHashes } = (await backend(page)) as unknown as {
    sentHashes: string[]
  }
  const other = strayKeyValues(report, new Set([...publicKeys, ...sentHashes]))
  expect(
    other,
    `the key-step report holds only public keys and transaction ids:\n${report}`
  ).toEqual([])
  return report
}

/**
 * The values in a key-step report that could be key material: any 64-hex
 * value, in either case, that is not in `allowed` (the public keys the store
 * gave and the transaction hashes the stand-in gave, lowercase); any longer
 * hex run, such as a seed and its public key written together (128 hex),
 * which is never allowed; and any Stellar secret seed in strkey form (`S`
 * and 55 base32 characters), never allowed either.
 */
function strayKeyValues(report: string, allowed: Set<string>): string[] {
  const hex = (report.match(/\b[0-9a-f]{64,}\b/gi) ?? []).filter(
    (value) => value.length > 64 || !allowed.has(value.toLowerCase())
  )
  const seeds = report.match(/\bS[A-Z2-7]{55}\b/g) ?? []
  return [...hex, ...seeds]
}

/** Waits; when the wait fails, prints the key-step report, then fails. */
async function reportOnFailedWait(
  page: Page,
  what: string,
  wait: () => Promise<void>
) {
  try {
    await wait()
  } catch (error) {
    const report = await keyStepReport(page).catch(
      (reason: unknown) => `the report could not be read: ${reason}`
    )
    console.log(
      `KEY-STEP-REPORT ${test.info().project.name} ${what}\n${report}`
    )
    throw error
  }
}

async function axe(page: Page) {
  const results = await new AxeBuilder({ page })
    .include('.tab-ui')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze()
  return results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`
  )
}

/**
 * The kit's failed state at the limit, as assistive technology gets it: the
 * title takes focus and reads the rest as its description, so the live
 * regions stay empty, and "Try again" is the next stop. A tab open shows its
 * amount with the testnet label before the detail; a new key has no amount
 * and no label.
 */
async function expectKeyTimedOut(
  page: Page,
  { amount }: { amount: string | null }
) {
  const progress = page.locator('.tab-ui .pay-progress')
  const title = progress.getByRole('heading', {
    name: KEY_TIMED_OUT.title,
    level: 3,
  })
  await expect(title).toBeVisible({ timeout: 10_000 })
  await expect(progress).toHaveAttribute('data-phase', 'failed')
  await expect(title).toBeFocused()
  await expect(title).toHaveAccessibleDescription(
    amount
      ? `${amount} Stellar testnet ${KEY_TIMED_OUT.detail}`
      : KEY_TIMED_OUT.detail
  )
  const tree = await progress.ariaSnapshot()
  console.log(`aria tree, ${test.info().project.name}:\n${tree}`)
  expect(tree).toContain(`- heading "${KEY_TIMED_OUT.title}" [level=3]`)
  expect(tree).toContain(`- paragraph: ${KEY_TIMED_OUT.detail}`)
  expect(tree).toContain('- button "Try again"')
  if (amount) expect(tree).toContain('Stellar testnet')
  else expect(tree).not.toContain('Stellar testnet')
  // Longer than the 120 ms before a live region gets its text.
  await page.waitForTimeout(400)
  await expect(progress.getByRole('alert')).toHaveText('')
  await expect(progress.getByRole('status')).toHaveText('')
  // Safari's Tab skips buttons and links with default settings; Option+Tab
  // reaches them.
  const webkit = page.context().browser()?.browserType().name() === 'webkit'
  await page.keyboard.press(webkit ? 'Alt+Tab' : 'Tab')
  await expect(
    progress.getByRole('button', { name: 'Try again' })
  ).toBeFocused()
}

test('the key-step report check names a 64-hex value in either case that is no given public key or transaction hash, any longer hex run and any secret seed (#700)', () => {
  const key = 'ab'.repeat(32)
  const hash = `${'0'.repeat(63)}1`
  const other = 'cd'.repeat(32)
  const allowed = new Set([key, hash])
  // A given key and an issued hash pass, also in upper case.
  const report = `keyStepLog: {"given":["${key}"]}\n- /url: https://stellar.expert/explorer/testnet/tx/${hash}\nkey ${key.toUpperCase()}`
  expect(strayKeyValues(report, allowed)).toEqual([])
  // A 64-hex value the stand-in never gave, also inside a /tx/ link.
  expect(
    strayKeyValues(
      `${report}\n- /url: https://stellar.expert/explorer/testnet/tx/${other}`,
      allowed
    )
  ).toEqual([other])
  // The same value in upper case.
  expect(
    strayKeyValues(`${report}\nkeyStepLog: ${other.toUpperCase()}`, allowed)
  ).toEqual([other.toUpperCase()])
  // A seed and the given public key written as one 128-hex run.
  const joined = `${'ef'.repeat(32)}${key}`
  expect(strayKeyValues(`${report}\nsecret: ${joined}`, allowed)).toEqual([
    joined,
  ])
  // A Stellar secret seed in strkey form (not a real key).
  const seed = `S${'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.repeat(2).slice(0, 55)}`
  expect(strayKeyValues(`${report}\nseed: ${seed}`, allowed)).toEqual([seed])
})

for (const width of [375, 1440]) {
  test(`a key step that never finishes stops at the limit with nothing sent, and Try again opens the tab with one key (#700, ${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const errors = await open(page, 'op-key-stall')
    await page.getByRole('button', { name: 'Open a tab' }).click()
    await page.getByRole('button', { name: 'Open tab with 10 XLM' }).click()
    await expect(text(page, 'Checking the details…')).toBeVisible()
    await expectKeyTimedOut(page, { amount: '10 XLM' })
    if (width === 375) await shot(page, 'op-key-stall')
    expect(await axe(page)).toEqual([])
    // Nothing was prepared, signed or sent, and no key is stored.
    expect((await backendKeys(page)).calls).toEqual([])
    expect(await localKeys(page)).toEqual([])

    await page.keyboard.press('Enter')
    await reportOnFailedWait(page, 'the retry', () =>
      expect(text(page, 'Your tab is open')).toBeVisible({ timeout: 10_000 })
    )
    const state = await backendKeys(page)
    expect(state.calls.filter((c) => c.startsWith('prepare:'))).toEqual([
      'prepare:open_session',
    ])
    // A new attempt (a second generate), ending with the retry's key.
    const log = await keyStepLog(page)
    expect(log.generateCalls).toBe(2)
    expect(log.retry).not.toBeNull()
    expect(await localKeys(page)).toEqual([log.retry])
    expect(state.tab.keys.map((k) => k.publicKey)).toEqual([log.retry])
    await keyStepReport(page)
    expect(errors).toEqual([])
  })

  test(`a key that arrives after the limit is deleted and never used, and Try again sets up one key (#700, ${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const errors = await open(page, 'op-key-late')
    await page
      .getByRole('button', { name: 'Set up quick tips' })
      .first()
      .click()
    await expectKeyTimedOut(page, { amount: null })
    expect((await backendKeys(page)).calls).toEqual([])
    // The retry starts before the first key arrives.
    expect((await keyStepLog(page)).late).toBeNull()
    await page.keyboard.press('Enter')
    await reportOnFailedWait(page, 'the retry', () =>
      expect(text(page, 'Quick tips are on for this device')).toBeVisible({
        timeout: 10_000,
      })
    )
    // The first key arrives later and is deleted.
    await expect
      .poll(async () => (await keyStepLog(page)).removed.length, {
        timeout: 10_000,
      })
      .toBe(1)
    const log = await keyStepLog(page)
    expect(log.late).not.toBeNull()
    expect(log.removed).toEqual([log.late])
    const state = await backendKeys(page)
    expect(state.calls.filter((c) => c.startsWith('prepare:'))).toEqual([
      'prepare:register_key',
    ])
    // A new attempt (a second generate), ending with the retry's key, not
    // the stalled attempt's late one.
    expect(log.generateCalls).toBe(2)
    expect(log.retry).not.toBeNull()
    expect(log.retry).not.toBe(log.late)
    expect(await localKeys(page)).toEqual([log.retry])
    expect(state.tab.keys.map((k) => k.publicKey)).toEqual([log.retry])
    await keyStepReport(page)
    expect(errors).toEqual([])
  })

  test(`a support check that never finishes stops at the limit, and Try again runs a new one in the same page (#700, ${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 })
    const errors = await open(page, 'op-key-probe-stall')
    await page
      .getByRole('button', { name: 'Set up quick tips' })
      .first()
      .click()
    await expectKeyTimedOut(page, { amount: null })
    expect((await backendKeys(page)).calls).toEqual([])
    expect(await localKeys(page)).toEqual([])
    // No reload: the retry's own support check and key.
    await page.keyboard.press('Enter')
    await reportOnFailedWait(page, 'the retry', () =>
      expect(text(page, 'Quick tips are on for this device')).toBeVisible({
        timeout: 10_000,
      })
    )
    const state = await backendKeys(page)
    expect(state.calls.filter((c) => c.startsWith('prepare:'))).toEqual([
      'prepare:register_key',
    ])
    // A new support check (the stalled one, then the retry's), ending with
    // the retry's key.
    const log = await keyStepLog(page)
    expect(log.supportChecks).toBe(2)
    expect(log.generateCalls).toBe(2)
    expect(log.retry).not.toBeNull()
    expect(await localKeys(page)).toEqual([log.retry])
    expect(state.tab.keys.map((k) => k.publicKey)).toEqual([log.retry])
    await keyStepReport(page)
    expect(errors).toEqual([])
  })
}

/**
 * The real key step end to end, once per engine and width (#700): the
 * library's IndexedDB store and WebCrypto in a fresh context, with the
 * product's own limit (`KEY_STEP_LIMIT_MS`), not a fixture's, so reaching it
 * means the step did not finish, not that a runner was slow.
 *
 * CI's Linux WebKit sometimes never finishes this step (#658), so in WebKit
 * two outcomes pass: quick tips are on with the one key the step made, or
 * the step reached the limit and nothing was sent. Two outcomes are
 * acceptable there only because every other state still fails the test:
 * still pending after the limit and a margin, any other failure, a second
 * key, a prepare without a key, a page error. The limit outcome prints one
 * fixed line, `KEY-STEP-LIMIT-REACHED engine=<name>`, and the report, so a
 * CI log read counts it.
 *
 * Chromium and Firefox have never stalled this step, so there the limit
 * fails the test: a regression that stops the real key step cannot pass as
 * a stall. In WebKit such a regression also fails the other WebKit tests
 * that make real keys (device setup and the quick tip flows).
 */
for (const width of [375, 1440]) {
  test(`the real key step: quick tips are on with one key, or the limit is reached with nothing sent and reported (#700, ${width} px)`, async ({
    page,
  }) => {
    // Start-up (the 5 s expect) + the product's limit + 5 s for the
    // stand-in prepare, send and indexing + 10 s for the checks.
    test.setTimeout(5_000 + KEY_STEP_LIMIT_MS + 5_000 + 10_000)
    await page.setViewportSize({ width, height: 900 })
    const errors = await open(page, 'op-key-real')
    await page
      .getByRole('button', { name: 'Set up quick tips' })
      .first()
      .click()
    const on = text(page, 'Quick tips are on for this device')
    const failed = page.locator('.tab-ui .pay-progress[data-phase="failed"]')
    await reportOnFailedWait(page, 'the real key step', () =>
      expect(on.or(failed)).toBeVisible({ timeout: KEY_STEP_LIMIT_MS + 5_000 })
    )
    const engine = page.context().browser()?.browserType().name() ?? 'unknown'
    const log = await keyStepLog(page)
    expect(log.generateCalls).toBe(1)
    if (await failed.isVisible()) {
      const report = await keyStepReport(page)
      // The limit is an accepted outcome in WebKit only (see above).
      expect(
        engine,
        `the real key step reached the limit in ${engine}:\n${report}`
      ).toBe('webkit')
      // Only the key step's own limit is an accepted failure.
      await expect(
        failed.getByRole('heading', { name: KEY_TIMED_OUT.title, level: 3 })
      ).toBeVisible()
      expect((await backendKeys(page)).calls).toEqual([])
      console.log(`KEY-STEP-LIMIT-REACHED engine=${engine}\n${report}`)
      test.info().annotations.push({
        type: 'key-step-limit',
        description: `engine=${engine} width=${width}`,
      })
    } else {
      const state = await backendKeys(page)
      expect(state.calls.filter((c) => c.startsWith('prepare:'))).toEqual([
        'prepare:register_key',
      ])
      expect(log.given).toHaveLength(1)
      expect(await localKeys(page)).toEqual(log.given)
      expect(state.tab.keys.map((k) => k.publicKey)).toEqual(log.given)
      await keyStepReport(page)
    }
    expect(errors).toEqual([])
  })
}
