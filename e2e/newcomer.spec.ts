import { generateKeyPairSync, randomBytes } from 'node:crypto'
import {
  expect,
  test,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import {
  pointAt,
  seenFirst,
  sinceItCame,
  untilAfterItCame,
  watchPrimary,
} from './helpers/cameByItself'
import { drawnFrame } from './helpers/drawnFrame'
import { webAuthnAsFunction } from './helpers/webAuthn'
import { notWhole, setInAWideFont, setReadingFace } from './helpers/wideFont'

// A newcomer's first tip on the fixture (e2e/fixtures/newcomer): from a
// signed-out "Tip this line $1" to the tip sent and the line marked, with
// a passkey and nothing else, and every way it can stop.
//
// The system's passkey sheet: a virtual authenticator, Chrome's own
// (CDP) in Chromium and Playwright's (`context.credentials`) in WebKit.
// Every call is counted: one call is one system prompt.

type Authenticator = {
  cancelNext(): Promise<void>
  /** The next prompt is one nobody sees: it ends only when the page ends it. */
  ignoreNext(): Promise<void>
  /** The account's passkey, already on this phone (synced). */
  seed(): Promise<void>
}

async function authenticator(
  page: Page,
  context: BrowserContext,
  browserName: string
): Promise<Authenticator> {
  let seed: () => Promise<void>
  if (browserName === 'chromium') {
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable')
    const { authenticatorId } = await cdp.send(
      'WebAuthn.addVirtualAuthenticator',
      {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      }
    )
    seed = async () => {
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
      await cdp.send('WebAuthn.addCredential', {
        authenticatorId,
        credential: {
          credentialId: randomBytes(16).toString('base64'),
          isResidentCredential: true,
          rpId: 'localhost',
          privateKey: privateKey
            .export({ format: 'der', type: 'pkcs8' })
            .toString('base64'),
          userHandle: randomBytes(16).toString('base64'),
          signCount: 0,
        },
      })
    }
  } else {
    // WebKit: Playwright's own virtual authenticator for the context.
    await context.credentials.install()
    seed = async () => {
      await context.credentials.create('localhost')
    }
  }
  // Every call is one system prompt: counted. `__cancelNext` stands in
  // for the reader closing the system sheet (the browser's own answer to
  // that: NotAllowedError).
  await page.addInitScript(() => {
    const w = window as unknown as {
      __prompts: string[]
      __cancelNext: boolean
      __ignoreNext: boolean
    }
    w.__prompts = []
    w.__cancelNext = false
    w.__ignoreNext = false
    const credentials = navigator.credentials
    const wrap =
      (
        kind: string,
        real: (o?: CredentialCreationOptions) => Promise<Credential | null>
      ) =>
      (options?: CredentialCreationOptions) => {
        w.__prompts.push(kind)
        if (w.__cancelNext) {
          w.__cancelNext = false
          return Promise.reject(
            new DOMException('The operation was cancelled.', 'NotAllowedError')
          )
        }
        if (w.__ignoreNext) {
          w.__ignoreNext = false
          return new Promise<never>((_, reject) =>
            options?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted.', 'AbortError'))
            )
          )
        }
        return real(options)
      }
    credentials.create = wrap('create', credentials.create.bind(credentials))
    credentials.get = wrap('get', credentials.get.bind(credentials))
  })
  return {
    seed,
    async cancelNext() {
      await page.evaluate(() => {
        ;(window as unknown as { __cancelNext: boolean }).__cancelNext = true
      })
    },
    async ignoreNext() {
      await page.evaluate(() => {
        ;(window as unknown as { __ignoreNext: boolean }).__ignoreNext = true
      })
    },
  }
}

const prompts = (page: Page) =>
  page.evaluate(() => (window as unknown as { __prompts: string[] }).__prompts)

/** How often the server was asked for the gift. */
const giftAsks = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __giftAsks?: number }).__giftAsks ?? 0
  )
/** A signed-in start's button: it names the gift, and its press sends with
 * no prompt. */
const GIFT = 'Get $5 and tip $1'
/** How often the account was asked to open: each ask is one call. */
const accountAsks = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __accountAsks?: number }).__accountAsks ?? 0
  )

/** A control's box once it has stopped moving (two equal reads), so a slow
 * machine's entering animation or press release is not read as a move. */
async function settledBox(control: Locator) {
  let last = await control.boundingBox()
  for (let i = 0; i < 40; i++) {
    await control.page().waitForTimeout(100)
    const next = await control.boundingBox()
    if (next && last && next.y === last.y && next.x === last.x) return next
    last = next
  }
  return last
}

const LINE = 'You cannot write a person next to a tap at a gate.'

async function open(page: Page, query = '') {
  await page.goto(`/tomas/ledger${query}`)
  await page.locator('[data-line="4"]').tap()
}

const tipButton = (page: Page) => page.locator('.qt-tip__button').first()
/** With `?offer=held`: the offer comes now. */
const letOfferGo = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __letOfferGo: () => void }).__letOfferGo()
  )
const sheet = (page: Page) => page.getByRole('dialog')
const caption = (page: Page) => page.locator('[data-fixture="caption"]')

async function pressTip(page: Page) {
  await expect(tipButton(page)).toHaveText(/Tip this line\s*\$1/)
  await tipButton(page).tap()
}

async function createPasskey(
  page: Page,
  name = /Create a passkey and tip \$1/
) {
  const primary = sheet(page).getByRole('button', { name })
  await expect(primary).toBeVisible()
  await expect(primary).not.toHaveAttribute('aria-busy', 'true')
  await primary.tap()
}

/** The line as the article draws it. */
const line = (page: Page, index = 4) =>
  page.locator(`[data-line="${index}"] .qt-mark`)

/** The page reads its session: the sheet closes (nothing left to do in
 * it), the line stays chosen, and the next press tips as the signed-in
 * reader with no passkey. */
async function signedInGoesOn(page: Page) {
  await page.evaluate(() =>
    (window as unknown as { __signInElsewhere: () => void }).__signInElsewhere()
  )
  await expect(sheet(page)).toBeHidden()
  await expect(line(page)).toHaveAttribute('data-state', /chosen/)
  // The closed sheet's exit (220 ms) ends before the next press.
  await page.waitForTimeout(400)
  await pressTip(page)
  const gift = sheet(page).getByRole('button', { name: GIFT })
  // It came by itself: its first second takes no press.
  await seenFirst(page, gift)
  await gift.tap()
  await expect(sheet(page)).toBeHidden()
  await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
}

/** The bar's words while a first tip is made, in the one order they take. */
const WAIT_WORDS = [
  'Opening your account',
  'Still opening. You can keep reading.',
  'Adding your practice money',
  'Still adding money. You can keep reading.',
  'Your practice money is ready',
]
/** Which of them the bar shows on each frame, until the tip is sent. */
const waitWordsSeen = (page: Page) =>
  page.evaluate(
    (words) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = []
        const t0 = performance.now()
        const tick = () => {
          const bar =
            document.querySelector('.qt-tip__button')?.textContent ?? ''
          const at = words.findIndex((w) => bar.includes(w))
          if (at >= 0 && seen.at(-1) !== at) seen.push(at)
          if (/Sent/.test(bar) || performance.now() - t0 > 20_000) resolve(seen)
          else requestAnimationFrame(tick)
        }
        tick()
      }),
    WAIT_WORDS
  )
/** Forward only: no word comes back after a later one. */
const forwardOnly = (seen: number[]) =>
  expect(seen).toEqual([...new Set(seen)].sort((a, b) => a - b))

/** What the sheet shows, frame by frame, from now until it is gone. */
const sheetUntilGone = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const seen: string[] = []
        const tick = () => {
          const words = document
            .querySelector<HTMLElement>('.qt-newcomer')
            ?.innerText.replace(/\s+/g, ' ')
          if (words === undefined) return resolve(seen)
          if (seen.at(-1) !== words) seen.push(words)
          requestAnimationFrame(tick)
        }
        tick()
      })
  )

test.beforeEach(async ({ page }) => {
  await page.addInitScript(webAuthnAsFunction)
})

test.describe('the main path: one prompt', () => {
  test('a passkey and nothing else: the tip is sent and the line marked', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?openMs=1500&giftMs=1500')
    await pressTip(page)

    // The start sheet: the line as the hero, one decision.
    await expect(sheet(page)).toBeVisible()
    await expect(
      sheet(page).getByRole('heading', { name: 'Tip this line' })
    ).toBeVisible()
    await expect(sheet(page)).toContainText('to Tomás Reyes')
    await expect(sheet(page)).toContainText(LINE)
    await expect(sheet(page)).toContainText(
      'A passkey gives you a Quilltip account and $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.'
    )
    await expect(sheet(page)).toContainText(
      'Quilltip runs on Stellar testnet. Tips have no cash value.'
    )
    // The sheet says it; the dock behind keeps its own line's room unseen.
    await expect(
      page.getByText(/Stellar testnet/).filter({ visible: true })
    ).toHaveCount(1)
    await expect(
      sheet(page).getByRole('button', { name: 'I have an account' })
    ).toBeVisible()
    await expect(
      sheet(page).getByRole('button', {
        name: 'Create an account, then link a Stellar wallet',
      })
    ).toBeVisible()
    // No field to type in.
    await expect(sheet(page).getByRole('textbox')).toHaveCount(0)

    await createPasskey(page)

    // The sheet closes; the tip is taken, never shown as sent.
    await expect(sheet(page)).toBeHidden()
    await expect(tipButton(page)).toContainText('Sending')
    await expect(tipButton(page)).toContainText('Opening your account')
    await expect(caption(page)).toHaveText('132 tips')
    await expect(line(page)).toHaveAttribute('data-state', /chosen/)
    await expect(line(page)).toHaveAttribute('data-state', /holding/)
    // No figure moves before acceptance, the balance in the bar included,
    // though the account and its practice money arrive first.
    // Words of the wait stay under "Sending" until Sent, through the
    // bar's own sending.
    for (let i = 0; i < 12; i++) {
      const shown = await tipButton(page).innerText()
      if (!/Sending/.test(shown)) break
      expect(WAIT_WORDS.some((w) => shown.includes(w))).toBe(true)
      await expect(page.locator('.qt-navbar')).not.toContainText('$')
      await page.waitForTimeout(200)
    }
    // The motion loaded on first use (when the line was chosen) and draws
    // the band.
    await expect(
      page.locator('[data-line="4"] .qt-line-overlay[data-motion-ready]')
    ).toBeAttached()
    await expect(page.locator('.qt-line-motion__bar').first()).toBeAttached()

    // Accepted: every sign of it on one frame.
    const frame = await page.evaluate(
      () =>
        new Promise<{ button: string; caption: string }>((resolve) => {
          const check = () => {
            const button =
              document.querySelector('.qt-tip__button')?.textContent ?? ''
            if (/Sent/.test(button))
              resolve({
                button,
                caption:
                  document.querySelector('[data-fixture="caption"]')
                    ?.textContent ?? '',
              })
            else requestAnimationFrame(check)
          }
          check()
        })
    )
    expect(frame.button).toMatch(/Sent\s*\$1/)
    expect(frame.caption).toBe('132 tips · ≈ $4.00 ready to tip')
    await expect(line(page)).toHaveAttribute('data-state', /mine/)
    // The check paints: its glyph has a width (it once had none).
    const check = page.locator('[data-line="4"] .qt-mark__check svg')
    await expect
      .poll(async () => (await check.boundingBox())?.width ?? 0)
      .toBeGreaterThan(8)
    await expect(
      page.getByRole('status').filter({ hasText: 'You tipped Tomás $1' })
    ).toContainText('Your first tip.')
    // The flood finishes and the mark's own fill takes over.
    await expect(page.locator('.qt-line-motion[data-flood]')).toBeAttached()

    // Tips 2 to 5: one tap each, no prompt.
    await page.waitForTimeout(1700)
    await page.locator('[data-line="6"]').tap()
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sent')
    await expect(caption(page)).toHaveText('132 tips · ≈ $3.00 ready to tip')

    expect(await prompts(page)).toEqual(['create'])
  })

  test("the bar's account slot stays empty from the press until Sent, then shows the figure", async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?openMs=2500&giftMs=500')
    const slot = page.locator('.qt-navbar [data-session-switch]')
    // The link the slot shows now, its box and its words.
    const shown = () =>
      slot.evaluate((el) => {
        const link = [...el.querySelectorAll('a')].find(
          (a) => getComputedStyle(a).display !== 'none'
        )!
        const box = link.getBoundingClientRect()
        link.focus()
        return {
          width: Math.round(box.width),
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
          text: link.innerText.trim(),
          focusable: document.activeElement === link,
        }
      })
    const before = await shown()
    expect(before.text).toBe('Sign in')
    await pressTip(page)
    await createPasskey(page)
    await expect(page.locator('html')).toHaveAttribute('data-figure-held', '')
    const during = await shown()
    expect({
      width: Math.abs(during.width - before.width) <= 1,
      text: during.text,
      focusable: during.focusable,
    }).toEqual({ width: true, text: '', focusable: false })
    // A press on the empty slot does nothing.
    const url = page.url()
    await page.touchscreen.tap(during.x, during.y)
    expect(page.url()).toBe(url)
    await expect(page.locator('[data-fixture="sign-in"]')).toHaveCount(0)
    // Then the figure at once: no "Balance" frame between.
    const seen = new Set<string>()
    for (let i = 0; i < 100; i++) {
      const now = (await shown()).text
      seen.add(now)
      if (now.includes('$')) break
      await page.waitForTimeout(100)
    }
    await expect(tipButton(page)).toContainText(/Sent|Tip/)
    expect([...seen].filter((text) => /Balance|Sign in/.test(text))).toEqual([])
    expect([...seen].some((text) => text.includes('$4.00'))).toBe(true)
    await expect(page.locator('html')).not.toHaveAttribute('data-figure-held')
  })

  test('a long wait says so, the reader keeps reading, and the first tip keeps its line', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?openMs=9000&giftMs=500')
    await pressTip(page)
    await createPasskey(page)
    await expect(tipButton(page)).toContainText('Opening your account')
    const seen = waitWordsSeen(page)
    await expect(tipButton(page)).toContainText(
      'Still opening. You can keep reading.',
      { timeout: 12_000 }
    )
    // Another line is chosen for the next tip; the first stays taken.
    await page.locator('[data-line="1"]').tap()
    await expect(line(page, 1)).toHaveAttribute('data-state', /chosen/)
    await expect(line(page, 4)).toHaveAttribute('data-state', /holding/)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    forwardOnly(await seen)
    await expect(line(page, 4)).toHaveAttribute('data-state', /mine/)
    expect(await prompts(page)).toEqual(['create'])
  })
})

