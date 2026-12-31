import { expect, test, type Page } from '@playwright/test'
import { SETTLE_MS } from '../hooks/addMoney/useSettlingPresses'
import { SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import {
  auditControlContrast,
  auditTextContrast,
  pastTheEdge,
} from './helpers/systemAudit'
import { passkeysOffered } from './helpers/webAuthn'
import {
  SHEET_UNDER_POINT_LIMIT_MS,
  waitUntilUnderPoint,
} from './helpers/underPointWait'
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

// In a browser that has passkeys, whatever the engine here gives the page
// (WebKit on Linux gives none). One case takes them away again.
test.beforeEach(({ page }) => page.addInitScript(passkeysOffered))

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
    'If you lose your only passkey, your balance on Stellar testnet cannot be recovered. With a backup passkey you can still open it.'
  )
  await tap(page, 'Add a backup passkey')
  await expect(sheet(page)).toContainText('Your device asks you four times')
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
  await tapAfterWait(page, 'Use the backup passkey')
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
  await expect(heading(page, 'Test your backup passkey')).toBeVisible()
  // A device offers both passkeys: the other one tests nothing.
  await page.evaluate(() =>
    window.__passkeys.endNext({
      end: 'answered',
      answer: { kind: 'needs_test' },
    })
  )
  await tap(page, 'Use the backup passkey')
  await expect(note(page)).toHaveText('That was not your backup passkey.')
  await tap(page, 'Use the backup passkey')
  await expect(note(page)).toHaveText('Your backup passkey opens this account.')
  await expect(button(page, 'Test the backup passkey')).toHaveCount(0)
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  await expect(sheet(page)).toContainText(
    'Either one opens your balance on Stellar testnet.'
  )
  await expect(sheet(page)).not.toContainText('Not tested yet')
  expect(await asked(page)).toEqual(['test', 'test'])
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
  await expect(heading(page, 'Step 1 of 3 is on its way')).toBeVisible()
  await expect(sheet(page)).toContainText('Stay here. Step 2 comes next.')
  await expect(sheet(page)).not.toContainText('close this')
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
  await tapAfterWait(page, 'Approve step 2 of 3')
  await expect(heading(page, 'Step 2 of 3 is on its way')).toBeVisible()
  // Closed all the same, and opened again: it still says to stay.
  await tapAfterWait(page, 'Close')
  await expect(sheet(page)).toHaveCount(0)
  await page.waitForTimeout(SETTLE_MS + 50)
  await row(page).tap()
  await expect(sheet(page)).toContainText('Stay here. Step 3 comes next.')
  await land(page)
  await expect(sheet(page)).not.toContainText('in one go')
  await expect(sheet(page)).not.toContainText(ONLY)
  // The network is quick this time: the answer itself carries the proof.
  await page.evaluate(() => window.__passkeys.atOnce())
  await tapAfterWait(page, 'Approve step 3 of 3')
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

