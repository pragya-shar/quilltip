import { expect, test, type Page } from '@playwright/test'
import { SETTLE_MS } from '../hooks/addMoney/useSettlingPresses'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import {
  auditControlContrast,
  auditTextContrast,
  pastTheEdge,
} from './helpers/systemAudit'
import {
  FONTS,
  setInAWideFont,
  sheetHeadFaults,
  unreadableWords,
} from './helpers/wideFont'

// The passkeys sheet on You (`/you`), over an emulated account
// (e2e/fixtures/you/passkeys.ts): no passkey, no prompt, no network. A press
// is answered as the test says, and a change lands when the test lands it.
// The sheet from the balance is in pocket.spec.ts.

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Passkeys' })
const button = (page: Page, name: string) =>
  sheet(page).getByRole('button', { name, exact: true })
const row = (page: Page) => page.getByRole('button', { name: /^Passkeys/ })
const money = (page: Page) => page.locator('.qt-you__money')
const asked = (page: Page) => page.evaluate(() => window.__passkeys.asked())
/** The line that says how the last press ended. */
const note = (page: Page) => sheet(page).locator('.qt-passkeys__note')
const land = (page: Page) => page.evaluate(() => window.__passkeys.land())

async function open(page: Page, state: string) {
  await page.goto(`/you?seed=signed-in&passkeys=${state}`)
  await page.evaluate(() => document.fonts.ready)
}
async function openSheet(page: Page, state: string) {
  await open(page, state)
  await row(page).tap()
  await expect(sheet(page)).toBeVisible()
}

/** A finger, once the sheet takes presses again after its last change. */
async function tap(page: Page, name: string, after = SETTLE_MS) {
  await expect(button(page, name)).toBeVisible()
  await page.waitForTimeout(after + 50)
  await button(page, name).tap()
}
/** The same where the last change came by itself. */
const tapAfterWait = (page: Page, name: string) =>
  tap(page, name, SELF_CLOSE_HOLD_MS)

const heading = (page: Page, name: string) =>
  sheet(page).getByRole('heading', { name, exact: true, level: 3 })

const ONLY =
  'Only your passkey can move money from this account on Stellar testnet now.'
const NEVER = /safe|ready to tip|only key|\bsponsor|\brule\b/i

test('You shows no passkeys row, and reads no passkeys, until the server says there is something to do', async ({
  page,
}) => {
  await page.goto('/you?seed=passkey')
  await expect(money(page)).toContainText('Your passkey is the only key')
  await expect(row(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.__passkeys.listed())).toBe(false)

  // With something to do the row stands there, and still nothing more is
  // read before the sheet opens.
  await open(page, 'one')
  await expect(row(page)).toContainText('1 passkey · Add a backup')
  expect(await page.evaluate(() => window.__passkeys.listed())).toBe(false)
  await row(page).tap()
  await expect(button(page, 'Add a backup passkey')).toBeVisible()
  expect(await page.evaluate(() => window.__passkeys.listed())).toBe(true)
  expect(await asked(page)).toEqual([])
})

test('a backup is added in three presses, then tested', async ({ page }) => {
  await openSheet(page, 'one')
  await expect(sheet(page)).toContainText(
    'If you lose your only passkey, your balance on Stellar testnet cannot be recovered. A backup passkey still opens it.'
  )
  await tap(page, 'Add a backup passkey')
  await expect(sheet(page)).toContainText('Your device asks you three times')
  // Each prompt has a press of its own: a phone opens one only in a press.
  await tap(page, 'Create the backup passkey')
  await expect(heading(page, 'Use it once')).toBeVisible()
  expect(await asked(page)).toEqual(['create'])
  await tap(page, 'Use the new passkey')
  await expect(heading(page, 'Approve it')).toBeVisible()
  expect(await asked(page)).toEqual(['create', 'check'])
  await tap(page, 'Approve the backup passkey')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await expect(sheet(page).getByRole('button')).toHaveCount(1) // Close

  // Nothing is promised before it is on the account.
  await expect(money(page)).toContainText('Your passkey is the only key')
  await land(page)
  await expect(heading(page, 'Backup passkey added')).toBeVisible()
  await expect(money(page)).toHaveText(
    /Test your backup passkey before you count on it\./
  )
  await tapAfterWait(page, 'Test the backup passkey')
  await expect(note(page)).toHaveText('Your backup passkey opens this account.')
  // The pressed button is gone: this is another screen, read from its top.
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  expect(await asked(page)).toEqual(['create', 'check', 'approve', 'test'])
  await tap(page, 'Back')
  await expect(sheet(page).getByRole('listitem')).toHaveCount(2)
  await tap(page, 'Close')
  await expect(sheet(page)).toHaveCount(0)
  await expect(row(page)).toContainText('2 passkeys')
  await expect(money(page)).toContainText(
    'Either of your passkeys opens your balance on Stellar testnet.'
  )
})