test.describe('a slow start', () => {
  test('pressed while the offer loads: taken at once, one prompt when it comes, and the tip is sent', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?offer=held&prepareMs=800')
    await pressTip(page)
    const primary = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(primary).toBeVisible()
    // Still preparing: the offer's words are not there yet.
    await expect(sheet(page)).not.toContainText('practice money')
    await primary.tap()
    // Taken: busy at once, and never a second prompt from more presses.
    await expect(primary).toHaveAttribute('aria-busy', 'true', {
      timeout: 300,
    })
    await primary.tap({ force: true })
    expect(await prompts(page)).toEqual([])
    await letOfferGo(page)
    await expect(sheet(page)).toBeHidden({ timeout: 5_000 })
    await expect(tipButton(page)).toContainText('Sending')
    expect(await prompts(page)).toEqual(['create'])
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect(await prompts(page)).toEqual(['create'])
  })

  test("the sheet's code arrives late: the closing sheet keeps its words and leaves the accessibility tree", async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?openMs=3000')
    // The sheet's code, asked for at the press, arrives after the first
    // open's wait: the body is drawn through its lazy component.
    await page.route('**/*.js*', async (route) => {
      await new Promise((r) => setTimeout(r, 600))
      await route.continue()
    })
    await pressTip(page)
    await createPasskey(page)
    // Every frame from the press until the sheet is gone: no other view's
    // words, and no closing sheet in the accessibility tree.
    const seen = await page.evaluate(
      () =>
        new Promise<string[]>((resolve) => {
          const out = new Set<string>()
          const t0 = performance.now()
          const tick = () => {
            for (const d of document.querySelectorAll('dialog')) {
              const view = d
                .querySelector('[data-view]')
                ?.getAttribute('data-view')
              if (view === 'still-opening') out.add('still-opening drawn')
              if (d.dataset.closing !== undefined && !d.inert)
                out.add('closing sheet in the accessibility tree')
            }
            if (performance.now() - t0 < 1500) requestAnimationFrame(tick)
            else resolve([...out])
          }
          tick()
        })
    )
    expect(seen).toEqual([])
    await expect(sheet(page)).toBeHidden()
    await expect(tipButton(page)).toContainText('Opening your account')
  })
})

for (const size of [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
])
  test.describe(`the first seconds at ${size.width}`, () => {
    test.use({ viewport: size })

    test('the practice money sentence has its place from the start: nothing moves when it comes', async ({
      page,
      context,
      browserName,
    }) => {
      await authenticator(page, context, browserName)
      await open(page, '?offer=held')
      await pressTip(page)
      const notice = sheet(page).locator('.qt-newcomer__notice')
      const primary = sheet(page).getByRole('button', {
        name: /Create a passkey and tip \$1/,
      })
      await expect(notice).toHaveAttribute('data-unread', '')
      await expect(sheet(page)).not.toContainText('practice money')
      const before = {
        notice: await settledBox(notice),
        primary: await settledBox(primary),
      }
      await letOfferGo(page)
      await expect(notice).toContainText('$5 of practice money')
      expect({
        notice: await settledBox(notice),
        primary: await settledBox(primary),
      }).toEqual(before)
    })

    test('a passkey prompt nobody answers: where to look, Cancel, and Try again', async ({
      page,
      context,
      browserName,
    }, info) => {
      const auth = await authenticator(page, context, browserName)
      await open(page)
      await pressTip(page)
      await auth.ignoreNext()
      await createPasskey(page)
      const look = sheet(page).getByText(
        'Still waiting. Look for a passkey prompt from your device or browser. Nothing is sent until you confirm it.'
      )
      const cancel = sheet(page).getByRole('button', { name: 'Cancel' })
      await expect(look).toBeVisible({ timeout: 10_000 })
      await cancel.scrollIntoViewIfNeeded()
      await expect(cancel).toBeInViewport({ ratio: 1 })
      await layoutHolds(page, sheet(page))
      await page.screenshot({ path: info.outputPath('unanswered.png') })
      // Cancel: the start again, its words true.
      await cancel.tap()
      await expect(sheet(page)).toContainText(
        'No account was made. Nothing was sent.'
      )
      expect(await prompts(page)).toEqual(['create'])
      // Unanswered once more, then Try again: a new prompt, and the tip.
      await auth.ignoreNext()
      await createPasskey(page)
      await expect(look).toBeVisible({ timeout: 10_000 })
      await sheet(page).getByRole('button', { name: 'Try again' }).tap()
      await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
      expect(await prompts(page)).toEqual(['create', 'create', 'create'])
    })
  })