test('while the account is read, the focus is on what says so', async ({
  page,
}) => {
  await openSheet(page, 'two')
  await page.evaluate(() => window.__passkeys.hold())
  await tap(page, 'I lost this passkey')
  const message = sheet(page).locator('.qt-passkeys__message')
  await expect(message).toContainText(
    'Checking this account on Stellar testnet.'
  )
  await expect(message).toBeFocused()
  await page.evaluate(() => window.__passkeys.release())
  await expect(message).toContainText('You approve this once')
  await expect(message).toBeFocused()
  // From here the next Tab is the one main button.
  await message.press('Tab')
  await expect(button(page, 'Remove the passkey')).toBeFocused()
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

test('a late answer of a look that was left changes nothing that is signed', async ({
  page,
}) => {
  const signed = () => page.evaluate(() => window.__passkeys.signed())
  await openSheet(page, 'two')
  await page.evaluate(() => window.__passkeys.hold())
  await tap(page, 'I lost this passkey')
  await expect.poll(() => asked(page)).toEqual(['look'])
  await tap(page, 'Back')
  await page.evaluate(() => {
    window.__passkeys.pass()
    window.__passkeys.outside()
  })
  await tapAfterWait(page, 'Remove that passkey')
  await expect(sheet(page)).toContainText('Your own passkeys stay.')
  await settled(page)
  await page.evaluate(() => window.__passkeys.release())
  await page.waitForTimeout(200)
  await expect(sheet(page)).toContainText('Your own passkeys stay.')
  await tapAfterWait(page, 'Remove that passkey')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  expect(await signed()).toEqual(['stray'])
})

test('two presses in one moment open one prompt', async ({ page }) => {
  // Before the page is drawn again, as two events of one task.
  const twice = async (name: string) => {
    // Its prompt can open, and the sheet takes presses again.
    await expect(button(page, name)).toBeVisible()
    await settled(page)
    await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
    await button(page, name).evaluate((el: HTMLElement) => {
      el.click()
      el.click()
    })
  }
  await openSheet(page, 'two')
  await tap(page, 'I lost this passkey')
  await expect(button(page, 'Remove the passkey')).toBeVisible()
  await page.evaluate(() => window.__passkeys.hold())
  await twice('Remove the passkey')
  await page.waitForTimeout(200)
  expect(await asked(page)).toEqual(['look', 'remove'])
  await page.evaluate(() => window.__passkeys.release())
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  expect(await page.evaluate(() => window.__passkeys.signed())).toEqual([
    'lost backup',
  ])

  await openSheet(page, 'one')
  await tap(page, 'Add a backup passkey')
  await twice('Create the backup passkey')
  await expect(heading(page, 'Use it once')).toBeVisible()
  expect(await asked(page)).toEqual(['create'])
})

test('closing while the account is read leaves nothing that can be approved', async ({
  page,
}) => {
  const standing = () => page.evaluate(() => window.__passkeys.standing())
  await openSheet(page, 'two')
  await page.evaluate(() => window.__passkeys.hold())
  await tap(page, 'I lost this passkey')
  await expect.poll(standing).toBe(1)
  await tap(page, 'Close')
  await expect(sheet(page)).toHaveCount(0)
  await page.evaluate(() => window.__passkeys.release())
  await expect.poll(standing).toBe(0)
  await page.waitForTimeout(SETTLE_MS + 50)
  await row(page).tap()
  await expect(button(page, 'I lost this passkey')).toBeVisible()
  await expect(button(page, 'Remove the passkey')).toHaveCount(0)

  // A review that was drawn is let go the same way.
  await tap(page, 'I lost this passkey')
  await expect(button(page, 'Remove the passkey')).toBeVisible()
  await expect.poll(standing).toBe(1)
  await tapAfterWait(page, 'Back')
  await expect.poll(standing).toBe(0)
})

test('a removal begun on another tab takes the place of what stands here', async ({
  page,
}) => {
  await openSheet(page, 'two')
  await tap(page, 'I lost this passkey')
  await expect(button(page, 'Remove the passkey')).toBeVisible()
  await page.evaluate(() => {
    window.__passkeys.lookNext({
      kind: 'next_step',
      doneCount: 1,
      totalToday: 2,
      remainingTomorrow: 1,
      nextUsesEndDate: true,
    })
    window.__passkeys.set({
      now: {
        kind: 'unfinished_removal',
        variant: 'chain_unreadable',
        costReason: false,
        cause: 'removal',
        mode: 'act',
      },
    })
  })
  await expect(heading(page, 'Step 2 of 2')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'One more step can only be done tomorrow.'
  )
  await expect(sheet(page)).toContainText(
    'This step ends the passkey in about 3 minutes, because it cannot be removed at once.'
  )
  await expect(button(page, 'Remove the passkey')).toHaveCount(0)
})

/** Out of the session, to the sign-in page, with You as the way back. */
async function leavesForYou(page: Page) {
  await page.waitForURL(
    (url) => url.pathname === '/signin' && url.search === '?returnTo=%2Fyou'
  )
  expect(await page.evaluate(() => window.__you.state().user)).toBeNull()
}

test('a session that ended asks for a sign-in, not for a press that cannot work', async ({
  page,
}) => {
  await openSheet(page, 'one')
  await page.evaluate(() =>
    window.__passkeys.readyNext({
      answer: { kind: 'sign_in_again' },
    })
  )
  await tap(page, 'Add a backup passkey')
  await expect(heading(page, 'Sign in again')).toBeVisible()
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  await expect(sheet(page)).toContainText(
    'Sign out, then sign in with a passkey you still have, here or on another device.'
  )
  await tapAfterWait(page, 'Sign out')
  await leavesForYou(page)
})

/** An account whose session was made with an email and a password. */
const WITH_PASSWORD = '&signed-in-with=password'

test('someone who signed in with a password is told how to get to an open removal', async ({
  page,
}) => {
  await open(page, 'step' + WITH_PASSWORD)
  await expect(row(page)).toContainText('Finish removing a passkey')
  await row(page).tap()
  await expect(sheet(page)).toContainText(
    'You are signed in without a passkey. To see or change your passkeys, sign out. Then sign in with a passkey you still have, here or on another device.'
  )
  await expect(sheet(page)).not.toContainText('could not be read')
  await tap(page, 'Sign out')
  await leavesForYou(page)
})

// The sign-in page says "Signed out on this device." (its note) only where the
// server did not answer.
for (const [how, presses, said] of [
  ['unanswered', ['Sign out'], true],
  ['no-code', ['Sign out', 'Sign out on this device'], false],
] as const)
  test(`a sign-out that ends on this device (${how}) keeps You as the way back`, async ({
    page,
  }) => {
    await openSheet(page, `step${WITH_PASSWORD}&sign-out=${how}`)
    for (const name of presses) await tapAfterWait(page, name)
    await page.waitForURL((url) => url.pathname === '/signin')
    expect(new URL(page.url()).search).toBe('?returnTo=%2Fyou')
    const note = await page.evaluate(() =>
      sessionStorage.getItem('quilltip:signed-out-this-device')
    )
    expect(note !== null).toBe(said)
  })

for (const [width, height, how] of [
  [375, 553, 'finger'],
  [1440, 900, 'mouse'],
] as const)
  test(`a double press with a ${how} on the row at ${width} by ${height} signs nobody out`, async ({
    page,
  }) => {
    const state = 'two' + WITH_PASSWORD + '&read-after=60'
    await page.setViewportSize({ width, height })
    await openSheet(page, state)
    await expect(button(page, 'Sign out')).toBeVisible()
    await page.waitForTimeout(400) // it has slid in
    const out = (await button(page, 'Sign out').boundingBox())!
    const end = Math.min(out.y + out.height, height)
    const x = out.x + 24
    for (const gap of [200, 300]) {
      await open(page, state)
      // The page stands so that the row is, as far as it goes, where the
      // button will be.
      await row(page).evaluate(
        (element, middle) => {
          const { top, height } = element.getBoundingClientRect()
          scrollBy({ top: top + height / 2 - middle, behavior: 'instant' })
        },
        (out.y + end) / 2
      )
      await page.waitForTimeout(100)
      const on = (await row(page).boundingBox())!
      const from = Math.max(on.y, out.y)
      const to = Math.min(on.y + on.height, end)
      expect(to - from).toBeGreaterThan(8)
      const y = (from + to) / 2
      const press = () =>
        how === 'mouse' ? page.mouse.click(x, y) : page.touchscreen.tap(x, y)
      await press()
      const actualGap = await waitUntilUnderPoint({
        x,
        y,
        label: 'Sign out',
        minGapMs: gap,
        limitMs: SHEET_UNDER_POINT_LIMIT_MS,
        read: () =>
          page.evaluate(
            ([px, py]) =>
              document.elementFromPoint(px!, py!)?.closest('button')?.innerText,
            [x, y]
          ),
      })
      test.info().annotations.push({
        type: 'double-press-gap',
        description: `${width}x${height} ${how} min=${gap}ms actual=${actualGap}ms`,
      })
      expect(actualGap).toBeGreaterThanOrEqual(gap)
      await press()
      await page.waitForTimeout(300)
      expect(new URL(page.url()).pathname).toBe('/you')
      expect(await asked(page)).toEqual([])
      await expect(button(page, 'Sign out')).toBeVisible()
    }
    await tapAfterWait(page, 'Sign out')
    await leavesForYou(page)
  })

test('signing out from there asks first about a saved tip, and Stay leaves the sheet', async ({
  page,
}) => {
  await open(page, 'two' + WITH_PASSWORD)
  await page.evaluate(() =>
    window.__you.saveTip('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed')
  )
  await row(page).tap()
  await tap(page, 'Sign out')
  const question = page.getByRole('alertdialog', { name: 'Sign out?' })
  await expect(question).toContainText('Signing out drops it.')
  await page.waitForTimeout(SETTLE_MS + 50)
  await question.getByRole('button', { name: 'Stay' }).tap()
  await expect(question).toHaveCount(0)
  await expect(button(page, 'Sign out')).toBeVisible()
  expect(await asked(page)).toEqual([])
  await tap(page, 'Sign out')
  // "Sign out anyway" takes no pointer's press for a second after the
  // question comes.
  await expect(question).toBeVisible()
  await page.waitForTimeout(SELF_CLOSE_HOLD_MS + 50)
  await question.getByRole('button', { name: 'Sign out anyway' }).tap()
  await leavesForYou(page)
})

test('a browser that has no passkeys sends nobody away to sign in with one', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'PublicKeyCredential')
  })
  const other =
    'This browser cannot use passkeys. Open Quilltip in Safari or Chrome.'
  await openSheet(page, 'two' + WITH_PASSWORD)
  await expect(sheet(page)).toContainText(
    `You are signed in without a passkey. ${other}`
  )
  await expect(sheet(page).getByRole('button')).toHaveCount(1) // Close

  await openSheet(page, 'one')
  await page.evaluate(() =>
    window.__passkeys.readyNext({ answer: { kind: 'sign_in_again' } })
  )
  await tap(page, 'Add a backup passkey')
  await expect(heading(page, 'Sign in again')).toBeVisible()
  await expect(sheet(page)).toContainText(other)
  await expect(sheet(page)).not.toContainText(/sign out/i)
  await expect(sheet(page).getByRole('button')).toHaveCount(1)
})