test('a backup that waits for its test is tested from the first screen', async ({
  page,
}) => {
  await openSheet(page, 'unproven')
  await tap(page, 'Test the backup passkey')
  await expect(note(page)).toHaveText('Your backup passkey opens this account.')
  await expect(button(page, 'Test the backup passkey')).toHaveCount(0)
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  await expect(sheet(page)).toContainText(
    'Either one opens your balance on Stellar testnet.'
  )
  await expect(sheet(page)).not.toContainText('Not tested yet')
  expect(await asked(page)).toEqual(['test'])
})

test('a lost passkey is removed step by step, over a close and a reload of the sheet', async ({
  page,
}) => {
  await openSheet(page, 'two')
  await page.evaluate(() => window.__passkeys.steps(3))
  // Only the passkey that is not in use here can be the lost one.
  await expect(button(page, 'I lost this passkey')).toHaveCount(1)
  await expect(
    sheet(page).getByRole('listitem').filter({ hasText: 'I lost this passkey' })
  ).toContainText('Your other passkey')
  await tap(page, 'I lost this passkey')
  await expect(sheet(page)).toContainText(
    'Finish all 3 steps in one go. If you stop, a later step can cost more and may have to wait.'
  )
  expect(await asked(page)).toEqual(['look'])
  await tapAfterWait(page, 'Approve step 1 of 3')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  // The account is closed from here on, and nothing says otherwise.
  await expect(money(page)).toHaveText(
    /Another passkey may still be able to move your balance on Stellar testnet\./
  )

  await land(page)
  await expect(heading(page, 'Step 2 of 3')).toBeVisible()
  await tapAfterWait(page, 'Close')
  await expect(sheet(page)).toHaveCount(0)
  await expect(row(page)).toContainText('Finish removing a passkey')
  await page.waitForTimeout(SETTLE_MS + 50)
  await row(page).tap()
  await tap(page, 'Approve step 2 of 3')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await land(page)
  await expect(sheet(page)).not.toContainText('in one go')
  await tapAfterWait(page, 'Approve step 3 of 3')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await expect(sheet(page)).not.toContainText(ONLY)
  await land(page)
  await expect(heading(page, 'Removed')).toBeVisible()
  await expect(sheet(page)).toContainText(ONLY)
  await expect(money(page)).toContainText('Your passkey is the only key')
  await tapAfterWait(page, 'Back')
  await expect(sheet(page).getByRole('listitem')).toHaveCount(1)
})

test('focus follows each new state, and the outcome of a press is announced', async ({
  page,
}) => {
  await openSheet(page, 'one')
  await tap(page, 'Add a backup passkey')
  const message = sheet(page).locator('.qt-passkeys__message')
  await expect(message).toBeFocused()
  await tap(page, 'Create the backup passkey')
  await expect(heading(page, 'Use it once')).toBeVisible()
  await expect(message).toBeFocused()
  await page.evaluate(() => window.__passkeys.endNext({ end: 'cancelled' }))
  await tap(page, 'Use the new passkey')
  await expect(note(page)).toHaveRole('status')
  await expect(note(page)).toHaveText('Nothing was approved.')
  // The same step, pressed again.
  await expect(button(page, 'Use the new passkey')).toBeVisible()
})

test('a second tap of a double tap opens no prompt', async ({ page }) => {
  await openSheet(page, 'two')
  const twice = async (name: string, gap: number) => {
    const box = (await button(page, name).boundingBox())!
    const at = [box.x + box.width / 2, box.y + box.height / 2] as const
    await page.touchscreen.tap(...at)
    await page.waitForTimeout(gap)
    await page.touchscreen.tap(...at)
    await page.waitForTimeout(300)
  }
  await page.waitForTimeout(SETTLE_MS + 50)
  // The review takes the place of the row, with its button below it.
  await twice('I lost this passkey', 120)
  await expect(heading(page, 'Remove the lost passkey')).toBeVisible()
  expect(await asked(page)).toEqual(['look'])

  await openSheet(page, 'one')
  await tap(page, 'Add a backup passkey')
  await page.waitForTimeout(SETTLE_MS + 50)
  for (const gap of [40, 150]) {
    await twice('Create the backup passkey', gap)
    await expect(heading(page, 'Use it once')).toBeVisible()
    expect(await asked(page)).toEqual(['create'])
    await openSheet(page, 'one')
    await tap(page, 'Add a backup passkey')
    await page.waitForTimeout(SETTLE_MS + 50)
  }
})