test.describe('when it stops', () => {
  test('cancelled at the system sheet: the same sentence, line still chosen, nothing sent', async ({
    page,
    context,
    browserName,
  }) => {
    const auth = await authenticator(page, context, browserName)
    await open(page)
    await pressTip(page)
    await auth.cancelNext()
    const primary = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(primary).toBeVisible()
    const haveAccount = sheet(page).getByRole('button', {
      name: 'I have an account',
    })
    const before = await settledBox(primary)
    const beforeHave = await settledBox(haveAccount)
    await createPasskey(page)
    await expect(sheet(page)).toContainText(
      'No account was made. Nothing was sent.'
    )
    // Nothing moved under the finger: the note arrives above the primary,
    // in a sheet that grows from the bottom.
    expect(await settledBox(primary)).toEqual(before)
    expect(await settledBox(haveAccount)).toEqual(beforeHave)
    await expect(sheet(page)).toContainText(LINE)
    // No error tone: a plain status under the button, not an alert.
    await expect(sheet(page).locator('#qt-newcomer-note')).toHaveAttribute(
      'role',
      'status'
    )
    await expect(caption(page)).toHaveText('132 tips')
    await expect(line(page)).toHaveAttribute('data-state', /chosen/)
    // And the next press works.
    await createPasskey(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect(await prompts(page)).toEqual(['create', 'create'])
  })

  test("an app's own browser: open in the browser, or copy the link; no prompt", async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?support=in-app')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      "This app's browser cannot make a passkey. Your browser opens on this article."
    )
    await expect(
      sheet(page).getByRole('button', { name: 'Open in your browser' })
    ).toBeVisible()
    await expect(
      sheet(page).getByRole('button', { name: 'Copy link' })
    ).toBeVisible()
    expect(await prompts(page)).toEqual([])
  })

  test('a browser with no passkeys: a wallet or Keep reading, no email route, no prompt', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?support=no')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      'This browser cannot make a passkey.'
    )
    await expect(sheet(page)).not.toContainText(/email/i)
    await expect(
      sheet(page).getByRole('button', { name: 'Keep reading' })
    ).toBeVisible()
    await sheet(page)
      .getByRole('button', { name: 'Create account, then wallet' })
      .tap()
    await expect(page.locator('[data-fixture="sign-in"]')).toHaveAttribute(
      'data-mode',
      'create'
    )
    expect(await prompts(page)).toEqual([])
  })

  test('the account did not open: Try again with the same passkey', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?account=fail-once&openMs=300')
    await pressTip(page)
    await createPasskey(page)
    await expect(
      sheet(page).getByRole('heading', { name: 'Opening your account' })
    ).toBeVisible()
    await expect(sheet(page).locator('.qt-newcomer__notice')).toHaveText(
      'Stellar testnet has not confirmed your account yet. Your passkey is saved. Nothing was sent.'
    )
    await expect(
      sheet(page).getByRole('button', { name: 'Keep reading' })
    ).toBeVisible()
    await expect(caption(page)).toHaveText('132 tips')
    // Sent once more, with no prompt. So "Try again", which came by itself,
    // takes no press in its first second.
    const again = sheet(page).getByRole('button', { name: 'Try again' })
    await seenFirst(page, again)
    await again.tap()
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect(await prompts(page)).toEqual(['create'])
  })

  test('the account did not open: taps 120 and 300 ms after "Try again" came ask for nothing, and one press after its first second sends once', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?account=fail-once&openMs=300')
    await watchPrimary(page, 'Try again')
    // Each click that a button was given, by the button's words.
    await page.evaluate(() => {
      const given: string[] = []
      Object.assign(window, { __given: given })
      addEventListener(
        'click',
        (event) =>
          given.push(
            (event.target as Element).closest('button')?.innerText ?? ''
          ),
        { capture: true }
      )
    })
    const given = () =>
      page.evaluate(() => (window as unknown as { __given: string[] }).__given)
    await pressTip(page)
    await createPasskey(page)
    const again = sheet(page).getByRole('button', { name: 'Try again' })
    await untilAfterItCame(page, 0)
    const before = (await given()).length
    for (const after of [120, 300]) {
      await untilAfterItCame(page, after)
      await (
        await pointAt(page, again)
      )()
    }
    const held = (await sinceItCame(page)).presses
    // Only taps inside the second count as a proof.
    expect(held).toHaveLength(2)
    expect(held[1]).toBeLessThan(1_000)
    // And only taps that the button was given.
    expect((await given()).slice(before)).toEqual(['Try again', 'Try again'])
    // A held tap is not kept: its second over, nothing was asked for.
    await untilAfterItCame(page, 1_400)
    expect(await accountAsks(page)).toBe(1)
    await expect(again).toBeVisible()
    await (
      await pointAt(page, again)
    )()
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect((await sinceItCame(page)).presses[2]).toBeGreaterThanOrEqual(1_000)
    expect(await accountAsks(page)).toBe(2)
    expect(await prompts(page)).toEqual(['create'])
  })

  test('the sheet closes on the words it had, and never offers a passkey to a reader who has one', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    // Long enough that the sheet is gone before the failure opens it again:
    // `sheetUntilGone` ends only on a sheet that went away.
    await open(page, '?account=fail-once&openMs=1500')
    await pressTip(page)
    await expect(
      sheet(page).getByRole('button', { name: 'Create a passkey and tip $1' })
    ).not.toHaveAttribute('aria-busy', 'true')
    const first = sheetUntilGone(page)
    await createPasskey(page)
    // The passkey is made: "Waiting for your passkey" is the last it says.
    const made = await first
    expect(made.at(0)).toContain('Create a passkey and tip')
    expect(made.at(-1)).toContain('Waiting for your passkey')

    const again = sheet(page).getByRole('button', { name: /^Try again/ })
    // It came by itself, in the sheet that the failure opened: its first
    // second takes no press.
    await seenFirst(page, again)
    const second = sheetUntilGone(page)
    await again.tap()
    expect((await second).join(' | ')).not.toContain('Create a passkey')
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect(await prompts(page)).toEqual(['create'])
  })

  for (const [gift, words, primary] of [
    [
      'run-out',
      "Today's practice money has run out, so the tip was not sent.",
      'Keep reading',
    ],
    [
      'had-today',
      "This account already had today's practice money, so the tip was not sent.",
      'Keep reading',
    ],
    [
      'paused',
      'Practice money is paused right now, so the tip was not sent.',
      'Keep reading',
    ],
  ] as const) {
    test(`the gift refused (${gift}): the account is ready, never "Sent", and a way on`, async ({
      page,
      context,
      browserName,
    }) => {
      await authenticator(page, context, browserName)
      await open(page, `?gift=${gift}&openMs=300&giftMs=300`)
      await pressTip(page)
      await createPasskey(page)
      await expect(
        sheet(page).getByRole('heading', { name: 'Your account is ready' })
      ).toBeVisible()
      await expect(sheet(page)).toContainText(words)
      await expect(tipButton(page)).not.toContainText('Sent')
      // The bar says so once, with the tip button back.
      await expect(
        page.getByRole('alert').filter({ hasText: '$1 was not sent.' })
      ).toHaveCount(1)
      await expect(caption(page)).toContainText('132 tips')
      // One way on: keep reading. Add money would be practice money too.
      await expect(
        sheet(page).locator('.qt-newcomer__actions').getByRole('button')
      ).toHaveText([primary])
      await sheet(page).getByRole('button', { name: primary }).tap()
      await expect(sheet(page)).toHaveCount(0)
      await expect(page.locator('[data-fixture="add-money"]')).toHaveCount(0)
    })
  }

  test('a declined account retry keeps the fee explanation and stops the tip', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?gift=account-fee-once&openMs=300&giftMs=300')
    await pressTip(page)
    await createPasskey(page)
    const dialog = sheet(page)
    // "Try again" came by itself: its first second takes no press.
    await seenFirst(page, dialog.getByRole('button', { name: 'Try again' }))
    await dialog.getByRole('button', { name: 'Try again' }).tap()
    await expect(
      dialog.locator('.qt-newcomer__actions').getByRole('button')
    ).toHaveText(['Keep reading'])
    await expect(
      dialog.getByRole('heading', {
        level: 3,
        name: 'Your account did not open',
        exact: true,
      })
    ).toBeVisible()
    await expect(dialog).toContainText('Stellar testnet fees are higher')
    await expect(dialog).toContainText(
      'the tip was not sent. Your passkey is saved.'
    )
    await dialog.getByRole('button', { name: 'Keep reading' }).tap()
    await expect(dialog).toHaveCount(0)
    await expect(tipButton(page)).not.toContainText('Sent')
    await expect(caption(page)).toContainText('132 tips')
  })

  test('first gift on a connection at its limit shows the local reset and no second prompt', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?gift=connection-limit&openMs=300&giftMs=300')
    await pressTip(page)
    await createPasskey(page)
    await expect(
      sheet(page).getByRole('heading', { name: 'Your tip was not sent' })
    ).toBeVisible()
    const time = await page.evaluate(() =>
      new Date(Date.UTC(2026, 11, 22)).toLocaleTimeString(undefined, {
        hour: 'numeric',
        minute: '2-digit',
      })
    )
    await expect(sheet(page)).toContainText(
      'Your passkey is saved. Tip over another connection, such as mobile data, or here after'
    )
    await expect(sheet(page)).toContainText(/on December 2[12]\./)
    await expect(sheet(page)).toContainText(time)
    await expect(
      sheet(page).locator('.qt-newcomer__actions').getByRole('button')
    ).toHaveText(['Keep reading'])
    await sheet(page).getByRole('button', { name: 'Keep reading' }).tap()
    await expect(sheet(page)).toHaveCount(0)
    await expect(caption(page)).toContainText('132 tips')
    expect(await prompts(page)).toEqual(['create'])
  })

  test('practice money already on another phone: not sent, said plainly, keep reading', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?gift=elsewhere&openMs=300&giftMs=300')
    await pressTip(page)
    await createPasskey(page)
    await expect(sheet(page)).toContainText(
      "This account's practice money is ready on another phone, so the tip was not sent."
    )
    await expect(tipButton(page)).not.toContainText('Sent')
    await sheet(page).getByRole('button', { name: 'Keep reading' }).tap()
    await expect(sheet(page)).toBeHidden()
    await expect(caption(page)).toContainText('132 tips')
  })

  test('no answer from the gift: the bar keeps sending, asks again, and the tip is sent', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?gift=network-once&openMs=300&giftMs=300')
    await pressTip(page)
    await createPasskey(page)
    // No answer is not a refusal: nothing says the tip was not sent.
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    await expect(sheet(page)).toBeHidden()
    await expect(page.getByText('not sent')).toHaveCount(0)
    expect(await prompts(page)).toEqual(['create'])
  })

  test('offline when the sheet opens: says so, and asks again before any prompt', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?prepare=offline')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      'You are offline. Nothing was sent.'
    )
    await sheet(page).getByRole('button', { name: 'Try again' }).tap()
    await expect(
      sheet(page).getByRole('button', { name: /Create a passkey and tip \$1/ })
    ).toBeVisible()
    expect(await prompts(page)).toEqual([])
  })

  test('a second tab making the account: told so here, no prompt, then closes when it is done', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page)
    // Another tab, alive: its stamp, and the Web Lock it holds meanwhile.
    await page.evaluate(() => {
      localStorage.setItem(
        'quilltip:first-tip',
        JSON.stringify({ tab: 'another-tab', at: Date.now() })
      )
      void navigator.locks.request(
        'quilltip:first-tip',
        () => new Promise(() => {})
      )
    })
    await pressTip(page)
    await createPasskey(page)
    await expect(sheet(page)).toContainText(
      'A first tip is being set up in another Quilltip tab. Nothing is sent from this one.'
    )
    expect(await prompts(page)).toEqual([])
    // When the other tab finishes, this tab is signed in: the sheet closes
    // itself and the line stays chosen.
    await page.evaluate(() =>
      (window as unknown as { __fixtureSignIn: () => void }).__fixtureSignIn()
    )
    await expect(sheet(page)).toBeHidden()
    await expect(line(page)).toHaveAttribute('data-state', /chosen/)
  })

  test('by keyboard: the window closed without a passkey leaves the focus on the button', async ({
    page,
    context,
    browserName,
  }) => {
    const auth = await authenticator(page, context, browserName)
    await open(page)
    await pressTip(page)
    await auth.cancelNext()
    const primary = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(primary).not.toHaveAttribute('aria-busy', 'true')
    await primary.press('Enter')
    await expect(sheet(page)).toContainText('No account was made.')
    await expect(primary).toBeFocused()
  })

  test('by keyboard: when the pressed button goes with its view, the focus goes to a title in the sheet', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page)
    // Another tab has the first tip.
    await page.evaluate(() => {
      localStorage.setItem(
        'quilltip:first-tip',
        JSON.stringify({ tab: 'another-tab', at: Date.now() })
      )
      void navigator.locks.request(
        'quilltip:first-tip',
        () => new Promise(() => {})
      )
    })
    await pressTip(page)
    const primary = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(primary).not.toHaveAttribute('aria-busy', 'true')
    await primary.press('Enter')
    await expect(sheet(page)).toContainText(
      'A first tip is being set up in another Quilltip tab.'
    )
    await expect(primary).toHaveCount(0)
    await expect(
      sheet(page).getByRole('heading', { name: /^Tip this line/ })
    ).toBeFocused()
  })

  test('no first tip with a passkey now: says so, asks for no passkey, the other ways remain', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?mode=none')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      'Practice money is not available right now, so this tip needs a Stellar wallet.'
    )
    await expect(
      sheet(page).getByRole('button', { name: /Create a passkey/ })
    ).toHaveCount(0)
    // A wallet, or keep reading; then an existing account. No email form:
    // an email account cannot lead to this tip without a wallet.
    await expect(
      sheet(page).locator('.qt-newcomer__actions').getByRole('button')
    ).toHaveText(['Create account, then wallet', 'Keep reading'])
    await expect(
      sheet(page).getByRole('button', { name: 'I have an account' })
    ).toBeVisible()
    await expect(
      sheet(page).getByRole('button', { name: /email/ })
    ).toHaveCount(0)
    await sheet(page).getByRole('button', { name: 'Keep reading' }).tap()
    await expect(sheet(page)).toBeHidden()
    expect(await prompts(page)).toEqual([])
  })

  test('at 320 the wallet way says its whole name', async ({
    page,
    context,
    browserName,
  }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await authenticator(page, context, browserName)
    await open(page, '?mode=none')
    await pressTip(page)
    const button = sheet(page)
      .getByRole('button', { name: 'Create account, then wallet' })
      .filter({ visible: true })
    await expect(button).toHaveCount(1)
    const cut = await button
      .locator('.qt-button__label')
      .evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(cut).toBeLessThanOrEqual(0)
  })

  test('a browser that cannot hold a practice key: a wallet or Keep reading, no passkey, the line still chosen', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?keys=no')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      'This browser cannot tip with practice money, so this tip needs a Stellar wallet.'
    )
    await expect(
      sheet(page).locator('.qt-newcomer__actions').getByRole('button')
    ).toHaveText(['Create account, then wallet', 'Keep reading'])
    await sheet(page).getByRole('button', { name: 'Keep reading' }).tap()
    await expect(sheet(page)).toBeHidden()
    await expect(line(page)).toHaveAttribute('data-state', /chosen/)
    expect(await prompts(page)).toEqual([])
  })

  test('signed in, practice money never started: the same start, no passkey, and the tip is sent', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    // A passkey's challenge would take its time: this start needs none, so
    // its button comes with the offer.
    await open(page, '?scenario=gift-not-started&giftMs=300&prepareMs=1500')
    await pressTip(page)
    const primary = sheet(page).getByRole('button', {
      name: 'Get $5 and tip $1',
    })
    await expect(primary).toBeVisible()
    // True for someone who has an account.
    await expect(sheet(page).locator('.qt-newcomer__notice')).toHaveText(
      'Your account is ready. Quilltip gives you $5 of practice money. This $1 comes out of it, and the rest is ready to tip from this phone.'
    )
    // It came by itself where its placeholder stood: its first second takes
    // no press.
    await seenFirst(page, primary)
    await primary.tap()
    await expect(sheet(page)).toBeHidden()
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    expect(await prompts(page)).toEqual([])
  })

  test("signed in, the gift's button comes where its placeholder stood: taps 120 and 300 ms after it ask for no gift, and one press after its first second asks for one", async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    // The offer comes after every hold of the sheet's opening has ended.
    await open(page, '?scenario=gift-not-started&giftMs=300&offerMs=600')
    await watchPrimary(page, GIFT)
    await pressTip(page)
    const gift = sheet(page).getByRole('button', { name: GIFT })
    await untilAfterItCame(page, 0)
    const tap = await pointAt(page, gift)
    for (const after of [120, 300]) {
      await untilAfterItCame(page, after)
      await tap()
    }
    const held = (await sinceItCame(page)).presses
    // Only taps inside the second count as a proof.
    expect(held).toHaveLength(2)
    expect(held[1]).toBeLessThan(1_000)
    // A held tap is not kept: its second over, nothing was asked for.
    await untilAfterItCame(page, 1_400)
    expect(await giftAsks(page)).toBe(0)
    await expect(gift).toBeVisible()
    await tap()
    await expect(sheet(page)).toBeHidden()
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    expect((await sinceItCame(page)).presses[2]).toBeGreaterThanOrEqual(1_000)
    expect(await giftAsks(page)).toBe(1)
    expect(await prompts(page)).toEqual([])
  })

  for (const after of [120, 300])
    test(`signed in and offline at the opening: Enter on "Try again", and Enter again ${after} ms after the gift's button came under it, asks for no gift; Enter after its first second asks for one`, async ({
      page,
      context,
      browserName,
    }) => {
      await authenticator(page, context, browserName)
      await open(
        page,
        '?scenario=gift-not-started&prepare=offline&giftMs=300&offerMs=600'
      )
      await pressTip(page)
      await expect(sheet(page)).toContainText(
        'You are offline. Nothing was sent.'
      )
      const again = sheet(page).getByRole('button', { name: 'Try again' })
      const gift = sheet(page).getByRole('button', { name: GIFT })
      await expect(again).toBeVisible()
      await watchPrimary(page, GIFT)
      await again.focus()
      await page.keyboard.press('Enter')
      // The answer comes between the reader's two presses of Enter.
      await untilAfterItCame(page, after)
      await page.keyboard.press('Enter')
      const held = (await sinceItCame(page)).presses
      // Only a press inside the second counts as a proof.
      expect(held).toHaveLength(1)
      expect(held[0]).toBeLessThan(1_000)
      // A held press is not kept: its second over, nothing was asked for.
      await untilAfterItCame(page, 1_400)
      expect(await giftAsks(page)).toBe(0)
      await expect(gift).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(sheet(page)).toBeHidden()
      await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
      expect(await giftAsks(page)).toBe(1)
      expect(await prompts(page)).toEqual([])
    })

  test('signed in, the sheet open for four minutes: a press while the offer is read again sends the tip', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await page.clock.install()
    await open(page, '?scenario=gift-not-started&giftMs=300&offerMs=1500')
    await pressTip(page)
    const primary = sheet(page).getByRole('button', {
      name: 'Get $5 and tip $1',
    })
    await expect(primary).toBeVisible()
    await primary.focus()
    await page.clock.fastForward('04:01')
    // The offer is being read again: the button stands, with its focus.
    await expect(primary).toBeFocused()
    await primary.press('Enter')
    await expect(sheet(page)).toBeHidden({ timeout: 1_000 })
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    expect(await prompts(page)).toEqual([])
  })

  test('a session stored before the page reads it: the press makes no passkey and says so, and the tip goes on signed in', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?giftMs=300')
    await pressTip(page)
    const create = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(create).toBeVisible()
    await expect(create).not.toHaveAttribute('aria-busy', 'true')
    // Another tab signed in: the session is in this browser, and this
    // page has not read it yet.
    await page.evaluate(() =>
      (window as unknown as { __sessionStored: () => void }).__sessionStored()
    )
    await create.tap()
    await expect(sheet(page).locator('#qt-newcomer-note')).toHaveText(
      'You are already signed in. Nothing was sent.'
    )
    // No passkey was asked for, and none is offered again.
    expect(await prompts(page)).toEqual([])
    await expect(create).toBeHidden()
    await expect(
      sheet(page).getByRole('button', { name: 'Get $5 and tip $1' })
    ).toBeVisible()
    await signedInGoesOn(page)
    expect(await prompts(page)).toEqual([])
  })

  test('signed out elsewhere after the press was refused: the next press offers the passkey again, and it makes the account', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?giftMs=300&openMs=300')
    await pressTip(page)
    const create = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(create).not.toHaveAttribute('aria-busy', 'true')
    await page.evaluate(() =>
      (window as unknown as { __sessionStored: () => void }).__sessionStored()
    )
    await create.tap()
    const note = sheet(page).locator('#qt-newcomer-note')
    await expect(note).toHaveText(
      'You are already signed in. Nothing was sent.'
    )
    // The start's button changed its words by itself: its first second
    // takes no press.
    const gift = sheet(page).getByRole('button', { name: GIFT })
    await seenFirst(page, gift)
    // The other tab signs out: this press sends nothing, and the sheet
    // offers the passkey again, with no word of a sign-in.
    await page.evaluate(() =>
      (window as unknown as { __sessionGone: () => void }).__sessionGone()
    )
    await gift.tap()
    await expect(create).toBeVisible()
    await expect(note).toHaveText('')
    await expect(sheet(page)).not.toContainText(/sign in again/i)
    expect(await prompts(page)).toEqual([])
    await createPasskey(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect(await prompts(page)).toEqual(['create'])
  })

  test('signed out elsewhere after a refusal, with the sheet closed: it opens again on the passkey start', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?giftMs=300')
    await pressTip(page)
    const create = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(create).not.toHaveAttribute('aria-busy', 'true')
    await page.evaluate(() =>
      (window as unknown as { __sessionStored: () => void }).__sessionStored()
    )
    await create.tap()
    await expect(sheet(page).locator('#qt-newcomer-note')).toHaveText(
      'You are already signed in. Nothing was sent.'
    )
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toBeHidden()
    await page.evaluate(() =>
      (window as unknown as { __sessionGone: () => void }).__sessionGone()
    )
    await page.waitForTimeout(400)
    await pressTip(page)
    await expect(create).toBeVisible()
    await expect(sheet(page).locator('#qt-newcomer-note')).toHaveText('')
    expect(await prompts(page)).toEqual([])
  })

  test('a token the server rejected, stored with no refresh token: the passkey is made and the tip is sent', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?giftMs=300&openMs=300')
    await page.evaluate(() =>
      (
        window as unknown as { __rejectedTokenStored: () => void }
      ).__rejectedTokenStored()
    )
    await pressTip(page)
    await createPasskey(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    expect(await prompts(page)).toEqual(['create'])
  })

  test('the server finds a session at the finish: no account, the words say so, and no second passkey', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?create=signed-in&giftMs=300')
    await pressTip(page)
    await createPasskey(page)
    await expect(sheet(page).locator('#qt-newcomer-note')).toHaveText(
      'You are already signed in. Nothing was sent.'
    )
    await expect(
      sheet(page).getByRole('button', { name: /Create a passkey/ })
    ).toBeHidden()
    await signedInGoesOn(page)
    // The one passkey of the first press, and no other.
    expect(await prompts(page)).toEqual(['create'])
  })

  for (const size of ['100%', '200%'] as const)
    test(`"You are already signed in" at 320 wide in a wide font, ${size} text: the words are whole, with the button`, async ({
      page,
      context,
      browserName,
    }) => {
      await page.setViewportSize({
        width: 320,
        height: size === '200%' ? 844 : 640,
      })
      await authenticator(page, context, browserName)
      await open(page, '?giftMs=300')
      await setInAWideFont(page)
      if (size === '200%')
        await page.addStyleTag({
          content: 'html { font-size: 200% !important; }',
        })
      await pressTip(page)
      const create = sheet(page).getByRole('button', {
        name: /Create a passkey and tip \$1/,
      })
      await expect(create).not.toHaveAttribute('aria-busy', 'true')
      await page.evaluate(() =>
        (window as unknown as { __sessionStored: () => void }).__sessionStored()
      )
      await create.tap()
      const note = sheet(page).locator('#qt-newcomer-note')
      await expect(note).toHaveText(
        'You are already signed in. Nothing was sent.'
      )
      expect(await notWhole(note)).toEqual([])
      const primary = sheet(page).getByRole('button', {
        name: 'Get $5 and tip $1',
      })
      await primary.scrollIntoViewIfNeeded()
      await expect(primary).toBeInViewport({ ratio: 1 })
      await expect(note).toBeInViewport({ ratio: 1 })
    })

  test('a grant sent and not yet confirmed: adding the money, then Sent, never back', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?gift=pending-once&openMs=300&giftMs=300')
    await pressTip(page)
    await createPasskey(page)
    const seen = waitWordsSeen(page)
    await expect(tipButton(page)).toContainText('Adding your practice money')
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    forwardOnly(await seen)
    expect(await prompts(page)).toEqual(['create'])
  })
})