/** Adds a backup up to the moment before the network confirms it. */
async function addUpToTheWait(page: Page) {
  await openSheet(page, 'one')
  await tap(page, 'Add a backup passkey')
  for (const name of [
    'Create the backup passkey',
    'Use the new passkey',
    'Approve the backup passkey',
  ]) {
    await settled(page)
    await tapAfterWait(page, name)
  }
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
}

test('a backup that cannot be tested yet is said to be added, and nothing waits', async ({
  page,
}) => {
  await addUpToTheWait(page)
  await page.evaluate(() =>
    window.__passkeys.readyNext({
      answer: { kind: 'retry_later', context: 'add', lostStillWorks: false },
    })
  )
  await land(page)
  await expect(sheet(page)).toContainText(
    'It cannot be tested right now. Try again later.'
  )
  await expect(heading(page, 'Backup passkey added')).toBeVisible()
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  await expect(sheet(page).locator('.qt-passkeys > .qt-button')).toHaveText([
    'Later',
  ])
  await expect(sheet(page).locator('[aria-busy="true"]')).toHaveCount(0)
  // Later has come: the first screen has the press for it.
  await tapAfterWait(page, 'Later')
  await tap(page, 'Test the backup passkey')
  await settled(page)
  await tapAfterWait(page, 'Use the backup passkey')
  await expect(note(page)).toHaveText('Your backup passkey opens this account.')
})

