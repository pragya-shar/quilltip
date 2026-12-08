import { expect, test, type Locator, type Page } from '@playwright/test'

// You (`/you`) in the application shell over a stand-in backend
// (e2e/fixtures/you). Touch taps at 390 in Chromium and WebKit. Each test
// has a fresh browser, so a fresh backend.

type Backend = {
  user: {
    name: string
    username: string
    bio: string
    avatar: string | null
  } | null
  calls: { name: string; args: Record<string, unknown> }[]
}
const backend = (page: Page) =>
  page.evaluate(() => window.__you.state()) as Promise<Backend>
const writes = async (page: Page, name: string) =>
  (await backend(page)).calls.filter((c) => c.name === name)

async function tap(page: Page, target: Locator) {
  await expect(target).toBeVisible()
  await target.scrollIntoViewIfNeeded()
  const box = (await target.boundingBox())!
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
}

async function open(page: Page, seed = 'signed-in', query = '') {
  await page.goto(`/you?seed=${seed}${query}`)
  await page.evaluate(() => document.fonts.ready)
}

const head = (page: Page) => page.locator('.qt-you__head')
const profileSheet = (page: Page) =>
  page.getByRole('dialog', { name: 'Profile' })

async function openProfile(page: Page) {
  await tap(page, page.getByRole('button', { name: /^Name, handle and line/ }))
  await expect(profileSheet(page)).toBeVisible()
  await expect(profileSheet(page).getByLabel('Name')).toBeVisible()
}

test('You lists what works and nothing else', async ({ page }) => {
  await open(page)
  await expect(head(page)).toContainText('Kim Moreau')
  await expect(
    head(page).getByRole('link', { name: 'quilltip.me/kim' })
  ).toHaveAttribute('href', '/kim')
  await expect(
    page.getByRole('button', { name: /^Name, handle and line/ })
  ).toContainText('Kim Moreau · @kim')
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Delete account' })
  ).toBeVisible()
  // Send feedback is the last row, with no heading of its own.
  await expect(page.locator('.qt-you .qt-row').last()).toContainText(
    'Send feedback'
  )
  await expect(page.getByRole('heading', { name: 'Quilltip' })).toHaveCount(0)
  // No section for what has no backend yet.
  for (const words of [
    /passkey/i,
    /notification/i,
    /tip amount/i,
    /daily limit/i,
    /show my name/i,
  ])
    await expect(page.getByText(words)).toHaveCount(0)
})

test('a profile change shows at once, then is saved', async ({ page }) => {
  await open(page)
  await page.evaluate(() => window.__you.latency(1500))
  await openProfile(page)
  const name = profileSheet(page).getByLabel('Name')
  await name.fill('Kim M.')
  await profileSheet(page)
    .getByLabel('One line about you')
    .fill('Rivers, winters, and the books on one shelf.')
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(profileSheet(page)).toBeHidden()
  // At once, before the server has answered.
  await expect(head(page)).toContainText('Kim M.')
  expect((await backend(page)).user?.name).toBe('Kim Moreau')
  // Then saved, once, as the caller's own write.
  await expect
    .poll(async () => (await backend(page)).user?.name, { timeout: 5000 })
    .toBe('Kim M.')
  const calls = await writes(page, 'users:updateProfile')
  expect(calls).toEqual([
    {
      name: 'users:updateProfile',
      args: {
        name: 'Kim M.',
        bio: 'Rivers, winters, and the books on one shelf.',
      },
    },
  ])
  await expect(head(page)).toContainText('Kim M.')
})

test('a failed save rolls back plainly and says what did not save', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => {
    window.__you.latency(800)
    window.__you.failNext('users:updateProfile')
  })
  await openProfile(page)
  await profileSheet(page).getByLabel('Name').fill('Kim M.')
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(head(page)).toContainText('Kim M.')
  await expect(
    page.getByText('Your name was not saved. It is still Kim Moreau.')
  ).toBeVisible({ timeout: 5000 })
  await expect(head(page)).toContainText('Kim Moreau')
  await expect(head(page)).not.toContainText('Kim M.')
  expect((await backend(page)).user?.name).toBe('Kim Moreau')
})