test.describe('above what a first tip can be', () => {
  test('$50 pressed: kept as asked, no primary, the limit said, a way back', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?data=worst&amount=most')
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$50/)
    await page.waitForTimeout(400)
    await tipButton(page).tap()
    const primary = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$50/,
    })
    await expect(primary).toHaveAttribute('aria-disabled', 'true')
    await expect(sheet(page)).toContainText('A first tip can be up to $5.')
    // No sum this tip would take is stated.
    await expect(sheet(page).locator('.qt-newcomer__notice')).toHaveText(
      'A passkey gives you a Quilltip account and $5 of practice money.'
    )
    // A press on it does nothing (Playwright refuses to tap a control
    // marked unavailable, so the click is sent to it directly).
    await primary.dispatchEvent('click')
    expect(await prompts(page)).toEqual([])
    await sheet(page).getByRole('button', { name: 'Change the amount' }).tap()
    await expect(sheet(page)).toBeHidden()
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$50/)
  })
})

test.describe('the other ways in', () => {
  test('"I have an account" opens sign-in, with the tip kept', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page)
    await pressTip(page)
    await sheet(page).getByRole('button', { name: 'I have an account' }).tap()
    await expect(page.locator('[data-fixture="sign-in"]')).toHaveAttribute(
      'data-mode',
      'sign-in'
    )
    // The sign-in sheet keeps the tip's title (the first sheet may still be
    // leaving behind it).
    await expect(
      page
        .getByRole('dialog', { name: 'Tip this line $1' })
        .filter({ has: page.locator('[data-fixture="sign-in"]') })
    ).toBeVisible()
    expect(await prompts(page)).toEqual([])
  })

  test('"I have an account", then Escape: focus is back on the tip control that opened the sheet', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page)
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$1/)
    // By keyboard: the control focused, then Enter.
    await tipButton(page).focus()
    await page.keyboard.press('Enter')
    const have = sheet(page).getByRole('button', { name: 'I have an account' })
    await expect(have).toBeVisible()
    await have.tap()
    await expect(page.locator('[data-fixture="sign-in"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(tipButton(page)).toBeFocused()
  })

  test('"Create an account, then link a Stellar wallet": an account, then Add money for this tip', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page)
    await pressTip(page)
    await sheet(page)
      .getByRole('button', {
        name: 'Create an account, then link a Stellar wallet',
      })
      .tap()
    await expect(page.locator('[data-fixture="sign-in"]')).toHaveAttribute(
      'data-mode',
      'create'
    )
    await page.getByRole('button', { name: 'Finish signing in' }).tap()
    await expect(page.locator('[data-fixture="add-money"]')).toContainText(
      'need $1.00'
    )
    expect(await prompts(page)).toEqual([])
  })
})

