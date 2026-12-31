import { expect, test, type Locator, type Page } from '@playwright/test'
import { PRESS_HOLD_MS, SELF_CLOSE_HOLD_MS } from '../system/pressGuard'
import { horizontalOverflow, pastTheEdge } from './helpers/systemAudit'
import { FONTS, setInAWideFont, unreadableWords } from './helpers/wideFont'

// You (`/you`) in the application shell over a stand-in backend
// (e2e/fixtures/you). Touch taps at 390 in Chromium and WebKit. Each test
// has a fresh browser, so a fresh backend.

type Backend = {
  user: {
    name: string
    username: string
    bio: string
    avatar: string | null
    links?: string[]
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
  await tap(page, page.getByRole('button', { name: /^Name, handle and links/ }))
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
    page.getByRole('button', { name: /^Name, handle and links/ })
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

for (const [font, wideFont] of FONTS)
  test(`in large text and ${font} the name reads in whole words; at the usual size it is beside the picture`, async ({
    page,
  }, info) => {
    test.skip(!/-390$/.test(info.project.name), 'view set here')
    for (const seed of ['new', 'signed-in']) {
      await open(page, seed)
      if (wideFont) await setInAWideFont(page)
      const name = head(page).locator('.qt-you__name')
      await expect(name).toBeVisible()
      for (const width of [320, 390]) {
        const at = `${seed} at ${width}`
        await page.setViewportSize({ width, height: 844 })
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '100%'
        })
        const picture = (await head(page).locator('.qt-avatar').boundingBox())!
        const beside = (await name.boundingBox())!
        expect(beside.x, at).toBeGreaterThan(picture.x + picture.width)
        expect(beside.y, at).toBeLessThan(picture.y + picture.height)
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%'
        })
        expect(await unreadableWords(head(page)), at).toEqual([])
      }
    }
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

test('links are added by touch, saved as whole addresses, and removed by clearing the field', async ({
  page,
}) => {
  await open(page)
  await openProfile(page)
  const sheet = profileSheet(page)
  const link = (n: number) => sheet.getByLabel(`Link ${n}`)
  const save = sheet.getByRole('button', { name: 'Save' })
  const add = sheet.getByRole('button', { name: 'Add another link' })
  await expect(
    sheet.getByRole('group', { name: 'Your links' })
  ).toHaveAccessibleDescription(
    'Your website or social pages. They show on your page once you have a published article. Quilltip does not check them.'
  )
  await expect(link(2)).toHaveCount(0)
  await link(1).fill('kim.example')
  for (const n of [2, 3, 4]) {
    await tap(page, add)
    await expect(link(n)).toBeFocused()
  }
  // Four fields at most.
  await expect(add).toHaveCount(0)
  await link(2).fill('https://social.example/@kim')
  await link(4).fill('https://kim.example/')
  await tap(page, save)
  await expect(sheet).toBeHidden()
  const calls = () => writes(page, 'users:updateProfile')
  await expect
    .poll(async () => (await calls()).map((c) => c.args))
    .toEqual([
      { links: ['https://kim.example/', 'https://social.example/@kim'] },
    ])

  // Open again: the saved ones, and no empty field.
  await expect
    .poll(async () => (await backend(page)).user?.links)
    .toEqual(['https://kim.example/', 'https://social.example/@kim'])
  await page.reload()
  await openProfile(page)
  await expect(link(1)).toHaveValue('https://kim.example/')
  await expect(link(2)).toHaveValue('https://social.example/@kim')
  await expect(link(3)).toHaveCount(0)
  await link(1).fill('')
  await tap(page, save)
  await expect
    .poll(async () => (await backend(page)).user?.links)
    .toEqual(['https://social.example/@kim'])
})