test('a name the rule refuses is said in the form, and nothing is sent', async ({
  page,
}) => {
  await open(page)
  await openProfile(page)
  // The same rule the server applies (lib/profile/profileRules.ts); the
  // server's own refusal is tested in scripts/articles/you-handles.test.ts.
  await profileSheet(page).getByLabel('Name').fill('   ')
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(
    profileSheet(page).getByText('Enter the name readers will see.')
  ).toBeVisible()
  expect(await writes(page, 'users:updateProfile')).toEqual([])
})

test('a handle is checked as it is typed; reserved and taken ones cannot be saved', async ({
  page,
}) => {
  await open(page)
  await openProfile(page)
  const field = profileSheet(page).getByLabel('Handle')
  for (const reserved of ['you', 'shelf', 'settings', 'Signin', 'api']) {
    await field.fill(reserved)
    await expect(profileSheet(page)).toContainText('That handle is reserved.')
  }
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(profileSheet(page)).toBeVisible()
  await field.fill('noor')
  await expect(profileSheet(page)).toContainText('That handle is taken.')
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(profileSheet(page)).toBeVisible()
  expect(await writes(page, 'handles:changeHandle')).toEqual([])
})

test('a new handle shows at once and is saved; a failure takes it back', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => window.__you.latency(1000))
  await openProfile(page)
  await profileSheet(page).getByLabel('Handle').fill('kim_m')
  await expect(profileSheet(page)).toContainText('quilltip.me/kim_m is free.', {
    timeout: 5000,
  })
  await expect(profileSheet(page)).toContainText(
    'Links with your old handle keep working.'
  )
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(head(page)).toContainText('quilltip.me/kim_m')
  await expect
    .poll(async () => (await backend(page)).user?.username, { timeout: 5000 })
    .toBe('kim_m')
  expect(await writes(page, 'handles:changeHandle')).toHaveLength(1)

  await page.evaluate(() => window.__you.failNext('handles:changeHandle'))
  await openProfile(page)
  await profileSheet(page).getByLabel('Handle').fill('kim_two')
  await expect(profileSheet(page)).toContainText(
    'quilltip.me/kim_two is free.',
    {
      timeout: 5000,
    }
  )
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(head(page)).toContainText('quilltip.me/kim_two')
  await expect(
    page.getByText('Your handle was not changed. It is still @kim_m.')
  ).toBeVisible({ timeout: 5000 })
  await expect(head(page)).toContainText('quilltip.me/kim_m')
  await expect(head(page)).not.toContainText('kim_two')
})

test('a new photo shows once it is stored; a failed upload says so and keeps the photo', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => window.__you.latency(800))
  await openProfile(page)
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64'
  )
  const choose = async () => {
    const chooser = page.waitForEvent('filechooser')
    await tap(
      page,
      profileSheet(page).getByRole('button', {
        name: /^(Add|Change) a? ?photo$/,
      })
    )
    await (
      await chooser
    ).setFiles({ name: 'me.png', mimeType: 'image/png', buffer: png })
  }
  await choose()
  // While it uploads: the button is busy and nothing from this device shows.
  await expect(
    profileSheet(page).getByRole('button', { name: 'Add a photo' })
  ).toHaveAttribute('aria-busy', 'true')
  await expect(head(page).locator('img')).toHaveCount(0)
  // Stored: it shows, from the stored address.
  await expect(head(page).locator('img')).toHaveAttribute(
    'src',
    '/images/quilltip-logo.png'
  )
  expect((await backend(page)).user?.avatar).toBe('/images/quilltip-logo.png')
  // Set by the upload the account owns; the profile update carries no photo.
  expect(await writes(page, 'uploads:updateUserAvatar')).toHaveLength(1)
  expect(await writes(page, 'users:updateProfile')).toEqual([])

  await page.evaluate(() => window.__you.failUpload())
  await choose()
  await expect(page.getByText(/^Your photo was not saved\./)).toBeVisible({
    timeout: 5000,
  })
  // The photo the account has stays.
  await expect(head(page).locator('img')).toHaveAttribute(
    'src',
    '/images/quilltip-logo.png'
  )
})