test.describe('after the first tip', () => {
  test('the press states $5: $5 is sent, said once, and no figure shows before Sent', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?openMs=600&giftMs=600&acceptMs=1500')
    // Choose $5 on the bar, then tip.
    await page.locator('.qt-tip label').filter({ hasText: '$5' }).tap()
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$5/)
    await tipButton(page).tap()
    // The tip is the whole gift: no remainder is promised.
    await expect(sheet(page).locator('.qt-newcomer__notice')).toHaveText(
      'A passkey gives you a Quilltip account and $5 of practice money. This tip uses all of it.'
    )
    await createPasskey(page, /Create a passkey and tip \$5/)
    // Through the whole wait, the account's own handed-over sending
    // included, the bar's balance shows no figure.
    const seen: string[] = []
    for (let i = 0; i < 30; i++) {
      // The bar first, then the button: a sample counts only if the tip
      // was still not accepted after the bar was read.
      const bar = await page.locator('.qt-navbar').innerText()
      const words = await tipButton(page).innerText()
      if (/Sent/.test(words)) break
      seen.push(bar)
      await page.waitForTimeout(100)
    }
    expect(seen.length).toBeGreaterThan(5)
    for (const bar of seen) expect(bar).not.toContain('$')
    await expect(tipButton(page)).toContainText('Sent')
    await expect(tipButton(page)).toContainText('$5')
    await expect(caption(page)).toHaveText('132 tips · ≈ $0.00 ready to tip')
    await expect(
      page.getByRole('status').filter({ hasText: 'Sent $5 to Tomás Reyes' })
    ).toHaveCount(1)
    expect(await prompts(page)).toEqual(['create'])
  })

  test('the sixth press, when the gift is spent: "Add money to tip $1"', async ({
    page,
    context,
    browserName,
  }) => {
    test.slow()
    await authenticator(page, context, browserName)
    await open(page, '?openMs=100&giftMs=100&acceptMs=50')
    await pressTip(page)
    await createPasskey(page)
    for (const index of [6, 0, 1, 2]) {
      await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
      await expect(tipButton(page)).not.toContainText('Sent', {
        timeout: 5_000,
      })
      await page.locator(`[data-line="${index}"]`).tap()
      await pressTip(page)
    }
    await expect(caption(page)).toContainText('≈ $0.00 ready to tip', {
      timeout: 10_000,
    })
    await expect(tipButton(page)).toContainText('Add money to tip', {
      timeout: 5_000,
    })
    // A button that turned into another action holds presses a moment.
    await page.waitForTimeout(800)
    await tipButton(page).tap()
    await expect(
      page.getByRole('dialog', { name: 'Add money to tip $1.00' })
    ).toBeVisible()
    expect(await prompts(page)).toEqual(['create'])
  })
})

/** Every control on the sheet can be pressed, nothing scrolls sideways. */
/** Everything the tip button says from now on, in order. What it said while a
 * slow machine took a picture is read too. */
async function tipSays(page: Page) {
  await page.evaluate(() => {
    const said: string[] = []
    Object.assign(window, { __tipSaid: said })
    new MutationObserver(() => {
      const button = document.querySelector<HTMLElement>('.qt-tip__button')
      const words = button?.innerText.replace(/\s+/g, ' ').trim()
      if (words && words !== said.at(-1)) said.push(words)
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
  })
  return () =>
    page.evaluate(() =>
      (window as unknown as { __tipSaid: string[] }).__tipSaid.join(' | ')
    )
}

async function layoutHolds(page: Page, scope: Locator) {
  const width = page.viewportSize()!.width
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  expect(overflow).toBeLessThanOrEqual(0)
  for (const control of await scope.getByRole('button').all()) {
    const box = await control.boundingBox()
    if (!box) continue
    // 44 px, allowing for sub-pixel layout (43.99997 is 44).
    expect(box.height, await control.innerText()).toBeGreaterThanOrEqual(43.5)
    expect(box.x + box.width).toBeLessThanOrEqual(width + 1)
  }
}

test.describe('@layout', () => {
  for (const [what, query, chooseLine, heading] of [
    [
      'a writer tip with the longest name',
      '?data=worst',
      false,
      'Tip Aleksandra',
    ],
    ['the longest line and name', '?data=worst', true, 'Tip this line'],
    ['a right-to-left name', '?writer=rtl', true, 'Tip this line'],
    ['an address for a name', '?writer=unbroken', false, 'Tip the writer'],
    ['an emoji before the name', '?writer=emoji', false, 'Tip Mara'],
  ] as const)
    test(`worst case at 320 by 640, ${what}: nothing cut, every action on screen`, async ({
      page,
      context,
      browserName,
    }) => {
      await page.setViewportSize({ width: 320, height: 640 })
      await authenticator(page, context, browserName)
      await page.goto(`/tomas/ledger${query}`)
      if (chooseLine) await page.locator('[data-line="4"]').tap()
      await tipButton(page).tap()
      const primary = sheet(page).getByRole('button', {
        name: /Create a passkey and tip \$1/,
      })
      await expect(primary).toBeVisible()
      // The amount on the button is never cut.
      const cut = await primary.evaluate((button) => {
        const label = button.querySelector('.qt-button__label') ?? button
        return label.scrollWidth > label.clientWidth + 1
      })
      expect(cut).toBe(false)
      await expect(
        sheet(page).getByRole('heading', { name: heading, exact: true })
      ).toBeVisible()
      // The title is one line: it never grows the sheet.
      const titleRows = await sheet(page)
        .getByRole('heading', { name: heading, exact: true })
        .evaluate((el) =>
          Math.round(
            el.getBoundingClientRect().height /
              parseFloat(getComputedStyle(el).lineHeight)
          )
        )
      expect(titleRows).toBe(1)
      // Who the tip goes to is never cut, however long the name.
      const nameCut = await sheet(page)
        .locator('.qt-newcomer__to')
        .evaluate((el) => el.scrollHeight > el.clientHeight + 1)
      expect(nameCut).toBe(false)
      for (const part of [
        primary,
        sheet(page).getByRole('button', { name: 'I have an account' }),
      ])
        await expect(part).toBeInViewport({ ratio: 1 })
      await layoutHolds(page, sheet(page))
    })

  test('the start sheet and the main path fit at this width and theme', async ({
    page,
    context,
    browserName,
  }, info) => {
    await authenticator(page, context, browserName)
    await open(page, '?openMs=600&giftMs=600')
    await pressTip(page)
    const primary = sheet(page).getByRole('button', {
      name: /Create a passkey and tip \$1/,
    })
    await expect(primary).toBeVisible()
    await expect(primary).toBeInViewport({ ratio: 1 })
    await layoutHolds(page, sheet(page))
    await page.screenshot({ path: info.outputPath('start.png') })
    const said = await tipSays(page)
    await createPasskey(page)
    await expect.poll(said).toContain('Opening your account')
    await page.screenshot({ path: info.outputPath('taken.png') })
    await expect.poll(said, { timeout: 15_000 }).toContain('Sent')
    await page.waitForTimeout(900)
    await page.screenshot({ path: info.outputPath('sent.png') })
    await layoutHolds(page, page.locator('body'))
  })

  test('with reduced motion, the flood fades in place and the check comes', async ({
    page,
    context,
    browserName,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await authenticator(page, context, browserName)
    await open(page, '?openMs=200&giftMs=200')
    await pressTip(page)
    await createPasskey(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 15_000 })
    const bar = page
      .locator('.qt-line-motion[data-flood] .qt-line-motion__bar')
      .first()
    await expect(bar).toBeAttached()
    // Nothing rises: the bar is not scaled.
    expect(await bar.evaluate((el) => getComputedStyle(el).transform)).toBe(
      'none'
    )
    // The check is drawn from the icon sprite.
    const check = page.locator('[data-line="4"] .qt-mark__check svg')
    await expect(check).toBeVisible()
    await expect(check.locator('use')).toHaveAttribute(
      'href',
      /\/icons\.svg\?v=.+#qt-i-/
    )
    // And the sprite is served, so the check is drawn, not an empty box.
    const sprite = await page.request.get('/icons.svg')
    expect(sprite.ok()).toBe(true)
    expect(await sprite.text()).toContain('<symbol id="qt-i-')
  })
})

// The words a first tip is for, in the sheet: every one can be read, and
// reading them never moves the button or presses it.

const quote = (page: Page) => sheet(page).locator('.qt-newcomer__line')
const createButton = (page: Page) =>
  sheet(page).getByRole('button', { name: /Create a passkey and tip \$1/ })

/** The sheet open for the line of `query`. */
async function pressWords(page: Page, query: string) {
  await page.goto(`/tomas/ledger${query}`)
  // Chosen without a tap: the middle of a long line can be under the tip bar.
  await page
    .locator('[data-line="4"]')
    .evaluate((el) => (el as HTMLElement).click())
  // As on an article, nothing lies over the tip button.
  await expect
    .poll(() =>
      tipButton(page).evaluate((button) => {
        const { left, top, width, height } = button.getBoundingClientRect()
        const at = document.elementFromPoint(left + width / 2, top + height / 2)
        return button.contains(at)
          ? 'the button'
          : (at?.outerHTML.slice(0, 200) ?? 'nothing')
      })
    )
    .toBe('the button')
  await pressTip(page)
  await expect(createButton(page)).toBeVisible()
  await expect(sheet(page).locator('[data-unread]')).toHaveCount(0)
  await settledBox(createButton(page))
}

/** The chosen line as the article has it. */
const chosenOnPage = (page: Page) =>
  page.locator('[data-line="4"]').evaluate((el) => el.textContent)

/** The same, at this size of screen and text. */
async function openWords(
  page: Page,
  context: BrowserContext,
  browserName: string,
  query: string,
  { width = 360, height = 640, text = 100 } = {}
) {
  await page.setViewportSize({ width, height })
  await authenticator(page, context, browserName)
  if (text !== 100)
    await page.addInitScript((text) => {
      addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style')
        style.textContent = `html { font-size: ${text}% !important; }`
        document.head.append(style)
      })
    }, text)
  await pressWords(page, query)
}

/** Where the last words of the quote are: `true` when each corner of their
 * last row is on the screen, with nothing over it and no fade. */