test('the way out of a session stands alone, and nothing takes its place once it is pressed', async ({
  page,
}) => {
  await addUpToTheWait(page)
  await page.evaluate(() => {
    window.__you.saveTip('1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed')
    window.__passkeys.readyNext({ answer: { kind: 'sign_in_again' } })
  })
  await land(page)
  const added = heading(page, 'Backup passkey added')
  await expect(added).toBeVisible()
  await expect(sheet(page)).toContainText('Sign out, then sign in')
  const presses = sheet(page).locator('.qt-passkeys > .qt-button')
  await expect(presses).toHaveText(['Sign out'])

  await tapAfterWait(page, 'Sign out')
  const question = page.getByRole('alertdialog', { name: 'Sign out?' })
  await expect(question).toBeVisible()
  // The account changes meanwhile. That is shown once the person stays.
  await page.evaluate(() => window.__passkeys.set({ now: { kind: 'waiting' } }))
  await page.waitForTimeout(100)
  await expect(added).toBeVisible()
  await expect(presses).toHaveText(['Sign out'])
  await question.getByRole('button', { name: 'Stay' }).tap()
  await expect(question).toHaveCount(0)
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await expect(added).toHaveCount(0)
})

test('a session that ends elsewhere leaves the way out of it, and a new opening reads anew', async ({
  page,
}) => {
  const ends = () => page.evaluate(() => window.__passkeys.sessionEnds())
  const unread = 'Your passkeys could not be read.'
  await openSheet(page, 'two' + WITH_PASSWORD)
  await ends()
  await page.waitForTimeout(100)
  await expect(sheet(page)).toContainText('You are signed in without a passkey')
  await expect(sheet(page)).not.toContainText(unread)
  await tap(page, 'Close')
  await expect(sheet(page)).toHaveCount(0)
  await page.waitForTimeout(SETTLE_MS + 50)
  await row(page).tap()
  await expect(sheet(page)).toContainText(unread)

  await openSheet(page, 'two' + WITH_PASSWORD)
  await ends()
  await tap(page, 'Sign out')
  await leavesForYou(page)
})