test('sign out uses the shell’s sign-out and lands on Today', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() =>
    sessionStorage.setItem(
      'quilltip:sign-in-intent',
      JSON.stringify({ v: 1, savedAt: Date.now(), intent: {} })
    )
  )
  await tap(page, page.getByRole('button', { name: 'Sign out' }))
  await page.waitForURL((url) => url.pathname === '/')
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible()
  expect((await backend(page)).user).toBeNull()
  expect(
    await page.evaluate(() => sessionStorage.getItem('quilltip:sign-in-intent'))
  ).toBeNull()
})

test('delete account says what it means, deletes nothing, and its one action is to ask', async ({
  page,
}) => {
  await open(page)
  // Nothing opens or runs from an address.
  await page.goto('/you?delete=1#delete')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await tap(page, page.getByRole('button', { name: 'Delete account' }))
  const sheet = page.getByRole('dialog', {
    name: 'Delete your account',
    exact: true,
  })
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText(
    'Quilltip cannot delete an account from the app yet. You can send a request to delete it. Sending it deletes nothing.'
  )
  await expect(sheet).toContainText(
    'An account that holds money cannot be deleted: a balance, or earnings on their way or ready to withdraw.'
  )
  await expect(sheet).not.toContainText(/settle/i)
  await expect(
    sheet.getByRole('link', { name: 'See your balance' })
  ).toHaveAttribute('href', '/pocket')
  await expect(sheet).not.toContainText(/withdraw it/i)
  await expect(sheet).toContainText('Tips already sent. They are final.')
  await expect(sheet).not.toContainText(/public record/i)
  await expect(sheet).toContainText(
    'Articles you published. They stay published, and a permanent copy can never be removed.'
  )
  await expect(sheet).toContainText('Your name, line and photo.')
  await expect(sheet).toContainText(
    'Your handle is retired. No one else can ever take it.'
  )
  await expect(sheet).toContainText('You can also write to legal@quilltip.me.')
  await expect(sheet).not.toContainText(/email address on your account/i)
  await expect(sheet).not.toContainText('the articles you published')
  await expect(sheet).toContainText('Deleting cannot be undone.')
  await expect(sheet).not.toContainText(/testnet/i)
  // One action, and it asks: no button says it deletes.
  await expect(sheet.getByRole('button')).toHaveCount(2)
  await expect(sheet.getByRole('button', { name: 'Close' })).toHaveCount(1)
  await expect(
    sheet.getByRole('button', { name: 'Ask to delete my account' })
  ).toHaveCount(1)
  await expect(
    sheet.getByRole('link', { name: 'legal@quilltip.me' })
  ).toHaveAttribute('href', 'mailto:legal@quilltip.me')
  expect((await backend(page)).calls).toEqual([])

  await tap(
    page,
    sheet.getByRole('button', { name: 'Ask to delete my account' })
  )
  await expect(sheet).toBeHidden()
  const ask = page.getByRole('dialog', { name: 'Ask to delete your account' })
  await expect(ask).toBeVisible()
  await expect(ask.getByLabel('Something else')).toBeChecked()
  await expect(ask.getByLabel('Tell us more')).toHaveValue(
    'Please delete my Quilltip account.'
  )
  await tap(page, ask.getByRole('button', { name: 'Send the request' }))
  // The sheet's own status (the shell's toast list is a status region too).
  await expect(
    ask.getByRole('status').filter({ hasText: 'Your request is sent.' })
  ).toBeVisible()
  await expect(ask).toContainText(
    'Nothing is deleted yet, and your account stays as it is.'
  )
  await expect(ask).not.toContainText(/refund|transfer|within|days|reply/i)
  await expect(ask).not.toContainText(/we read every/i)
  const sent = await writes(page, 'feedback:submit')
  expect(sent).toHaveLength(1)
  expect(sent[0]!.args).toMatchObject({
    category: 'other',
    message: 'Please delete my Quilltip account.',
    pagePath: '/you/delete',
  })
  expect((await backend(page)).user?.username).toBe('kim')
})