test('a sheet that goes away, or Back, ends the open prompt, and a late answer says nothing', async ({
  page,
}) => {
  await openSheet(page, 'one')
  await tap(page, 'Add a backup passkey')
  await page.evaluate(() => window.__passkeys.hold())
  await tap(page, 'Create the backup passkey')
  await tap(page, 'Back')
  await expect.poll(() => asked(page)).toEqual(['create', 'create ended'])
  await page.evaluate(() => window.__passkeys.release())
  await page.waitForTimeout(200)
  await expect(heading(page, 'Use it once')).toHaveCount(0)
  await expect(button(page, 'Add a backup passkey')).toBeVisible()

  await tap(page, 'Add a backup passkey')
  await page.evaluate(() => window.__passkeys.hold())
  await tap(page, 'Create the backup passkey')
  await sheet(page).getByRole('button', { name: 'Close' }).tap()
  await expect(sheet(page)).toHaveCount(0)
  // Its body goes away a moment after the sheet does.
  await expect
    .poll(async () => (await asked(page)).slice(2))
    .toEqual(['create', 'create ended'])
})

test('a removal begun on another tab takes the place of what stands here', async ({
  page,
}) => {
  await openSheet(page, 'two')
  await tap(page, 'I lost this passkey')
  await expect(button(page, 'Remove the passkey')).toBeVisible()
  await page.evaluate(() =>
    window.__passkeys.set({
      now: {
        kind: 'next_step',
        doneCount: 1,
        totalToday: 2,
        remainingTomorrow: 1,
        nextUsesEndDate: true,
      },
    })
  )
  await expect(heading(page, 'Step 2 of 2')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'One more step can only be done tomorrow.'
  )
  await expect(sheet(page)).toContainText(
    'This step ends the passkey in about 3 minutes, because it cannot be removed at once.'
  )
  await expect(button(page, 'Remove the passkey')).toHaveCount(0)
})

/** What each state says, and the one press it offers. */
const STATES = [
  ['one', 'A backup passkey still opens it.', 'Add a backup passkey'],
  ['off', 'A backup passkey cannot be added right now.', null],
  ['two', 'Either one opens your balance on Stellar testnet.', null],
  [
    'unproven',
    'Sign in with your backup passkey once, so you know it opens this account.',
    'Test the backup passkey',
  ],
  ['waiting', 'Your approval is in.', null],
  [
    'step',
    'A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip.',
    'Approve step 2 of 3',
  ],
  [
    'act',
    'A passkey you asked to remove can still move money from this account on Stellar testnet, outside Quilltip.',
    'Continue the removal',
  ],
  ['act-own', ONLY, 'Check again'],
  ['act-unread', 'We could not check this account.', 'Check again'],
  [
    'act-cost',
    'The next step costs more on Stellar testnet today than Quilltip pays.',
    'Continue the removal',
  ],
  ['wait', 'Quilltip finishes this by itself.', null],
  [
    'outside',
    'Another passkey can still move money from this account on Stellar testnet, outside Quilltip.',
    'Check again',
  ],
  ['outside-wait', 'Quilltip finishes this by itself.', null],
] as const

test('each state says what it is, and has a press only where there is something to do', async ({
  page,
}) => {
  for (const [state, words, press] of STATES) {
    await openSheet(page, state)
    await expect(sheet(page), state).toContainText(words)
    await expect(sheet(page), state).not.toContainText(NEVER)
    const main = sheet(page).locator('.qt-passkeys > .qt-button')
    await expect(main, state).toHaveText(press ? [press] : [])
    if (!/^(one|off|two|unproven|waiting)$/.test(state))
      await expect(money(page), state).toContainText(
        'Another passkey may still be able to move your balance on Stellar testnet.'
      )
  }
})

test('what Quilltip cannot do here it says, with no promise about the lost one', async ({
  page,
}) => {
  await openSheet(page, 'cannot')
  await tap(page, 'I lost this passkey')
  await expect(heading(page, 'Not possible here')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'Quilltip cannot change the passkeys of this account, or confirm that a lost one is gone.'
  )
  expect(await asked(page)).toEqual(['look'])
})

const VIEWS = [
  [320, 640, 100],
  [320, 640, 200],
  [390, 844, 100],
  [390, 844, 200],
  [768, 1024, 100],
  [768, 1024, 200],
  [1440, 900, 100],
  [1440, 900, 200],
  // An iPhone at 200% Page Zoom.
  [201, 357, 100],
] as const

/** The words and buttons of the open sheet that do not read whole, and the
 * buttons no finger reaches. */