const endIsRead = (page: Page) =>
  quote(page).evaluate((line) => {
    const words = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
    let last = words.nextNode() as Text
    for (let next = last as Text | null; next; next = words.nextNode() as Text)
      last = next
    const range = document.createRange()
    range.setStart(last, last.length - 5)
    range.setEnd(last, last.length)
    const at = [...range.getClientRects()].at(-1)!
    // From the top of a capital to the foot of a "p": some faces have a box
    // taller than their row.
    const half = parseFloat(getComputedStyle(line).fontSize) * 0.45
    const middle = (at.top + at.bottom) / 2
    return (
      !line.hasAttribute('data-more') &&
      [middle - half, middle + half].every((y) =>
        [at.left + 1, at.right - 1].every((x) => {
          const top = document.elementFromPoint(x, y)
          return top !== null && line.contains(top)
        })
      )
    )
  })

/** What the page asks of the system and the network from now on, and whether
 * the sheet still waits for a press. */
function watchSends(page: Page) {
  const requests: string[] = []
  page.on('request', (request) => {
    if (!/\/(fonts|icons\.svg)/.test(request.url()))
      requests.push(request.url())
  })
  return async () => {
    // A press that was taken shows at once, or after the double-tap wait.
    await page.waitForTimeout(500)
    expect(await prompts(page)).toEqual([])
    expect(requests).toEqual([])
    await expect(createButton(page)).toBeVisible()
    await expect(createButton(page)).not.toHaveAttribute('aria-busy', 'true')
    await expect(tipButton(page)).not.toContainText(/Sending|Sent|Opening/)
  }
}

test.describe('the chosen words in the sheet', () => {
  test('the page and the sheet are drawn in Literata, as an article is', async ({
    page,
    context,
    browserName,
  }) => {
    await page.goto('/tomas/ledger')
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.fonts]
            .filter((font) => /^["']?Literata Fixture["']?$/.test(font.family))
            .map((font) => font.status)
        )
      )
      .toEqual(['loaded'])
    await openWords(page, context, browserName, '?words=twin')
    const rows = () =>
      page.evaluate(() =>
        ['[data-line="4"]', '.qt-newcomer__line'].map((name) => {
          const words = document.createRange()
          words.selectNodeContents(document.querySelector(name)!)
          return [...words.getClientRects()].map(({ width, height }) => [
            width,
            height,
          ])
        })
      )
    // The same letters as the font's own file draws: no other serif has them.
    const drawn = await rows()
    await setReadingFace(page)
    await drawnFrame(page)
    expect(await rows()).toEqual(drawn)
  })

  for (const [name, width, height, text, words = 'longest', length = 0] of [
    ['320', 320, 640, 100],
    ['360', 360, 640, 100],
    ['390', 390, 844, 100],
    ['a desktop', 1280, 800, 100],
    ['a phone on its side', 740, 360, 100],
    ['320 with text at 200%', 320, 640, 200],
    ['390 with text at 200%', 390, 844, 200],
    ['390, 1,489 characters', 390, 844, 100, 'real', 1489],
    ['390, 5,000 characters', 390, 844, 100, 'most', 5000],
    ['320 with text at 200%, 1,489 characters', 320, 640, 200, 'real', 1489],
    ['320 with text at 200%, 5,000 characters', 320, 640, 200, 'most', 5000],
  ] as [string, number, number, number, string?, number?][])
    test(`the longest words can be read to the end, and the button stays where it is, at ${name}`, async ({
      page,
      context,
      browserName,
    }) => {
      await openWords(page, context, browserName, `?words=${words}`, {
        width,
        height,
        text,
      })
      const nothingSent = watchSends(page)
      // Every word of it, and the reader can tell that more is under it.
      const shown = await quote(page).innerText()
      expect(shown).toBe(await chosenOnPage(page))
      if (length) expect(shown).toHaveLength(length)
      else expect(shown).toMatch(/^She wrote .* the book for good\.$/)
      await expect(quote(page)).toHaveAttribute('data-more', '')
      expect(await endIsRead(page)).toBe(false)
      const rows = await quote(page).evaluate(
        (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)
      )
      expect(rows).toBeGreaterThanOrEqual(2.95)
      const roomy = text === 100 && height > 600
      const kept = [
        sheet(page).getByRole('heading', { name: 'Tip this line' }),
        sheet(page).locator('.qt-newcomer__notice'),
        createButton(page),
        sheet(page).getByRole('button', { name: 'I have an account' }),
      ]
      // The sheet's own edge takes the top of the name's row, never of a letter.
      const to = sheet(page).getByText('to Tomás Reyes')
      if (roomy) {
        await expect(to).toBeInViewport({ ratio: 0.8 })
        for (const part of kept) await expect(part).toBeInViewport({ ratio: 1 })
      }
      // Large text: the reader brings the words up first.
      else await quote(page).evaluate((el) => el.scrollIntoView())
      const before = await createButton(page).boundingBox()
      const at = (await quote(page).boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + 20)
      // As far as there are words, and no more: the sheet would go on.
      const left = () =>
        quote(page).evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop
        )
      // A very long line: most of the way at once, the last of it by wheel.
      if (length)
        await quote(page).evaluate((el) =>
          el.scrollTo(0, el.scrollHeight - el.clientHeight - 600)
        )
      while ((await left()) > 1) {
        await page.mouse.wheel(0, Math.min(await left(), 700))
        // WebKit eases a wheel.
        await page.waitForTimeout(400)
      }
      expect(await endIsRead(page)).toBe(true)
      if (roomy) {
        await expect(to).toBeInViewport({ ratio: 0.8 })
        for (const part of kept) await expect(part).toBeInViewport({ ratio: 1 })
        expect(await createButton(page).boundingBox()).toEqual(before)
      }
      await layoutHolds(page, sheet(page))
      await nothingSent()
      // The button is the next thing to reach, whole on the screen.
      await createButton(page).scrollIntoViewIfNeeded()
      await expect(createButton(page)).toBeInViewport({ ratio: 1 })
      await createPasskey(page)
      await expect.poll(() => prompts(page)).toEqual(['create'])
    })

  for (const [name, query, last, rtl] of [
    ['repeated', '?words=repeated', 'The last time, it was open.', false],
    ['Arabic', '?words=arabic', 'ثم أغلقت الدفتر إلى الأبد.', true],
    ['Japanese', '?words=japanese', 'そして帳面を閉じた。', false],
    ['unbroken', '?words=unbroken', 'the-end', false],
  ] as const)
    test(`${name} words are whole, in their own direction, and read to the end by keyboard`, async ({
      page,
      context,
      browserName,
    }) => {
      await openWords(page, context, browserName, query)
      const nothingSent = watchSends(page)
      const words = await quote(page).innerText()
      expect(words).toBe(await chosenOnPage(page))
      expect(words.endsWith(last)).toBe(true)
      expect(
        await quote(page).evaluate((el) => ({
          sideways: el.scrollWidth > el.clientWidth,
          rtl: getComputedStyle(el).direction === 'rtl',
        }))
      ).toEqual({ sideways: false, rtl })
      const before = await createButton(page).boundingBox()
      await expect(quote(page)).toHaveAttribute('tabindex', '0')
      await expect(
        sheet(page).getByRole('group', { name: 'The words you chose' })
      ).toHaveText(await quote(page).innerText())
      await expect(async () => {
        await page.keyboard.press('Tab')
        await expect(quote(page)).toBeFocused({ timeout: 100 })
      }).toPass()
      expect(
        await quote(page).evaluate((el) => {
          const { outlineStyle, outlineWidth } = getComputedStyle(el)
          return outlineStyle !== 'none' && parseFloat(outlineWidth) >= 2
        })
      ).toBe(true)
      await expect(async () => {
        await page.keyboard.press('ArrowDown', { delay: 100 })
        expect(await endIsRead(page)).toBe(true)
      }).toPass({ timeout: 30_000 })
      // Keys on the words press nothing.
      await page.keyboard.press('Enter')
      await page.keyboard.press('Space', { delay: 100 })
      await expect(quote(page)).toBeFocused()
      expect(await createButton(page).boundingBox()).toEqual(before)
      await nothingSent()
    })

  for (const [name, query, last, rtl] of [
    ['a question in quote marks', '?words=asked', '…', false],
    ['an Arabic question', '?words=arabicAsked', '؟', true],
    ['Arabic with English in it', '?words=arabicMixed', '!', true],
    ['English with Arabic in it', '?words=mixed', '.', false],
  ] as const)
    test(`${name}: the sheet shows the words of the page, with the last mark at their end`, async ({
      page,
      context,
      browserName,
    }) => {
      await openWords(page, context, browserName, query)
      const words = await quote(page).innerText()
      expect(words).toBe(await chosenOnPage(page))
      expect(words.endsWith(last)).toBe(true)
      await expect(quote(page)).not.toHaveAttribute('data-more')
      expect(await endIsRead(page)).toBe(true)
      // The mark is after the letter before it, in the way the words run.
      expect(
        await quote(page).evaluate((line) => {
          const text = line.querySelector('span')!.firstChild as Text
          const left = (at: number) => {
            const range = document.createRange()
            range.setStart(text, at)
            range.setEnd(text, at + 1)
            return range.getBoundingClientRect().left
          }
          return left(text.length - 1) < left(text.length - 2)
        })
      ).toBe(rtl)
    })

  test('two lines with the same first three rows are told apart without a scroll', async ({
    page,
    context,
    browserName,
  }) => {
    const shown = () =>
      quote(page).evaluate((line) => {
        const text = line.querySelector('span')!.firstChild as Text
        const box = line.getBoundingClientRect()
        const row = parseFloat(getComputedStyle(line).lineHeight)
        const range = document.createRange()
        let end = 0
        for (; end < text.length; end++) {
          range.setStart(text, end)
          range.setEnd(text, end + 1)
          // Letters that the fade over the last row leaves at least half.
          const { top, bottom } = range.getBoundingClientRect()
          if ((top + bottom) / 2 > box.bottom - row / 2) break
        }
        return text.data.slice(0, end)
      })
    await openWords(page, context, browserName, '?long=1&words=')
    const one = await shown()
    await pressWords(page, '?words=twin')
    const other = await shown()
    expect(one).toContain('on a string')
    expect(other).toContain('on a nail')
  })

  test('a sheet with long words opens with the focus where a short line has it, and Enter presses nothing', async ({
    page,
    context,
    browserName,
  }) => {
    const focused = () =>
      page.evaluate(() => {
        const at = document.activeElement as HTMLElement
        return `${at.tagName} ${at.innerText}`
      })
    await openWords(page, context, browserName, '?words=')
    const short = await focused()
    expect(short).toBe('H2 Tip this line')
    await pressWords(page, '?words=longest')
    expect(await focused()).toBe(short)
    const nothingSent = watchSends(page)
    await page.keyboard.press('Enter')
    await nothingSent()
    expect(await focused()).toBe(short)
  })

  test('a swipe or a drag over the words that ends on the button sends nothing', async ({
    page,
    context,
    browserName,
  }) => {
    await openWords(page, context, browserName, '?words=longest')
    const nothingSent = watchSends(page)
    const from = (await quote(page).boundingBox())!
    const to = (await createButton(page).boundingBox())!
    const x = from.x + from.width / 2
    const end = to.y + to.height / 2
    // The mouse: down on the words, up on the button, both ways.
    for (const [start, stop] of [
      [from.y + 20, end],
      [end, from.y + 20],
    ] as const) {
      await page.mouse.move(x, start)
      await page.mouse.down()
      await page.mouse.move(x, stop, { steps: 8 })
      await page.mouse.up()
      await nothingSent()
    }
    if (browserName !== 'chromium') return
    // A finger, through the browser's own touch protocol.
    const cdp = await context.newCDPSession(page)
    const swipe = async (start: number, stop: number) => {
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', y: number) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{ x, y }],
        })
      await send('touchStart', start)
      for (let i = 1; i <= 10; i++) {
        await send('touchMove', start + ((stop - start) * i) / 10)
        await page.waitForTimeout(16)
      }
      await send('touchEnd', stop)
      await page.waitForTimeout(300)
    }
    const scrolled = () => quote(page).evaluate((el) => el.scrollTop)
    await swipe(from.y + from.height - 10, from.y + 10)
    const down = await scrolled()
    expect(down).toBeGreaterThan(0)
    await nothingSent()
    // Back up through the words, and off them onto the button.
    await swipe(from.y + 10, end)
    expect(await scrolled()).toBeLessThan(down)
    await nothingSent()
    // And from the button up over the words.
    await swipe(end, from.y + 10)
    await nothingSent()
  })

  for (const [width, height] of [
    [360, 640],
    [390, 844],
  ] as const)
    test(`the open sheet changes under long words at ${width} by ${height}: the button and the reader’s place in the words stay`, async ({
      page,
      context,
      browserName,
    }) => {
      await page.setViewportSize({ width, height })
      const auth = await authenticator(page, context, browserName)
      const show = async (query: string) => {
        await page.goto(`/tomas/ledger${query}`)
        await page
          .locator('[data-line="4"]')
          .evaluate((el) => (el as HTMLElement).click())
        await pressTip(page)
        await expect(quote(page)).toHaveAttribute('data-more', '')
      }
      const primary = sheet(page).locator('.qt-newcomer__actions .qt-button')
      /** The button, and the first row the reader sees, halfway into the words. */
      const places = async () => ({
        button: await settledBox(primary.first()),
        words: await quote(page).evaluate((el) => ({
          top: el.getBoundingClientRect().top,
          read: el.scrollTop,
        })),
      })
      const readOn = () =>
        quote(page).evaluate((el) =>
          el.scrollTo(0, Math.floor((el.scrollHeight - el.clientHeight) / 2))
        )

      // The offer comes late.
      await show('?words=longest&offer=held')
      await expect(sheet(page).locator('[data-unread]')).toHaveCount(1)
      await readOn()
      let before = await places()
      expect(before.words.read).toBeGreaterThan(40)
      await letOfferGo(page)
      await expect(sheet(page)).toContainText('$5 of practice money')
      expect(await places()).toEqual(before)

      // The passkey is cancelled: a sentence comes above the button.
      await auth.cancelNext()
      await createPasskey(page)
      const none = sheet(page).getByText(
        'No account was made. Nothing was sent.'
      )
      await expect(none).toBeVisible()
      expect(await places()).toEqual(before)
      await expect(none).toBeInViewport({ ratio: 1 })

      // Nobody answers the next one: more words, and other buttons under it.
      await auth.ignoreNext()
      await createPasskey(page)
      await expect(sheet(page).getByText(/^Still waiting\./)).toBeVisible({
        timeout: 10_000,
      })
      // The button is busy now. It gives the 8 px its taller neighbours take, as
      // over a short line; on the small screen the sentence can take more.
      const asked = await places()
      expect(asked.words).toEqual(before.words)
      if (height > 800)
        expect(before.button!.y - asked.button!.y).toBeCloseTo(8, 0)
      else await expect(primary.first()).toBeInViewport({ ratio: 1 })
      await sheet(page).getByRole('button', { name: 'Cancel' }).tap()
      await expect(none).toBeVisible()
      expect(await places()).toEqual(before)
      expect(await prompts(page)).toEqual(['create', 'create'])

      // Offline, then Try again: the sentence goes, and the words get its room.
      await show('?words=longest&prepare=offline')
      await expect(sheet(page)).toContainText(
        'You are offline. Nothing was sent.'
      )
      await readOn()
      before = await places()
      await sheet(page).getByRole('button', { name: 'Try again' }).tap()
      await expect(createButton(page)).toBeVisible()
      // Its longer words can take two rows in a wide font: it grows upward,
      // and its lower edge stays.
      const after = await places()
      expect(after.words).toEqual(before.words)
      expect(after.button!.y + after.button!.height).toBeCloseTo(
        before.button!.y + before.button!.height,
        1
      )
      // Every word can still be read.
      await quote(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
      await expect.poll(() => endIsRead(page)).toBe(true)
      expect(await prompts(page)).toEqual([])
    })

  test('a reading font that comes late moves no button, and the end is still read', async ({
    page,
    context,
    browserName,
  }) => {
    let letFontGo = () => {}
    const held = new Promise<void>((resolve) => (letFontGo = resolve))
    await page.route('**/fonts/literata-latin-normal.woff2?late', async (r) => {
      await held
      await r.continue()
    })
    await openWords(page, context, browserName, '?words=longest')
    // A face much wider than the one the words stand in until it is here.
    await page.addStyleTag({
      content: `@font-face { font-family: Late; font-display: swap; size-adjust: 112%;
          src: url('/fonts/literata-latin-normal.woff2?late') format('woff2'); font-weight: 400 700; }
        .qt-newcomer__line { font-family: Late, Arial !important; }`,
    })
    const tall = () => quote(page).evaluate((el) => el.scrollHeight)
    const before = await settledBox(createButton(page))
    const first = await tall()
    letFontGo()
    await expect.poll(tall).toBeGreaterThan(first)
    expect(await settledBox(createButton(page))).toEqual(before)
    await expect(quote(page)).toHaveAttribute('tabindex', '0')
    await quote(page).evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await expect.poll(() => endIsRead(page)).toBe(true)
  })

  test('on a wide screen the words stand in the face the article has loaded, and the button keeps its place', async ({
    page,
    context,
    browserName,
  }) => {
    // This sheet is in the middle: a face that came late would change its
    // height and move the button.
    await openWords(page, context, browserName, '?words=twin', {
      width: 1440,
      height: 900,
    })
    const face = (of: Locator) =>
      of.evaluate((el) => {
        const { fontFamily, fontStyle, fontWeight } = getComputedStyle(el)
        const first = (names: string) =>
          names.split(',')[0]!.replaceAll(/["']/g, '').trim()
        return {
          fontFamily,
          fontStyle,
          fontWeight,
          here: [...document.fonts].some(
            (font) =>
              first(font.family) === first(fontFamily) &&
              font.style === fontStyle &&
              font.status === 'loaded'
          ),
          allHere: document.fonts.check(
            `${fontStyle} ${fontWeight} 20px ${fontFamily}`,
            el.textContent ?? ''
          ),
        }
      })
    const before = await createButton(page).boundingBox()
    const inSheet = await face(quote(page))
    expect(inSheet).toMatchObject({ here: true, allHere: true })
    expect(await face(page.locator('[data-line="4"]'))).toEqual(inSheet)
    await page.evaluate(() => document.fonts.ready)
    expect(await settledBox(createButton(page))).toEqual(before)
  })

  for (const [name, text, style] of [
    ['with text at 200%', 200, ''],
    // Literata's letters are taller than this row by several pixels.
    ['in a face taller than its row', 100, 'line-height: 1.1 !important;'],
  ] as const)
    test(`a line of one row ${name} has no fade, no scroll and no keyboard stop`, async ({
      page,
      context,
      browserName,
    }) => {
      await openWords(page, context, browserName, '?words=row', {
        width: 320,
        height: 640,
        text,
      })
      if (style)
        await page.addStyleTag({ content: `.qt-newcomer__line { ${style} }` })
      await expect(quote(page)).toHaveText('It rained.')
      expect(
        await quote(page).evaluate(
          (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)
        )
      ).toBeCloseTo(1, 1)
      // Where the row begins within a pixel changes how its box is rounded.
      for (const px of [0, 0.25, 0.5, 0.75]) {
        await quote(page).evaluate((line, px) => {
          line.style.marginBlockStart = `${px}px`
          line.dispatchEvent(new Event('scroll'))
        }, px)
        await drawnFrame(page)
        for (const mark of ['data-more', 'tabindex', 'role', 'aria-label'])
          await expect(quote(page), `${mark}, at ${px}`).not.toHaveAttribute(
            mark
          )
      }
      expect(await endIsRead(page)).toBe(true)
    })

  test('a line that fits is whole, with no scroll and no keyboard stop', async ({
    page,
    context,
    browserName,
  }) => {
    await openWords(page, context, browserName, '?words=')
    await expect(quote(page)).toHaveText(LINE)
    await expect(quote(page)).not.toHaveAttribute('tabindex')
    await expect(quote(page)).not.toHaveAttribute('role')
    await expect(quote(page)).not.toHaveAttribute('data-more')
    expect(await endIsRead(page)).toBe(true)
    // Larger text while the sheet is open: now it scrolls, and says so.
    await page.addStyleTag({
      content: '.qt-newcomer__line { font-size: 5rem !important; }',
    })
    await expect(quote(page)).toHaveAttribute('tabindex', '0')
    await expect(quote(page)).toHaveAttribute('data-more', '')
  })
})

const READY_HERE =
  'You are signed in. Your practice money is ready to tip on this phone.'
const READY_NOTE = 'Your practice money is ready to tip on this phone.'
const keyAsks = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __keyAsks?: number }).__keyAsks ?? 0
  )