test.describe('delete account reads the balance from the shell', () => {
  const deleteSheet = async (page: Page, query: string) => {
    await page.goto(`/you?seed=signed-in&${query}`)
    await page.evaluate(() => document.fonts.ready)
    await tap(page, page.getByRole('button', { name: 'Delete account' }))
    const sheet = page.getByRole('dialog', {
      name: 'Delete your account',
      exact: true,
    })
    await expect(sheet).toBeVisible()
    return sheet
  }
  const rule =
    'An account that holds money cannot be deleted: a balance, or earnings on their way or ready to withdraw.'

  test('money held: the figure, and why the account stays', async ({
    page,
  }) => {
    const sheet = await deleteSheet(page, 'balance=250')
    const figure = sheet.locator('.qt-money')
    await expect(figure).toContainText('Ready to tip')
    await expect(figure.locator('[aria-hidden="true"]').first()).toHaveText(
      '$2.50'
    )
    await expect(figure.locator('.qt-money__approx')).toHaveCount(0)
    await expect(sheet).toContainText(
      'This account holds money, so it cannot be deleted. Earnings on their way or ready to withdraw also keep an account from being deleted.'
    )
    await expect(sheet).not.toContainText(rule)
    await expect(
      sheet.getByRole('link', { name: 'See your balance' })
    ).toHaveAttribute('href', '/pocket')
    expect((await backend(page)).calls).toEqual([])
  })

  test('a converted balance reads about', async ({ page }) => {
    const sheet = await deleteSheet(page, 'balance=1840&converted=1')
    const figure = sheet.locator('.qt-money')
    await expect(figure.locator('[aria-hidden="true"]').first()).toHaveText(
      '≈$18.40'
    )
    await expect(figure.locator('.qt-visually-hidden')).toHaveText(
      'about 18 dollars 40'
    )
  })

  test('nothing held, or no figure known: the rule, with no figure', async ({
    page,
  }) => {
    for (const query of ['balance=0', 'none=1']) {
      const sheet = await deleteSheet(page, query)
      await expect(sheet.locator('.qt-money')).toHaveCount(0)
      await expect(sheet).toContainText(rule)
      await expect(sheet).not.toContainText('This account holds money')
    }
  })
})

test('feedback is sent once, in the sheet, with the server’s rules', async ({
  page,
}) => {
  await open(page)
  await tap(page, page.getByRole('button', { name: /^Send feedback/ }))
  const sheet = page.getByRole('dialog', { name: 'Send feedback' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByLabel('Something isn’t working')).toBeChecked()
  await sheet.getByLabel('An idea or request').check()
  const message = sheet.getByLabel('Tell us more')
  await message.fill('short')
  await tap(page, sheet.getByRole('button', { name: 'Send feedback' }))
  await expect(
    sheet.getByText('Write at least 10 characters so we can act on it.')
  ).toBeVisible()
  await expect(message).toBeFocused()
  expect(await writes(page, 'feedback:submit')).toEqual([])

  await message.fill('The handle field could say which part is taken.')
  await message.press('ControlOrMeta+Enter')
  await expect(
    sheet.getByRole('heading', {
      name: 'Thanks. Your message is saved for the Quilltip team.',
    })
  ).toBeFocused()
  // Says only what is true of where feedback goes.
  await expect(sheet).not.toContainText(/we read every/i)
  await expect(sheet).not.toContainText(/straight to/i)
  expect(await writes(page, 'feedback:submit')).toEqual([
    {
      name: 'feedback:submit',
      args: {
        category: 'idea',
        message: 'The handle field could say which part is taken.',
        pagePath: '/you',
      },
    },
  ])

  // Over the hourly limit: the server's words, and nothing is lost.
  await page.evaluate(() => window.__you.feedbackSent(5))
  await tap(page, sheet.getByRole('button', { name: 'Send more feedback' }))
  await sheet
    .getByLabel('Tell us more')
    .fill('One more note, past the hourly limit.')
  await tap(page, sheet.getByRole('button', { name: 'Send feedback' }))
  // The form's own alert (the shell's toast list is an alert region too).
  await expect(sheet.locator('form [role="alert"]')).toHaveText(
    "You've sent a lot of feedback this hour. Try again in 42 minutes."
  )
  await expect(sheet.getByLabel('Tell us more')).toHaveValue(
    'One more note, past the hourly limit.'
  )
})

test('signed out, You asks to sign in', async ({ page }) => {
  await open(page, 'signed-out')
  await expect(page.getByText('Sign in to see your account.')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
    'href',
    '/signin?returnTo=%2Fyou'
  )
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0)
})