test('a sheet that is closed in the moment of its sign-out lets it go on', async ({
  page,
}) => {
  await openSheet(page, 'two' + WITH_PASSWORD)
  await expect(button(page, 'Sign out')).toBeVisible()
  await page.waitForTimeout(SETTLE_MS + 50)
  await sheet(page).evaluate((dialog) => {
    const press = (name: string) =>
      [...dialog.querySelectorAll('button')]
        .find((b) => (b.ariaLabel ?? b.textContent) === name)!
        .click()
    press('Sign out')
    press('Close')
  })
  await leavesForYou(page)
})

test('where no later time is named, the test is asked for again at once', async ({
  page,
}) => {
  await addUpToTheWait(page)
  await page.evaluate(() => window.__passkeys.readyNext({ answer: null }))
  await land(page)
  await expect(sheet(page)).toContainText('It cannot be tested right now.')
  await expect(heading(page, 'Backup passkey added')).toBeVisible()
  await expect(sheet(page)).not.toContainText('Try again later')
  await tapAfterWait(page, 'Try again')
  await expect(heading(page, 'Test your backup passkey')).toBeVisible()
  await settled(page)
  await tapAfterWait(page, 'Use the backup passkey')
  await expect(note(page)).toHaveText('Your backup passkey opens this account.')
})

test('a button waits until its prompt can open, and a press before that opens nothing', async ({
  page,
}) => {
  await openSheet(page, 'one')
  await page.evaluate(() => window.__passkeys.readyNext({ after: 1500 }))
  await tap(page, 'Add a backup passkey')
  const create = button(page, 'Create the backup passkey')
  await expect(create).toHaveAttribute('aria-busy', 'true')
  await page.waitForTimeout(SETTLE_MS + 50)
  await create.tap({ force: true })
  expect(await asked(page)).toEqual([])
  await expect(create).not.toHaveAttribute('aria-busy')
  expect(await asked(page)).toEqual([])
  await tap(page, 'Create the backup passkey')
  await expect(heading(page, 'Use it once')).toBeVisible()
})