const keyAnswers = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __keyAnswers?: number }).__keyAnswers ?? 0
  )

test.describe('a reader on another phone', () => {
  test('practice money: no sheet, no prompt, and that press sends the tip', async ({
    page,
    context,
    browserName,
  }) => {
    const auth = await authenticator(page, context, browserName)
    await auth.seed()
    await open(page, '?scenario=new-phone&keyMs=800')
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sending')
    await expect(sheet(page)).toHaveCount(0)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    await expect(sheet(page)).toHaveCount(0)
    // The key came with this press: said once, with the Sent result.
    await expect(page.getByText(READY_NOTE, { exact: true })).toHaveCount(1)
    await expect(caption(page)).toHaveText('132 tips · ≈ $2.00 ready to tip')
    await expect(line(page)).toHaveAttribute('data-state', /mine/)
    expect(await prompts(page)).toEqual([])
    // The next tip from this phone says nothing more about it.
    await expect(page.getByText(READY_NOTE)).toHaveCount(0, {
      timeout: 10_000,
    })
    await page.locator('[data-line="6"]').tap()
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$1/)
    await tipButton(page).tap()
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    await expect(page.getByText(READY_NOTE)).toHaveCount(0)
  })

  test('"I have an account": signed in, told once, and the next press sends from practice money', async ({
    page,
    context,
    browserName,
  }) => {
    const auth = await authenticator(page, context, browserName)
    await auth.seed()
    await open(page, '?scenario=other-phone&keyMs=300')
    await pressTip(page)
    await sheet(page).getByRole('button', { name: 'I have an account' }).tap()
    await page
      .locator('[data-fixture="sign-in"]')
      .getByRole('button', { name: 'Finish signing in' })
      .tap()
    // Once, above the dock, after the sign-in sheet has gone.
    await expect(page.getByText(READY_HERE)).toHaveCount(1)
    await expect(sheet(page)).toHaveCount(0)
    // The tip waited for its own press, and that press sends.
    await expect(caption(page)).toHaveText('132 tips · ≈ $3.00 ready to tip')
    await pressTip(page)
    await expect(sheet(page)).toHaveCount(0)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    await expect(caption(page)).toHaveText('132 tips · ≈ $2.00 ready to tip')
    // The sign-in stand-in makes no prompt (the real one is one); nothing
    // else asked for the passkey.
    expect(await prompts(page)).toEqual([])
  })

  test('"I have an account", asked as the product asks: one key request, over HTTP with the stored token of the reader who signed in', async ({
    page,
    context,
    browserName,
  }) => {
    const auth = await authenticator(page, context, browserName)
    await auth.seed()
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'POST',
    }
    const asked: {
      path: string
      bearer: string | null
      extractable?: boolean
    }[] = []
    await page.route('https://newcomer-fixture.invalid/api/action', (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers: cors })
      const body = request.postDataJSON() as {
        path: string
        args?: { extractable?: boolean }[]
      }
      asked.push({
        path: body.path,
        bearer: request.headers()['authorization'] ?? null,
        extractable: body.args?.[0]?.extractable,
      })
      return route.fulfill({
        status: 200,
        headers: { ...cors, 'content-type': 'application/json' },
        body: JSON.stringify({ status: 'success', value: null }),
      })
    })
    await open(page, '?scenario=other-phone&key=live')
    await pressTip(page)
    await sheet(page).getByRole('button', { name: 'I have an account' }).tap()
    await page
      .locator('[data-fixture="sign-in"]')
      .getByRole('button', { name: 'Finish signing in' })
      .tap()
    await expect(page.getByText(READY_HERE)).toHaveCount(1)
    expect(asked).toEqual([
      {
        path: 'practice:grantKey',
        bearer: expect.stringMatching(/^Bearer fixture\./),
        extractable: false,
      },
    ])
  })

  test('past the renewal window: one passkey confirmation, the sheet never shows the start, and the next press sends', async ({
    page,
    context,
    browserName,
  }) => {
    const auth = await authenticator(page, context, browserName)
    await auth.seed()
    await open(page, '?scenario=new-phone&key=sign-in-again&keyMs=300')
    // Every view the sheet draws, from here on.
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { __views: string[] }).__views = seen
      // An open sheet with no view drawn counts as 'empty'.
      new MutationObserver(() => {
        const dialog = document.querySelector('[role="dialog"], dialog[open]')
        if (!dialog) return
        const view =
          dialog.querySelector('[data-view]')?.getAttribute('data-view') ??
          'empty'
        if (seen.at(-1) !== view) seen.push(view)
      }).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      })
    })
    await pressTip(page)
    await expect(
      sheet(page).getByRole('heading', { name: 'Confirm it’s you' })
    ).toBeVisible()
    await sheet(page)
      .getByRole('button', { name: 'Confirm with passkey' })
      .tap()
    await expect(sheet(page)).toHaveCount(0)
    const views = await page.evaluate(
      () => (window as unknown as { __views: string[] }).__views
    )
    const signIns = await page.evaluate(
      () =>
        (window as unknown as { __renewalSignIns?: number }).__renewalSignIns
    )
    // No view but the renewal one is ever drawn (before it, the sheet may
    // draw nothing for a frame), and nothing after it until it is gone.
    expect({
      named: views.filter((view) => view !== 'empty'),
      fromRenewal: views.slice(views.indexOf('refused')),
      signIns,
    }).toEqual({ named: ['refused'], fromRenewal: ['refused'], signIns: 1 })
    // The tip waited for its own press: it sends now (pressed as a person
    // would, past the shell's hold on a press just after a sheet closes).
    await page.waitForTimeout(600)
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
  })

  test('the key did not come: nothing sent, said once, and the next press tries again', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=new-phone&key=fail-once&keyMs=300')
    await pressTip(page)
    await expect(
      page.getByRole('alert').filter({ hasText: '$1 was not sent.' })
    ).toHaveCount(1)
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$1/)
    await expect(caption(page)).toContainText('132 tips')
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    expect(await prompts(page)).toEqual([])
  })

  test('an ended key is renewed out of sight at app open: one tap, no prompt, no words', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=renew&keyMs=300')
    // Asked once, in the background, and answered before any press.
    await expect.poll(() => keyAnswers(page)).toBe(1)
    await expect(caption(page)).toHaveText('132 tips · ≈ $4.00 ready to tip')
    await expect(tipButton(page)).toHaveText(/Tip this line\s*\$1/)
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    // The press asked nothing more, and nothing was said about the key.
    expect(await keyAsks(page)).toBe(1)
    await expect(page.getByText(READY_HERE)).toHaveCount(0)
    await expect(page.getByText(READY_NOTE, { exact: true })).toHaveCount(0)
    await expect(sheet(page)).toHaveCount(0)
    expect(await prompts(page)).toEqual([])
  })

  test('a press while the quiet renewal is still asking waits for the same key', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=renew&keyMs=2000')
    await expect.poll(() => keyAsks(page)).toBe(1)
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sending')
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    expect(await keyAsks(page)).toBe(1)
    await expect(page.getByText(READY_NOTE, { exact: true })).toHaveCount(0)
  })

  test('a key that ends within a day is renewed ahead, with nothing shown', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=renew-soon&keyMs=300')
    await expect.poll(() => keyAsks(page)).toBe(1)
    await expect(sheet(page)).toHaveCount(0)
    await expect(page.getByText(READY_NOTE, { exact: true })).toHaveCount(0)
    await expect(page.locator('.qt-toast')).toHaveCount(0)
  })

  test('the quiet renewal did not land: the press brings the key, still with no words', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=renew&key=fail-once&keyMs=300')
    // The quiet renewal answered (refused) before the press.
    await expect.poll(() => keyAnswers(page)).toBe(1)
    await pressTip(page)
    await expect(tipButton(page)).toContainText('Sending')
    await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
    expect(await keyAsks(page)).toBe(2)
    await expect(page.getByText(READY_NOTE, { exact: true })).toHaveCount(0)
    await expect(sheet(page)).toHaveCount(0)
    expect(await prompts(page)).toEqual([])
  })

  test('refused at the press (a third new phone today): its own sentence, and tomorrow', async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=new-phone&key=phones-today&keyMs=300')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      'Practice money works on two new phones a day, and this is the third today, so the tip was not sent. It works on this phone tomorrow.'
    )
    await expect(
      sheet(page).locator('.qt-newcomer__actions').getByRole('button')
    ).toHaveText(['Keep reading'])
    expect(await prompts(page)).toEqual([])
  })

  test("refused at the press (today's practice money is out): the first tip's refusal, with its way on", async ({
    page,
    context,
    browserName,
  }) => {
    await authenticator(page, context, browserName)
    await open(page, '?scenario=new-phone&key=run-out&keyMs=300')
    await pressTip(page)
    await expect(sheet(page)).toContainText(
      "Today's practice money has run out, so the tip was not sent."
    )
    await expect(
      sheet(page).locator('.qt-newcomer__actions').getByRole('button')
    ).toHaveText(['Keep reading'])
    await expect(
      page.getByRole('alert').filter({ hasText: '$1 was not sent.' })
    ).toHaveCount(1)
    await expect(caption(page)).toContainText('132 tips')
    expect(await prompts(page)).toEqual([])
  })
})