async function faultsNow(page: Page) {
  const found = [
    ...(await sheetHeadFaults(sheet(page))),
    ...(await unreadableWords(sheet(page).locator('.qt-passkeys'))),
    ...(await pastTheEdge(page)),
  ]
  // In one go: a view has up to four of these, and the walk 190 views.
  const parts = await sheet(page).evaluate((root) => {
    const bad: string[] = []
    // Its laid-out size: turning changes the drawn box.
    for (const {
      offsetWidth,
      offsetHeight,
    } of root.querySelectorAll<HTMLElement>('.qt-spinner'))
      if (offsetWidth !== offsetHeight)
        bad.push(`the busy mark: ${offsetWidth} by ${offsetHeight} px`)
    const buttons = [...root.querySelectorAll('button')].filter((b) =>
      b.checkVisibility()
    )
    if (!buttons.length) bad.push('no button, not even Close')
    for (const b of buttons) {
      b.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      const { top, bottom, left, right, height } = b.getBoundingClientRect()
      const name = b.textContent || 'Close'
      if (height < 43.5) bad.push(`${name}: ${height} px high`)
      if (top < -0.5 || bottom > window.innerHeight + 0.5)
        bad.push(`${name}: out of reach`)
      else if (
        !b.contains(
          document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
        )
      )
        bad.push(`${name}: covered`)
      // Code scrolls a box that hides what does not fit. A finger does not.
      for (let box: Element = b; box !== root; box = box.parentElement!)
        if (box.scrollTop > 0 && getComputedStyle(box).overflowY === 'hidden')
          bad.push(`${name}: cut off`)
    }
    return bad
  })
  return [...found, ...parts]
}

async function faultsInEveryView(page: Page, state: string) {
  const faults: string[] = []
  await expect(sheet(page)).toBeVisible()
  for (const [width, height, text] of VIEWS) {
    await page.setViewportSize({ width, height })
    const size = await page.evaluate(async (text) => {
      const root = document.documentElement
      root.style.fontSize = `${text}%`
      await new Promise(requestAnimationFrame)
      return getComputedStyle(root.querySelector('.qt-passkeys')!).fontSize
    }, text)
    expect(size, `${state} at ${width}, ${text}%`).toBe(`${0.15 * text}px`)
    faults.push(
      ...(await faultsNow(page)).map(
        (fault) => `${state} at ${width}, ${text}%: ${fault}`
      )
    )
  }
  return faults
}

for (const [font, wideFont] of FONTS) {
  const walk = (
    what: string,
    steps: (
      start: (state: string) => Promise<void>,
      check: (state: string) => Promise<void>,
      page: Page
    ) => Promise<void>
  ) =>
    test(`${what} reads whole from 201 to 1440, and at 200% text, in ${font}`, async ({
      page,
    }, info) => {
      test.skip(!/-768$/.test(info.project.name), 'views set here')
      test.slow()
      // Nothing moves, so nothing is measured on its way.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      const faults: string[] = []
      await steps(
        async (state) => {
          await open(page, state)
          // Reduced motion still takes 0.01 ms: a new text size goes down the
          // page by one element a frame, and a new width opens the sheet anew.
          await page.addStyleTag({
            content: `*, ::before, ::after, ::backdrop {
              transition: none !important; animation: none !important }`,
          })
          if (wideFont) await setInAWideFont(page)
          await row(page).press('Enter')
        },
        async (state) =>
          void faults.push(...(await faultsInEveryView(page, state))),
        page
      )
      expect(faults).toEqual([])
    })

  walk('every state', async (start, check) => {
    for (const [state] of STATES) {
      await start(state)
      await check(state)
    }
  })

  walk('every step of a change', async (start, check, page) => {
    const enter = async (name: string, then: string) => {
      await button(page, name).press('Enter')
      await expect(heading(page, then)).toBeVisible()
    }
    await start('one')
    await enter('Add a backup passkey', 'Add a backup passkey')
    await check('before adding')
    await enter('Create the backup passkey', 'Use it once')
    await check('use it once')
    await enter('Use the new passkey', 'Approve it')
    await check('approve it')
    await enter('Approve the backup passkey', 'Waiting for Stellar testnet')
    await land(page)
    await expect(heading(page, 'Backup passkey added')).toBeVisible()
    await check('added')
    await start('two')
    await page.evaluate(() => window.__passkeys.steps(3))
    await enter('I lost this passkey', 'Remove the lost passkey')
    await expect(button(page, 'Approve step 1 of 3')).toBeVisible()
    await check('before removing')
    await start('cannot')
    await enter('I lost this passkey', 'Not possible here')
    await check('cannot')
  })
}

test('its words and controls have the contrast they need', async ({ page }) => {
  for (const state of ['unproven', 'waiting', 'step']) {
    await openSheet(page, state)
    await page.waitForTimeout(500)
    expect(await auditTextContrast(page), state).toEqual([])
    expect(await auditControlContrast(page), state).toEqual([])
  }
})