test('with the keyboard alone, a link the rule refuses is said and gets the focus, and nothing is sent', async ({
  page,
  browserName,
}) => {
  // Safari moves to a button with Tab only with Option.
  const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab'
  await open(page)
  await openProfile(page)
  const sheet = profileSheet(page)
  const link = (n: number) => sheet.getByLabel(`Link ${n}`)
  await sheet.getByLabel('One line about you').focus()
  await page.keyboard.press(tab)
  await expect(link(1)).toBeFocused()
  await page.keyboard.type('https://kim.example')
  await page.keyboard.press(tab)
  await expect(
    sheet.getByRole('button', { name: 'Add another link' })
  ).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(link(2)).toBeFocused()
  for (const typed of [
    'http://kim.example',
    'javascript:alert(1)',
    'kim@social.example',
    'https://kim@social.example',
    'https://192.168.0.1/',
  ]) {
    await link(2).fill(typed)
    await sheet.getByLabel('Name').focus()
    await page.keyboard.press('Enter')
    await expect(link(2), typed).toBeFocused()
    await expect(link(2), typed).toHaveAccessibleDescription(
      'Enter a full link starting with https://'
    )
    await expect(link(1), typed).not.toHaveAttribute('aria-invalid')
  }
  expect(await writes(page, 'users:updateProfile')).toEqual([])
  await link(2).fill('')
  await page.keyboard.type('social.example/@kim')
  await expect(sheet.locator('[aria-invalid]')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expect(sheet).toBeHidden()
  await expect
    .poll(async () => (await backend(page)).user?.links)
    .toEqual(['https://kim.example/', 'https://social.example/@kim'])
})

test('links that were not saved go back, and a notice says so', async ({
  page,
}) => {
  await open(page)
  await page.evaluate(() => window.__you.failNext('users:updateProfile'))
  await openProfile(page)
  await profileSheet(page).getByLabel('Link 1').fill('kim.example')
  await tap(page, profileSheet(page).getByRole('button', { name: 'Save' }))
  await expect(
    page.getByText(
      'Your links were not saved. They are back to what they were.'
    )
  ).toBeVisible({ timeout: 5000 })
  // A press just after a sheet closes is held back.
  await page.waitForTimeout(PRESS_HOLD_MS + 50)
  await openProfile(page)
  await expect(profileSheet(page).getByLabel('Link 1')).toHaveValue('')
})

/** A photo of one point, for the cases that send one. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
)

for (const [font, wideFont] of FONTS)
  test(`the link fields fit a narrow phone in large text and ${font}`, async ({
    page,
  }, info) => {
    test.skip(!/-390$/.test(info.project.name), 'view set here')
    await open(page)
    if (wideFont) await setInAWideFont(page)
    await page.setViewportSize({ width: 320, height: 568 })
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%'
    })
    await openProfile(page)
    const sheet = profileSheet(page)
    for (let n = 1; n < 4; n++)
      await tap(page, sheet.getByRole('button', { name: 'Add another link' }))
    await sheet.getByLabel('Link 4').fill('http://kim.example')
    await tap(page, sheet.getByRole('button', { name: 'Save' }))
    await expect(sheet.getByLabel('Link 4')).toBeFocused()
    await expect(
      sheet.getByText('Enter a full link starting with https://')
    ).toBeVisible()
    expect(await pastTheEdge(page)).toEqual([])
    expect(await unreadableWords(sheet.locator('.qt-you__links'))).toEqual([])
  })

for (const [font, wideFont] of FONTS)
  test(`in large text and ${font} the photo's buttons stay on the page; at the usual size they are beside the picture`, async ({
    page,
  }, info) => {
    test.skip(!/-390$/.test(info.project.name), 'view set here')
    await open(page)
    if (wideFont) await setInAWideFont(page)
    await openProfile(page)
    const row = profileSheet(page).locator('.qt-you__photo')
    for (const photo of ['no photo', 'a photo']) {
      if (photo === 'a photo') {
        await row.locator('input[type="file"]').setInputFiles({
          name: 'photo.png',
          mimeType: 'image/png',
          buffer: PNG,
        })
        await expect(
          row.getByRole('button', { name: 'Remove photo' })
        ).toBeVisible()
      }
      for (const width of [320, 390]) {
        const at = `${photo} at ${width}`
        await page.setViewportSize({ width, height: 844 })
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '100%'
        })
        const picture = (await row.locator('.qt-avatar').boundingBox())!
        const button = (await row.getByRole('button').first().boundingBox())!
        expect(button.x, at).toBeGreaterThan(picture.x + picture.width)
        expect(button.y, at).toBeLessThan(picture.y + picture.height)
        expect(await pastTheEdge(page), at).toEqual([])
        await page.evaluate(() => {
          document.documentElement.style.fontSize = '200%'
        })
        expect(await pastTheEdge(page), `${at}, large`).toEqual([])
        expect(await unreadableWords(row), `${at}, large`).toEqual([])
      }
    }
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

// The server is asked 300 ms after the last letter: these presses come before
// it has answered. A tap can take longer than that to be made, so the answer
// about the taken handle waits for the tap.
for (const [when, ms] of [
  ['at once', 0],
  ['250 ms later', 250],
] as const) {
  test(`Save pressed before the answer about a free handle, which comes ${when}, saves once`, async ({
    page,
  }) => {
    await open(page)
    await page.evaluate((after) => window.__you.handleAnswer(after), ms)
    await openProfile(page)
    const field = profileSheet(page).getByLabel('Handle')
    await field.fill('kim_m')
    await field.press('Enter')
    await expect(profileSheet(page)).toBeHidden()
    await expect(head(page)).toContainText('quilltip.me/kim_m')
    await expect
      .poll(async () => (await backend(page)).user?.username)
      .toBe('kim_m')
    expect(await writes(page, 'handles:changeHandle')).toHaveLength(1)
  })

  test(`Save pressed before the answer about a taken handle, which comes ${when}, goes to it`, async ({
    page,
  }) => {
    await open(page)
    await page.evaluate(() => window.__you.handleAnswer(null))
    await openProfile(page)
    const sheet = profileSheet(page)
    await sheet.getByLabel('Handle').fill('noor')
    await sheet.getByLabel('Name').focus()
    await tap(page, sheet.getByRole('button', { name: 'Save' }))
    await expect(sheet).not.toContainText('That handle is taken.')
    await page.evaluate((after) => window.__you.handleAnswer(after), ms)
    await expect(sheet).toContainText('That handle is taken.')
    await expect(sheet.getByLabel('Handle')).toBeFocused()
    expect(await writes(page, 'handles:changeHandle')).toEqual([])
  })
}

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
  const choose = async (buffer = PNG) => {
    const chooser = page.waitForEvent('filechooser')
    await tap(
      page,
      profileSheet(page).getByRole('button', {
        name: /^(Add|Change) a? ?photo$/,
      })
    )
    await (
      await chooser
    ).setFiles({ name: 'me.png', mimeType: 'image/png', buffer })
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

  // A file the browser cannot open: it says so, and sends nothing.
  await choose(Buffer.from('not a picture'))
  await expect(
    page.getByText(
      'Your photo was not saved. This picture can’t be used. The file may be damaged. Choose another one.'
    )
  ).toBeVisible({ timeout: 5000 })
  expect(await writes(page, 'uploads:updateUserAvatar')).toHaveLength(1)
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

// A saved first tip: signing out drops it, which needs a connection.
test.describe('signing out with a saved first tip', () => {
  const TIP = '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
  const ONLINE =
    'Your $1 tip to Tomás Reyes is saved, not sent. Signing out drops it. Stellar testnet. No cash value.'
  const OFFLINE =
    'Your $1 tip to Tomás Reyes is saved, not sent. You are offline, so signing out cannot drop it yet. Open Quilltip here again with a connection, and it is dropped. Until then it can still be sent. Stellar testnet. No cash value.'
  const question = (page: Page) =>
    page.getByRole('alertdialog', { name: 'Sign out?' })
  const ask = async (page: Page) => {
    await tap(page, page.getByRole('button', { name: 'Sign out', exact: true }))
    await expect(question(page)).toBeVisible()
    await question(page).evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished))
    )
  }

  test('the question says what the connection allows, and Stay keeps the tip', async ({
    page,
  }) => {
    await open(page)
    await page.evaluate((id) => window.__you.saveTip(id), TIP)
    await ask(page)
    await expect(question(page).getByText(ONLINE)).toBeVisible()
    await tap(page, question(page).getByRole('button', { name: 'Stay' }))
    await expect(question(page)).toHaveCount(0)

    // A press just after a dialog closes is held back.
    await page.waitForTimeout(PRESS_HOLD_MS + 50)
    await page.context().setOffline(true)
    await ask(page)
    await expect(question(page).getByText(OFFLINE)).toBeVisible()
    await tap(page, question(page).getByRole('button', { name: 'Stay' }))
    await expect(question(page)).toHaveCount(0)
    await page.context().setOffline(false)
    expect((await backend(page)).user).not.toBeNull()
    // Not marked: nothing asks for its drop.
    const note = await page.evaluate(
      (id) => localStorage.getItem(`quilltip:saved-tip:${id}`),
      TIP
    )
    expect(JSON.parse(note!)).toEqual({ ends: expect.any(Number) })
  })

  // On a small phone, with the page scrolled a little, "Sign out anyway"
  // comes where "Sign out" was pressed: the second tap of a double tap lands
  // on it. It takes no pointer's press for a second after the question comes.
  for (const gap of [120, 300])
    test(`a second tap ${gap} ms after the tap on Sign out, where "Sign out anyway" comes under the finger, signs nobody out`, async ({
      page,
    }, info) => {
      test.skip(!/-390$/.test(info.project.name), 'view set here')
      await page.setViewportSize({ width: 320, height: 568 })
      const anyway = () =>
        question(page).getByRole('button', { name: 'Sign out anyway' })
      const signOut = page.getByRole('button', {
        name: 'Sign out',
        exact: true,
      })
      // Where each finger goes down, heard from the page's start: a click
      // that is held may not reach a listener added later.
      await page.addInitScript(() => {
        const taps: string[] = []
        Object.assign(window, { __taps: taps })
        window.addEventListener(
          'pointerdown',
          (event) =>
            taps.push(
              (event.target as Element).closest('button')?.textContent ?? ''
            ),
          true
        )
      })
      // Where the button comes: read on a page load of its own.
      await open(page)
      await page.evaluate((id) => window.__you.saveTip(id), TIP)
      await ask(page)
      const there = (await anyway().boundingBox())!
      const y = there.y + there.height / 2
      // A new page load, its first question, and "Sign out" at that place.
      await open(page)
      await page.evaluate((id) => window.__you.saveTip(id), TIP)
      const before = (await signOut.boundingBox())!
      await page.evaluate(
        (by) => window.scrollBy(0, by),
        before.y + before.height / 2 - y
      )
      const box = (await signOut.boundingBox())!
      expect(Math.abs(box.y + box.height / 2 - y)).toBeLessThan(4)
      const x = Math.max(box.x, there.x) + 20
      expect(x).toBeLessThan(Math.min(box.x + box.width, there.x + there.width))
      const taps = () =>
        page.evaluate(() => (window as unknown as { __taps: string[] }).__taps)

      const first = Date.now()
      await page.touchscreen.tap(x, y)
      // No sooner than the gap, and not before the question is drawn.
      await expect(anyway()).toBeAttached()
      await page.waitForTimeout(Math.max(0, gap - (Date.now() - first)))
      await page.touchscreen.tap(x, y)
      expect(await taps()).toEqual(['Sign out', 'Sign out anyway'])
      await page.waitForTimeout(500)
      await expect(question(page)).toBeVisible()
      expect((await backend(page)).user).not.toBeNull()
      expect(new URL(page.url()).pathname).toBe('/you')
      // A press after that second is the person's own.
      await page.waitForTimeout(SELF_CLOSE_HOLD_MS)
      await tap(page, anyway())
      await page.waitForURL((url) => url.pathname === '/')
      expect((await backend(page)).user).toBeNull()
    })

  for (const [font, wide] of FONTS)
    for (const { width, height, text } of [
      { width: 320, height: 640, text: 100 },
      { width: 320, height: 640, text: 200 },
      // An iPhone at 200% Page Zoom.
      { width: 201, height: 357, text: 100 },
    ])
      test(`offline, ${width} by ${height} at ${text}% text in ${font}: every word reads whole and both answers are in reach`, async ({
        page,
      }, info) => {
        test.skip(!/-390$/.test(info.project.name), 'view set here')
        await page.setViewportSize({ width, height })
        await open(page)
        await page.evaluate(
          ({ id, text }) => {
            document.documentElement.style.fontSize = `${text}%`
            window.__you.saveTip(id)
          },
          { id: TIP, text }
        )
        if (wide) await setInAWideFont(page)
        await page.context().setOffline(true)
        await ask(page)
        await page.screenshot({ path: info.outputPath('question.png') })
        await expect(question(page).getByText(OFFLINE)).toBeVisible()
        // It opens on its title, and nothing is drawn outside its panel.
        await expect(
          question(page).getByRole('heading', { name: 'Sign out?' })
        ).toBeInViewport({ ratio: 1 })
        const panel = question(page).locator('.qt-modal__panel')
        await expect(panel).toBeInViewport({ ratio: 1 })
        expect(
          await panel.evaluate((el) => {
            const kept = getComputedStyle(el).overflowY !== 'visible'
            return kept || el.scrollHeight <= el.clientHeight
          })
        ).toBe(true)
        expect(await unreadableWords(question(page))).toEqual([])
        expect(await horizontalOverflow(page)).toMatchObject({ offenders: [] })
        // Both answers, one after the other, by a real scroll of the panel.
        for (const name of ['Sign out anyway', 'Stay']) {
          const button = question(page).getByRole('button', { name })
          await button.scrollIntoViewIfNeeded()
          await expect(button).toBeInViewport({ ratio: 1 })
        }
        // Neither grows past the column they share.
        const [leave, stay] = await question(page)
          .locator('.qt-modal__actions > .qt-button')
          .evaluateAll((all) => all.map((el) => el.getBoundingClientRect()))
        expect(leave!.width).toBeCloseTo(stay!.width, 1)
        await page.screenshot({ path: info.outputPath('answers.png') })
        // A finger on the answer gets it.
        await page.context().setOffline(false)
        await tap(page, question(page).getByRole('button', { name: 'Stay' }))
        await expect(question(page)).toHaveCount(0)
      })
})

test('delete account says what it means, deletes nothing, and its one action is to ask', async ({
  page,
}) => {
  await open(page)
  // Nothing opens or runs from an address.
  await page.goto('/you?delete=1#delete')
  // The page first: before it is drawn there is no dialog either.
  const deleteAccount = page.getByRole('button', { name: 'Delete account' })
  await expect(deleteAccount).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  await tap(page, deleteAccount)
  const sheet = page.getByRole('dialog', {
    name: 'Delete your account',
    exact: true,
  })
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText(
    'Quilltip cannot delete an account from the app yet. You can send a request to delete it. Sending it deletes nothing.'
  )
  await expect(sheet).toContainText(
    'An account that holds its own money cannot be deleted: a balance, or earnings on their way or ready to withdraw. Practice money does not count.'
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
  await expect(
    sheet.getByRole('listitem').filter({ hasText: /^The lines you kept\.$/ })
  ).toHaveCount(1)
  // A sign-in can stay for a while, so the sheet promises nothing about it.
  await expect(sheet).not.toContainText(/your sign-in/i)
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
    sheet.getByRole('button', { name: 'Send a deletion request' })
  ).toHaveCount(1)
  await expect(
    sheet.getByRole('link', { name: 'legal@quilltip.me' })
  ).toHaveAttribute('href', 'mailto:legal@quilltip.me')
  expect((await backend(page)).calls).toEqual([])

  await tap(
    page,
    sheet.getByRole('button', { name: 'Send a deletion request' })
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
    'An account that holds its own money cannot be deleted: a balance, or earnings on their way or ready to withdraw. Practice money does not count.'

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
    // The figure brings the testnet line, once.
    await expect(
      sheet.getByText(/Stellar testnet/).filter({ visible: true })
    ).toHaveText(['Stellar testnet. No cash value.'])
    await expect(
      sheet.getByRole('link', { name: 'See your balance' })
    ).toHaveAttribute('href', '/pocket')
    expect((await backend(page)).calls).toEqual([])
  })

  test('a balance of practice money does not keep the account', async ({
    page,
  }) => {
    const sheet = await deleteSheet(page, 'balance=300&holds=practice')
    await expect(
      sheet
        .getByText(
          'This is practice money. It does not keep the account from being deleted. Earnings on their way or ready to withdraw do.'
        )
        .filter({ visible: true })
    ).toHaveCount(1)
    await expect(sheet).not.toContainText('This account holds money')
    await expect(
      sheet.getByText(/Stellar testnet/).filter({ visible: true })
    ).toHaveText(['Stellar testnet. No cash value.'])
    await expect(
      sheet.getByRole('button', { name: 'Send a deletion request' })
    ).toBeVisible()
  })

  test('own money, or own and practice money, keeps the account', async ({
    page,
  }) => {
    for (const holds of ['own', 'both']) {
      const sheet = await deleteSheet(page, `balance=300&holds=${holds}`)
      await expect(sheet).toContainText(
        'This account holds money, so it cannot be deleted.'
      )
      await expect(sheet).not.toContainText('This is practice money')
    }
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
      // No figure, no testnet line.
      await expect(sheet.getByText(/Stellar testnet/)).toHaveCount(0)
    }
  })
})

test('the profile sheet opens with no field focused', async ({ page }) => {
  // A focused field raises a phone's keyboard over Save.
  await open(page)
  await openProfile(page)
  // Past the sheet's opening: its first focus has landed.
  await page.waitForTimeout(600)
  const focused = await page.evaluate(() => {
    const el = document.activeElement
    return el ? `${el.tagName} ${el.getAttribute('aria-label') ?? el.id}` : ''
  })
  expect(focused).not.toMatch(/^(INPUT|TEXTAREA|SELECT)/)
})

test('the feedback hint fits both kinds of account, and its counter stays on one line', async ({
  page,
}) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 })
    await open(page)
    await tap(page, page.getByRole('button', { name: /^Send feedback/ }))
    const sheet = page.getByRole('dialog', { name: 'Send feedback' })
    await expect(sheet).toBeVisible()
    await expect(
      sheet
        .getByText(
          'Leave out passwords, secret keys and other private details.'
        )
        .filter({ visible: true })
    ).toHaveCount(1)
    await expect(sheet).not.toContainText(/wallet secret/i)
    const count = sheet.locator('.qt-you__count')
    await expect(count).toHaveText('0 / 2,000')
    // One line: no taller than one line height.
    const box = await count.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        height: el.getBoundingClientRect().height,
        line: parseFloat(style.lineHeight),
      }
    })
    expect(box.height).toBeLessThan(box.line * 1.5)
  }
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
      for (const seed of ['signed-in', 'new', 'passkey', 'long-handle'])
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
          expect(await pastTheEdge(page)).toEqual([])
        })
})

// Quilltip never recovers money; an email restores the profile only.
const ONLY_YOU = 'Only you can send tips or withdraw from your balance.'
const ONLY_PASSKEY =
  'Your passkey is the only key to your balance. If you lose it, the balance cannot be recovered.'
const TESTNET = 'Stellar testnet. No cash value.'

test('under Account, an account that is not a passkey account is told only it can send tips or withdraw', async ({
  page,
}) => {
  await open(page)
  const account = page.locator('section[aria-labelledby="you-account"]')
  await expect(account.locator('.qt-you__money')).toHaveText(ONLY_YOU)
  await expect(page.getByText(ONLY_PASSKEY)).toHaveCount(0)
  await expect(page.locator('.qt-you')).not.toContainText(/email/i)
})

test('a passkey account is told only what losing its passkey means', async ({
  page,
}) => {
  await open(page, 'passkey')
  const account = page.locator('section[aria-labelledby="you-account"]')
  await expect(account.locator('.qt-you__money')).toHaveText(ONLY_PASSKEY)
  await expect(page.getByText(ONLY_YOU)).toHaveCount(0)
  // No way to add a backup passkey is offered until one exists.
  await expect(page.getByText(/backup passkey/i)).toHaveCount(0)
  await expect(page.locator('.qt-you')).not.toContainText(/email/i)
})

test('a passkey account is told which balance it would lose, on testnet', async ({
  page,
}) => {
  // The page shows no balance of its own: the sentence names the amount,
  // and the amount brings the testnet line, once.
  await open(page, 'passkey', '&balance=300')
  const account = page.locator('section[aria-labelledby="you-account"]')
  const sentence = account
    .getByText(
      'Your passkey is the only key to your $3.00 balance. If you lose it, the balance cannot be recovered.'
    )
    .filter({ visible: true })
  await expect(sentence).toHaveCount(1)
  const testnet = page.getByText(/Stellar testnet/).filter({ visible: true })
  await expect(testnet).toHaveCount(1)
  await expect(testnet).toHaveText(TESTNET)
  // Under the sentence, in the Account section.
  await expect(account.getByText(TESTNET)).toBeVisible()
  const [s, t] = await Promise.all([
    sentence.boundingBox(),
    testnet.boundingBox(),
  ])
  expect(t!.y).toBeGreaterThan(s!.y)
  // No backup is promised: none exists.
  await expect(page.getByText(/backup/i)).toHaveCount(0)
  await expect(page.getByText(/this balance/)).toHaveCount(0)
})

test('at a zero balance the sentence names no figure and brings no testnet line', async ({
  page,
}) => {
  // A known zero is nothing to lose: the sentence reads as with no amount.
  await open(page, 'passkey', '&balance=0')
  const account = page.locator('section[aria-labelledby="you-account"]')
  await expect(
    account.getByText(ONLY_PASSKEY).filter({ visible: true })
  ).toHaveCount(1)
  // The shell's balance item may still read $0.00; the Account section
  // names no figure.
  await expect(account.getByText(/\$0\.00/)).toHaveCount(0)
  await expect(page.getByText(/Stellar testnet/)).toHaveCount(0)
  // Above zero, the figure and the line come back together.
  await open(page, 'passkey', '&balance=1')
  await expect(
    account
      .getByText(
        'Your passkey is the only key to your $0.01 balance. If you lose it, the balance cannot be recovered.'
      )
      .filter({ visible: true })
  ).toHaveCount(1)
  await expect(page.getByText(TESTNET).filter({ visible: true })).toHaveCount(1)
})

test('with no amount there is no testnet line', async ({ page }) => {
  await open(page, 'passkey')
  await expect(
    page.getByText(ONLY_PASSKEY).filter({ visible: true })
  ).toHaveCount(1)
  await expect(page.getByText(/Stellar testnet/)).toHaveCount(0)
  await open(page)
  await expect(page.getByText(ONLY_YOU).filter({ visible: true })).toHaveCount(
    1
  )
  await expect(page.getByText(/Stellar testnet/)).toHaveCount(0)
})

test.describe('Delete account stands apart from Sign out', () => {
  for (const width of [320, 390])
    test(`at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await open(page, 'passkey', '&balance=300')
      const signOut = page
        .getByRole('button', { name: 'Sign out' })
        .filter({ visible: true })
      const remove = page
        .getByRole('button', { name: 'Delete account' })
        .filter({ visible: true })
      await expect(signOut).toHaveCount(1)
      await expect(remove).toHaveCount(1)
      const [out, del] = await Promise.all([
        signOut.boundingBox(),
        remove.boundingBox(),
      ])
      // Below Sign out and the sentence on money, with clear room between.
      expect(del!.y - (out!.y + out!.height)).toBeGreaterThanOrEqual(32)
      expect(del!.height).toBeGreaterThanOrEqual(44)
      expect(out!.height).toBeGreaterThanOrEqual(44)
      expect(del!.x).toBeGreaterThanOrEqual(0)
      expect(del!.x + del!.width).toBeLessThanOrEqual(width)
      // The sentence and the testnet line wrap inside the page.
      for (const line of [
        page.locator('.qt-you__money > p').first(),
        page.getByText(TESTNET).filter({ visible: true }),
      ]) {
        const box = (await line.boundingBox())!
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }
      const overflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth
      )
      expect(overflow).toBeLessThanOrEqual(0)
    })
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
  await expect(page.getByText(ONLY_PASSKEY)).toHaveCount(0)
})