test.describe('blocked or full browser storage at the first-tip press', () => {
  const FIRST_TIP_STORAGE_NOTE =
    'This browser cannot save what tipping needs on this device. Allowing site data for Quilltip, or another browser, may fix this.'

  type StorageMode =
    | 'reads-fail'
    | 'write-security'
    | 'write-quota'
    | 'large-write'

  async function installToggleableStorage(page: Page, initial: StorageMode) {
    await page.addInitScript((mode: StorageMode) => {
      const w = window as unknown as {
        __storageMode: StorageMode | 'open'
        __lockKeySeen?: boolean
      }
      w.__storageMode = mode
      const realLocal = window.localStorage
      const origSet = Storage.prototype.setItem
      Storage.prototype.setItem = function (key: string, value: string) {
        if (this === realLocal) {
          if (w.__storageMode === 'write-security')
            throw new DOMException(
              'The operation is insecure.',
              'SecurityError'
            )
          if (w.__storageMode === 'write-quota')
            throw new DOMException(
              'The quota has been exceeded.',
              'QuotaExceededError'
            )
          if (w.__storageMode === 'large-write' && String(value).length > 1024)
            throw new DOMException(
              'The quota has been exceeded.',
              'QuotaExceededError'
            )
        }
        return origSet.call(this, key, value)
      }
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        get() {
          if (w.__storageMode === 'reads-fail')
            throw new DOMException(
              'The operation is insecure.',
              'SecurityError'
            )
          return realLocal
        },
      })
    }, initial)
  }

  for (const mode of [
    'reads-fail',
    'write-security',
    'write-quota',
    'large-write',
  ] as const) {
    test(`refuses first tip on ${mode} with 0 prompts and 0 backend calls, then succeeds once storage works`, async ({
      page,
      context,
      browserName,
    }) => {
      await authenticator(page, context, browserName)
      await installToggleableStorage(page, mode)
      const requests: string[] = []
      page.on('request', (req) => {
        // The icon file is part of the page: a browser may read it again when
        // the sheet draws its next icon.
        if (new URL(req.url()).pathname !== '/icons.svg')
          requests.push(req.url())
      })
      await open(page)
      await pressTip(page)
      await expect(
        sheet(page).getByRole('button', {
          name: /Create a passkey and tip \$1/,
        })
      ).toBeVisible()
      const requestsBeforePress = requests.length

      await createPasskey(page)
      await expect(sheet(page)).toContainText(FIRST_TIP_STORAGE_NOTE)
      expect(await prompts(page)).toEqual([])
      expect(requests.slice(requestsBeforePress)).toEqual([])

      // Unlock storage and press again: the unused challenge proceeds cleanly.
      await page.evaluate(() => {
        ;(window as unknown as { __storageMode: string }).__storageMode = 'open'
      })
      await createPasskey(page)
      await expect(sheet(page)).toBeHidden({ timeout: 10_000 })
      await expect(tipButton(page)).toContainText('Sent', { timeout: 10_000 })
      expect(await prompts(page)).toEqual(['create'])
    })
  }

  test('a second tab with the first-tip sheet open keeps its view across probe storage events', async ({
    context,
    browserName,
  }) => {
    const tab1 = await context.newPage()
    const tab2 = await context.newPage()
    // Both tabs of this case are its own, so each gets what `page` gets.
    for (const tab of [tab1, tab2]) await tab.addInitScript(webAuthnAsFunction)
    await authenticator(tab1, context, browserName)
    await authenticator(tab2, context, browserName)
    await open(tab1)
    await pressTip(tab1)
    await open(tab2)
    await pressTip(tab2)
    await expect(
      sheet(tab2).getByRole('button', { name: /Create a passkey and tip \$1/ })
    ).toBeVisible()

    // Simulate a probe write + removal in tab 1 (fires two storage events on tab 2).
    await tab1.evaluate(() => {
      localStorage.setItem('quilltip:storage-probe', '0'.repeat(4096))
      localStorage.removeItem('quilltip:storage-probe')
    })
    await tab2.waitForTimeout(200)
    await expect(
      sheet(tab2).getByRole('button', { name: /Create a passkey and tip \$1/ })
    ).toBeVisible()
    await expect(sheet(tab2)).not.toContainText(FIRST_TIP_STORAGE_NOTE)
    expect(await prompts(tab2)).toEqual([])
    await tab1.close()
    await tab2.close()
  })
})