test('a new account is asked to choose a name and handle, not shown a made-up one', async ({
  page,
}) => {
  await open(page, 'new')
  await expect(head(page)).toContainText('Your account')
  await expect(head(page)).not.toContainText('q1af2e7b996544ff888a')
  await expect(head(page).getByRole('link')).toHaveCount(0)
  // No name yet: the mark beside it has no letter.
  await expect(head(page).locator('.qt-avatar')).toHaveText('')
  await tap(
    page,
    page.getByRole('button', { name: /^Choose your name and handle/ })
  )
  const sheet = profileSheet(page)
  await expect(sheet.getByLabel('Name')).toHaveValue('')
  await expect(sheet.getByLabel('Handle')).toHaveValue('')
  // The handle follows the name until it is edited.
  await sheet.getByLabel('Name').fill('Ada Reader')
  await expect(sheet.getByLabel('Handle')).toHaveValue('ada_reader')
  await expect(sheet).toContainText('quilltip.me/ada_reader is free.')
  // A new account has no old links to speak of.
  await expect(sheet).not.toContainText('Links with your old handle')
  await tap(page, sheet.getByRole('button', { name: 'Save' }))
  await expect(sheet).toBeHidden()
  await expect(head(page)).toContainText('Ada Reader')
  await expect(head(page).locator('.qt-avatar')).toHaveText('AR')
  await expect(
    head(page).getByRole('link', { name: 'quilltip.me/ada_reader' })
  ).toBeVisible()
  await expect
    .poll(async () => (await backend(page)).user?.username)
    .toBe('ada_reader')
  expect((await backend(page)).user?.name).toBe('Ada Reader')
})

test('a handle edited by hand stops following the name', async ({ page }) => {
  await open(page, 'new')
  await tap(
    page,
    page.getByRole('button', { name: /^Choose your name and handle/ })
  )
  const sheet = profileSheet(page)
  await sheet.getByLabel('Handle').fill('ada')
  await sheet.getByLabel('Name').fill('Ada Reader')
  await expect(sheet.getByLabel('Handle')).toHaveValue('ada')
})