test('what a prompt needs is asked for again when it runs out, and never on a page nobody sees', async ({
  page,
}) => {
  await openSheet(page, 'one')
  const prepared = () => page.evaluate(() => window.__passkeys.prepared())
  // The first screen opens no prompt, so nothing is asked for.
  await page.waitForTimeout(300)
  expect(await prepared()).toEqual([])
  await page.evaluate(() => window.__passkeys.holdsFor(1000))
  await tap(page, 'Add a backup passkey')
  await expect.poll(async () => (await prepared()).length).toBeGreaterThan(4)
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await page.waitForTimeout(200)
  const before = (await prepared()).length
  await page.waitForTimeout(2500)
  expect((await prepared()).length).toBe(before)
  // Seen again: it is asked for before a press can need it.
  await page.evaluate(() => {
    window.__passkeys.holdsFor(60_000)
    Reflect.deleteProperty(document, 'visibilityState')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect
    .poll(async () => (await prepared()).length)
    .toBeGreaterThan(before)
  await tap(page, 'Create the backup passkey')
  await expect(heading(page, 'Use it once')).toBeVisible()
})

test('an opened sheet reads a closed account once, and holds a press as the answer comes', async ({
  page,
}) => {
  await open(page, 'step')
  await page.evaluate(() => window.__passkeys.hold())
  await row(page).tap()
  await expect(heading(page, 'Tipping is on hold')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'Checking this account on Stellar testnet.'
  )
  await page.waitForTimeout(SETTLE_MS + 50)
  await page.evaluate(() => window.__passkeys.release())
  const step = button(page, 'Approve step 2 of 3')
  await expect(step).toBeVisible()
  await expect(step).not.toHaveAttribute('aria-busy')
  // A finger on its way to what stood there before.
  await step.tap()
  await page.waitForTimeout(200)
  expect(await asked(page)).toEqual(['look'])
  await tapAfterWait(page, 'Approve step 2 of 3')
  await expect(heading(page, 'Step 2 of 3 is on its way')).toBeVisible()
})

test('a removal that takes other steps while its screen stands is read out, and holds a press', async ({
  page,
}) => {
  await openSheet(page, 'two')
  // It is prepared anew a while before it runs out, by itself: its button
  // never waits, and no press comes just before the change.
  await page.evaluate(() => window.__passkeys.holdsFor(7000))
  await tap(page, 'I lost this passkey')
  const one = button(page, 'Remove the passkey')
  await expect(one).toBeVisible()
  await one.focus()
  await page.evaluate(() => window.__passkeys.steps(2))
  await expect(one).toBeFocused()
  await expect(button(page, 'Approve step 1 of 2')).toBeVisible()
  const message = sheet(page).locator('.qt-passkeys__message')
  await expect(message).toBeFocused()
  await expect(message).toContainText('Finish all 2 steps in one go.')

  await page.evaluate(() => {
    window.__passkeys.holdsFor(60_000)
    window.__passkeys.steps(3)
  })
  const three = button(page, 'Approve step 1 of 3')
  await expect(three).toBeVisible()
  // A finger on its way to what stood there before.
  await three.tap()
  await page.waitForTimeout(200)
  expect(await asked(page)).toEqual(['look'])
  await tapAfterWait(page, 'Approve step 1 of 3')
  await expect(heading(page, 'Step 1 of 3 is on its way')).toBeVisible()
})

test('a passkey added outside Quilltip is removed, and the person’s own stay', async ({
  page,
}) => {
  await openSheet(page, 'added-two')
  await expect(heading(page, 'Tipping is on hold')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'A passkey was added to this account outside Quilltip. It can move your money on Stellar testnet.'
  )
  // For someone who removed it with the app that added it.
  await tapAfterWait(page, 'Check again')
  await expect.poll(() => asked(page)).toEqual(['look', 'look'])
  await tapAfterWait(page, 'Remove that passkey')
  await expect(heading(page, 'Remove that passkey')).toBeVisible()
  await expect(sheet(page)).toContainText('Your own passkeys stay.')
  await expect(sheet(page)).not.toContainText(/lost/i)
  await page.evaluate(() => window.__passkeys.atOnce())
  await settled(page)
  await tapAfterWait(page, 'Remove that passkey')
  await expect(heading(page, 'Removed')).toBeVisible()
  await expect(sheet(page)).not.toContainText(ONLY)
  await tapAfterWait(page, 'Back')
  await expect(sheet(page).getByRole('listitem')).toHaveCount(2)
})

test('that an added passkey is gone is said when it is confirmed later', async ({
  page,
}) => {
  await openSheet(page, 'added-two')
  await tapAfterWait(page, 'Remove that passkey')
  await settled(page)
  await tapAfterWait(page, 'Remove that passkey')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await page.evaluate(() => window.__passkeys.land())
  await expect(heading(page, 'Removed')).toBeVisible()
  await expect(sheet(page)).toContainText('The passkey is removed.')
})

test('a change that does not go through is said, and can be tried again', async ({
  page,
}) => {
  const fail = () => page.evaluate(() => window.__passkeys.fail())
  await openSheet(page, 'two')
  await tap(page, 'I lost this passkey')
  await settled(page)
  await tapAfterWait(page, 'Remove the passkey')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await fail()
  await expect(heading(page, 'Nothing changed')).toBeVisible()
  await expect(sheet(page)).toContainText('The lost passkey still works.')
  await tapAfterWait(page, 'Try again')
  await expect(button(page, 'Remove the passkey')).toBeVisible()

  await openSheet(page, 'one')
  await tap(page, 'Add a backup passkey')
  for (const name of [
    'Create the backup passkey',
    'Use the new passkey',
    'Approve the backup passkey',
  ]) {
    await settled(page)
    await tapAfterWait(page, name)
  }
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await fail()
  await expect(heading(page, 'Nothing changed')).toBeVisible()
  await expect(sheet(page)).not.toContainText(/lost/i)
  await tapAfterWait(page, 'Try again')
  await expect(button(page, 'Create the backup passkey')).toBeVisible()
})

test('where the account asks for the same approval again, it says why', async ({
  page,
}) => {
  const fail = () => page.evaluate(() => window.__passkeys.fail())
  // Step 1 of 3 is done.
  await openSheet(page, 'step')
  await expect(sheet(page)).not.toContainText('did not go through')
  await tapAfterWait(page, 'Approve step 2 of 3')
  await expect(heading(page, 'Step 2 of 3 is on its way')).toBeVisible()
  await fail()
  await expect(heading(page, 'Step 2 of 3')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'This step did not go through. Approve it again.'
  )
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  await tapAfterWait(page, 'Approve step 2 of 3')
  await expect(heading(page, 'Step 2 of 3 is on its way')).toBeVisible()
  await land(page)
  await expect(heading(page, 'Step 3 of 3')).toBeVisible()
  await expect(sheet(page)).not.toContainText('did not go through')

  await openSheet(page, 'added')
  await tapAfterWait(page, 'Remove that passkey')
  await expect(sheet(page)).toContainText(
    'Until it is removed, that passkey can still move your money on Stellar testnet.'
  )
  await settled(page)
  await tapAfterWait(page, 'Remove that passkey')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await fail()
  await expect(heading(page, 'Tipping is on hold')).toBeVisible()
  await expect(sheet(page)).toContainText(
    'This did not go through, and nothing changed.'
  )
  await expect(sheet(page).locator('.qt-passkeys__message')).toBeFocused()
  await expect(button(page, 'Remove that passkey')).toBeVisible()
})

test('a lost passkey that comes back is not called a new backup', async ({
  page,
}) => {
  // Opened while its removal was on its way.
  await openSheet(page, 'waiting')
  await expect(heading(page, 'Waiting for Stellar testnet')).toBeVisible()
  await page.evaluate(() =>
    window.__passkeys.set({
      now: null,
      passkeys: [
        { id: 'first', here: true, tested: true, addedAt: 0 },
        { id: 'backup', here: false, tested: true, addedAt: 0 },
      ],
    })
  )
  await expect(button(page, 'I lost this passkey')).toBeVisible()
  await expect(sheet(page)).not.toContainText('Backup passkey added')
})

/** What each state says, and the presses it offers. */
const STATES = [
  [
    'one',
    'With a backup passkey you can still open it.',
    'Add a backup passkey',
  ],
  ['off', 'A backup passkey cannot be added right now.', null],
  ['two', 'Either one opens your balance on Stellar testnet.', null],
  [
    'unproven',
    'Use your backup passkey once, so you know it opens this account.',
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
    'The passkeys of this account changed outside Quilltip. Another one may be able to move money from it on Stellar testnet.',
    'Check again',
  ],
  ['outside-wait', 'Quilltip finishes this by itself.', null],
  [
    'added',
    'A passkey was added to this account outside Quilltip.',
    'Remove that passkey',
    'Check again',
  ],
  [
    'two&signed-in-with=password',
    'You are signed in without a passkey.',
    'Sign out',
  ],
  [
    'step&signed-in-with=password',
    'You are signed in without a passkey.',
    'Sign out',
  ],
] as const

test('each state says what it is, and has a press only where there is something to do', async ({
  page,
}) => {
  for (const [state, words, ...presses] of STATES) {
    await openSheet(page, state)
    await expect(sheet(page), state).toContainText(words)
    await expect(sheet(page), state).not.toContainText(NEVER)
    await expect(
      sheet(page).locator('.qt-passkeys > .qt-button'),
      state
    ).toHaveText(presses.filter((press) => press !== null))
    if (!/^(one|off|two|unproven|waiting)(&|$)/.test(state))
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
    'Quilltip cannot change the passkeys of this account, or confirm that a lost one is gone. Write to us about it.'
  )
  expect(await asked(page)).toEqual(['look'])
  await tapAfterWait(page, 'Send feedback')
  await expect(
    page.getByRole('dialog', { name: 'Send feedback' })
  ).toBeVisible()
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

/** The account is read, and what the next prompt needs is here. */
const settled = (page: Page) =>
  expect(
    sheet(page).locator(
      '[data-screen="unfinished-reading"], .qt-button[aria-busy="true"]'
    )
  ).toHaveCount(0)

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
          await settled(page)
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
      await settled(page)
    }
    await start('one')
    await page.evaluate(() =>
      window.__passkeys.readyNext({
        answer: { kind: 'sign_in_again' },
      })
    )
    await enter('Add a backup passkey', 'Sign in again')
    await check('sign in again')
    await start('one')
    await page.evaluate(() => window.__passkeys.readyNext({ after: 600_000 }))
    await button(page, 'Add a backup passkey').press('Enter')
    await expect(heading(page, 'Add a backup passkey')).toBeVisible()
    await check('getting ready')
    await button(page, 'Back').press('Enter')
    await expect(button(page, 'Add a backup passkey')).toBeVisible()
    await enter('Add a backup passkey', 'Add a backup passkey')
    await check('before adding')
    await enter('Create the backup passkey', 'Use it once')
    await check('use it once')
    await enter('Use the new passkey', 'Approve it')
    await check('approve it')
    const added = async () => {
      await enter('Approve the backup passkey', 'Waiting for Stellar testnet')
      await land(page)
      await expect(heading(page, 'Backup passkey added')).toBeVisible()
      await settled(page)
    }
    await added()
    await check('added')
    for (const answer of [
      { kind: 'retry_tomorrow', context: 'add', lostStillWorks: false },
      { kind: 'sign_in_again' },
      null,
    ] as const) {
      await start('one')
      await enter('Add a backup passkey', 'Add a backup passkey')
      await enter('Create the backup passkey', 'Use it once')
      await enter('Use the new passkey', 'Approve it')
      await page.evaluate((answer) => {
        window.__passkeys.readyNext({ answer })
      }, answer)
      await added()
      await expect(sheet(page)).not.toContainText('Use it once now')
      await check(`added, and its test refused: ${answer?.kind}`)
    }
    await start('unproven')
    await enter('Test the backup passkey', 'Test your backup passkey')
    await check('test')
    await start('two')
    await page.evaluate(() => window.__passkeys.steps(3))
    await enter('I lost this passkey', 'Remove the lost passkey')
    await expect(button(page, 'Approve step 1 of 3')).toBeVisible()
    await settled(page)
    await check('before removing')
    await enter('Approve step 1 of 3', 'Step 1 of 3 is on its way')
    await check('a step on its way')
    await start('added')
    await page.evaluate(() => window.__passkeys.steps(3))
    await enter('Remove that passkey', 'Remove that passkey')
    await expect(button(page, 'Approve step 1 of 3')).toBeVisible()
    await settled(page)
    await check('before removing what was added')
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