// The phone widths the projects do not run: 320 (the smallest phones),
// 375 (small iPhone) and 412 (common Android), each at the normal text size
// and at 200%. Run once per engine, from the 390 project, at each seed.
// Every row of You is inside the page with no sideways scroll, at least
// 56 px tall, and shows its words whole: a row that does not fit wraps.
test.describe('You rows at 320, 375 and 412, and at 200% text', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!testInfo.project.name.endsWith('-390'), 'once per engine')
  })
  for (const width of [320, 375, 412])
    for (const text of [100, 200])
      for (const seed of ['signed-in', 'new', 'passkey'])
        test(`at ${width}, text ${text}%, ${seed}: every row fits`, async ({
          page,
        }) => {
          await page.setViewportSize({ width, height: 812 })
          await open(page, seed)
          // The browser's text size, as a reader sets it: the root size.
          await page.evaluate(
            (percent) =>
              void (document.documentElement.style.fontSize = `${percent}%`),
            text
          )
          const rows = page.locator('.qt-you .qt-row')
          await expect(rows.first()).toBeVisible()
          expect(await rows.count()).toBeGreaterThanOrEqual(3)
          const measured = await page.evaluate(() => {
            const page = document.documentElement
            return {
              overflow: page.scrollWidth - page.clientWidth,
              rows: [...document.querySelectorAll('.qt-you .qt-row')].map(
                (row) => {
                  const box = row.getBoundingClientRect()
                  const cut = [
                    ...row.querySelectorAll(
                      '.qt-row__title, .qt-row__subtitle'
                    ),
                  ]
                    .filter((part) => part.scrollWidth > part.clientWidth + 0.5)
                    .map((part) => part.textContent)
                  return {
                    text: row.textContent,
                    left: box.left,
                    right: box.right,
                    height: box.height,
                    cut,
                  }
                }
              ),
            }
          })
          expect(measured.overflow, 'sideways scroll').toBeLessThanOrEqual(0)
          for (const row of measured.rows) {
            expect(row.left, row.text ?? '').toBeGreaterThanOrEqual(0)
            expect(row.right, row.text ?? '').toBeLessThanOrEqual(width)
            expect(row.height, row.text ?? '').toBeGreaterThanOrEqual(56)
            expect(row.cut, row.text ?? '').toEqual([])
          }
          // The account's own words in the head wrap; they never widen it.
          const head = await page
            .locator('.qt-you__head')
            .evaluate((el) => el.getBoundingClientRect().right)
          expect(head).toBeLessThanOrEqual(width)
        })
})

// Quilltip never recovers money; an email restores the profile only.
const ONLY_YOU = 'Only you can send tips or withdraw from your balance.'
const NO_BACKUP =
  'If you lose every passkey and have no backup, your balance cannot be recovered.'

test('under Account, an account that is not a passkey account is told only it can send tips or withdraw', async ({
  page,
}) => {
  await open(page)
  const account = page.locator('section[aria-labelledby="you-account"]')
  await expect(account.locator('.qt-you__money')).toHaveText(ONLY_YOU)
  await expect(page.getByText(NO_BACKUP)).toHaveCount(0)
  await expect(page.locator('.qt-you')).not.toContainText(/email/i)
})

test('a passkey account is told only what losing every passkey means', async ({
  page,
}) => {
  await open(page, 'passkey')
  const account = page.locator('section[aria-labelledby="you-account"]')
  await expect(account.locator('.qt-you__money')).toHaveText(NO_BACKUP)
  await expect(page.getByText(ONLY_YOU)).toHaveCount(0)
  // No way to add a backup passkey is offered until one exists.
  await expect(page.getByText(/backup passkey/i)).toHaveCount(0)
  await expect(page.locator('.qt-you')).not.toContainText(/email/i)
})

test('a passkey account is told which balance it would lose', async ({
  page,
}) => {
  // The page shows no balance of its own: the sentence names the amount.
  await open(page, 'passkey', '&balance=300')
  const account = page.locator('section[aria-labelledby="you-account"]')
  await expect(account.locator('.qt-you__money')).toHaveText(
    'If you lose every passkey and have no backup, your $3.00 balance cannot be recovered.'
  )
  await expect(page.getByText(/this balance/)).toHaveCount(0)
})

test('a backend that does not say the account kind: no sentence on money', async ({
  page,
}) => {
  await open(page, 'older-backend')
  await expect(
    page.getByRole('button', { name: 'Delete account' })
  ).toBeVisible()
  await expect(page.locator('.qt-you__money')).toHaveCount(0)
  await expect(page.getByText(ONLY_YOU)).toHaveCount(0)
  await expect(page.getByText(NO_BACKUP)).toHaveCount(0)
})
