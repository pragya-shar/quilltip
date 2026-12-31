import { expect, test, type Locator, type Page } from '@playwright/test'
import {
  contactChannels,
  contactIntro,
  contactNotes,
} from '../lib/copy/contact-page'
import { privacySections } from '../lib/copy/legal-privacy'
import { termsSections } from '../lib/copy/legal-terms'
import { supportIntro, supportSections } from '../lib/copy/support-page'

// The resource pages on their fixture server: the real route components,
// server-rendered and hydrated in the real shell. The text must be the
// copy files' text, word for word.

const noScript = (name: string) => name.endsWith('-no-script')

const PAGES = [
  {
    path: '/support',
    title: 'Help & Support',
    paragraphs: [supportIntro, ...supportSections.flatMap((s) => s.paragraphs)],
  },
  {
    path: '/contact',
    title: 'Contact',
    paragraphs: [
      contactIntro,
      ...contactChannels.map((c) => c.description),
      ...contactNotes,
    ],
  },
  {
    path: '/privacy',
    title: 'Privacy Policy',
    paragraphs: privacySections.flatMap((s) => s.paragraphs),
  },
  {
    path: '/terms',
    title: 'Terms of Service',
    paragraphs: termsSections.flatMap((s) => s.paragraphs),
  },
]

for (const { path, title, paragraphs } of PAGES) {
  test(`${path}: the heading and every paragraph, word for word`, async ({
    page,
  }) => {
    await page.goto(path)
    await expect(
      page.getByRole('heading', { level: 1, name: title })
    ).toBeVisible()
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ')
    for (const paragraph of paragraphs)
      expect(text, paragraph.slice(0, 40)).toContain(
        paragraph.replace(/\s+/g, ' ')
      )
    await expect(
      page.getByRole('link', { name: 'Back to Today' })
    ).toHaveAttribute('href', '/')
  })
}

test('contact keeps its private mail addresses', async ({ page }) => {
  await page.goto('/contact')
  for (const channel of contactChannels)
    await expect(
      page.getByRole('link', { name: channel.email })
    ).toHaveAttribute('href', `mailto:${channel.email}`)
  await expect(
    page.getByRole('navigation', { name: 'On this page' }).getByRole('link', {
      name: 'Important notes',
    })
  ).toHaveAttribute('href', '#notes')
})

// The system's tap target (--qt-hit), measured on a phone.
const HIT_PX = 44

test('the action links on Contact and Help are full tap targets at 375 px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  const actions = [
    ...contactChannels.map((c) => ({
      path: '/contact',
      section: c.id,
      label: c.email,
    })),
    ...supportSections.flatMap((s) =>
      s.link ? [{ path: '/support', section: s.id, label: s.link.label }] : []
    ),
  ]
  expect(actions.length).toBeGreaterThan(2)
  for (const { path, section, label } of actions) {
    if (new URL(page.url(), 'http://x').pathname !== path) await page.goto(path)
    const link = page
      .locator(`section#${section}`)
      .getByRole('link', { name: label, exact: true })
    const box = await link.boundingBox()
    expect(box, `${path} ${label}`).not.toBeNull()
    expect(box!.height, `${path} ${label}`).toBeGreaterThanOrEqual(HIT_PX)
  }
})

test('the study says it needs an iPhone, and asks for no other phone', async ({
  page,
}) => {
  await page.goto('/contact#volunteer')
  const study = page.locator('#volunteer')
  await expect(
    study
      .getByRole('form', { name: 'Volunteer signup' })
      .getByText('You need an iPhone with Safari for this study.', {
        exact: true,
      })
  ).toBeVisible()
  await expect(study.getByRole('radio')).toHaveCount(2)
  await expect(study.getByRole('radio', { name: 'Read' })).toBeVisible()
  await expect(study.getByRole('radio', { name: 'Write' })).toBeVisible()
  await expect(study).not.toContainText(/android|chrome/i)
})

/** Signs a reader up with the keyboard, as far as the press. */
async function signUp(page: Page, email: string) {
  await page.goto('/contact#volunteer')
  const study = page.locator('#volunteer')
  const form = study.getByRole('form', { name: 'Volunteer signup' })
  await form.getByLabel('Read', { exact: true }).check()
  await form.getByLabel('Email address').fill(email)
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: 'Volunteer' }).press('Enter')
  return { form, study }
}

/** The address in a sentence of the form opens the mail app, with nothing
 * written for the reader, and is a full tap target that takes no tap meant
 * for the button above it. */
async function opensMail(words: Locator) {
  const link = words.getByRole('link', { name: 'support@quilltip.me' })
  await expect(link).toHaveAttribute('href', 'mailto:support@quilltip.me')
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(HIT_PX)
  // Over the button above, no tap is the link's. Its corners are round: a point
  // in one meets the form behind it.
  const over = await words
    .page()
    .getByRole('button', { name: 'Volunteer' })
    .evaluate(
      (button, link) => {
        button.scrollIntoView({ block: 'center' })
        const { left, right, bottom, top } = button.getBoundingClientRect()
        let taken = 0
        for (let x = left + 1; x < right; x += 3)
          for (let y = top + 1; y < bottom; y += 3)
            if (link!.contains(document.elementFromPoint(x, y))) taken += 1
        const foot = document.elementFromPoint((left + right) / 2, bottom - 2)
        return { taken, foot: button.contains(foot) }
      },
      await link.elementHandle()
    )
  expect(over).toEqual({ taken: 0, foot: true })
}

test('each policy links the other, and names its date', async ({ page }) => {
  await page.goto('/privacy')
  await expect(page.getByText(/^Last updated: /)).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Terms of Service' })
  ).toHaveAttribute('href', '/terms')
  await page.goto('/terms')
  await expect(
    page.getByRole('link', { name: 'Privacy Policy' })
  ).toHaveAttribute('href', '/privacy')
})

test.describe('with script', () => {
  test.beforeEach(({}, info) => {
    test.skip(noScript(info.project.name), 'Runs with JavaScript on')
  })

  test('volunteer signup requires separate consent, handles failure and keeps email private', async ({
    page,
  }) => {
    const exposed: string[] = []
    const email = 'pilot@example.test'
    page.on('console', (m) => {
      if (m.text().includes(email)) exposed.push('console')
    })
    page.on('request', (r) => {
      if (
        /pilot(@|%40)example/i.test(r.url()) ||
        /posthog|_vercel\/insights|api\/analytics/i.test(r.url())
      )
        exposed.push('request')
    })
    await page.goto('/support')
    await page.getByRole('link', { name: 'Volunteer to read or write' }).click()
    await expect(page).toHaveURL(/\/contact#volunteer$/)
    const form = page.getByRole('form', { name: 'Volunteer signup' })
    await form.getByLabel('Read', { exact: true }).check()
    await form.getByLabel('Email address').fill('other@example.test')
    const consent = form.getByRole('checkbox')
    const submit = form.getByRole('button', { name: 'Volunteer' })
    await expect(consent).not.toBeChecked()
    await submit.click()
    await expect(consent).toBeFocused()
    await consent.check()
    await submit.click()
    await expect(form.getByRole('alert')).toContainText('try again')
    await expect(form.getByRole('alert')).toBeFocused()
    await expect(consent).toBeChecked()
    await submit.press('Enter')
    await expect(form.getByRole('alert')).toBeFocused()
    await form.getByLabel('Email address').fill(email)
    await submit.click()
    await expect(page.getByText(/Thanks for volunteering/)).toBeFocused()
    await expect(form).toHaveCount(0)
    expect(exposed).toEqual([])
  })

  test('a delayed signup offers email and still confirms a late success', async ({
    page,
  }) => {
    await page.clock.install()
    const { form, study } = await signUp(page, 'slow@example.test')
    await expect(study.getByRole('status')).toHaveText('Saving your interest…')
    await page.clock.fastForward(16_000)
    const notice = study.getByRole('status')
    await expect(notice).toHaveText(
      'Still saving. If this doesn’t finish, email support@quilltip.me.'
    )
    await expect(notice).toBeFocused()
    await expect(form.getByRole('button', { name: 'Volunteer' })).toBeDisabled()
    await opensMail(notice)
    // A screen reader says new words in a region that it knows already.
    await notice.evaluate((node) => {
      ;(window as { __region?: Element }).__region = node
    })
    await page.clock.fastForward(5_000)
    const thanks = page.getByText(/Thanks for volunteering/)
    await expect(thanks).toBeFocused()
    await expect(thanks).toBeInViewport()
    await expect(form).toHaveCount(0)
    expect(
      await thanks.evaluate(
        (node) => (window as { __region?: Element }).__region === node
      )
    ).toBe(true)
  })

  // The notice has the focus as the form over it goes. In large text the form
  // is taller than the screen: the thanks would end above it.
  test('a late success in large text brings the thanks into view', async ({
    page,
  }) => {
    await page.clock.install()
    const { form, study } = await signUp(page, 'slow@example.test')
    await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
    await page.clock.fastForward(16_000)
    const notice = study.getByRole('status')
    await expect(notice).toContainText('Still saving.')
    await expect(notice).toBeFocused()
    await page.clock.fastForward(5_000)
    const thanks = page.getByText(/Thanks for volunteering/)
    await expect(thanks).toBeFocused()
    await expect(form).toHaveCount(0)
    await expect(thanks).toBeInViewport({ ratio: 1 })
  })

  test('a refusal with its own words keeps the address a link', async ({
    page,
  }) => {
    const { study } = await signUp(page, 'busy@example.test')
    const alert = study.getByRole('alert')
    await expect(alert).toHaveText(
      'Please try again in a minute or volunteer by email at support@quilltip.me.'
    )
    await expect(alert).toBeFocused()
    await opensMail(alert)
  })

  // Where the reader is as the answer comes. The words show in each case. The
  // focus follows them only for a reader who has not gone on.
  for (const at of [
    'still at the form',
    'at the page itself, as after a click in Safari',
    'at the address in the notice',
    'at another link since before the notice',
    'at another link since the notice',
  ] as const)
    for (const answer of ['a late success', 'a late refusal'] as const)
      test(`${answer}, the reader ${at}: ${at.startsWith('at another') ? 'the focus stays there' : 'the focus goes to the words'}`, async ({
        page,
      }) => {
        await page.clock.install()
        const { form, study } = await signUp(
          page,
          answer === 'a late success'
            ? 'slow@example.test'
            : 'refused@example.test'
        )
        const elsewhere = page.getByRole('link', { name: 'Back to Today' })
        const notice = study.getByRole('status')
        await expect(notice).toHaveText('Saving your interest…')
        const moved = at.startsWith('at another')
        if (at === 'at another link since before the notice')
          await elsewhere.focus()
        if (at.startsWith('at the page itself'))
          await page.getByRole('main').focus()
        await page.clock.fastForward(16_000)
        await expect(notice).toContainText('Still saving.')
        if (at === 'at another link since before the notice')
          await expect(elsewhere).toBeFocused()
        else await expect(notice).toBeFocused()
        if (at === 'at another link since the notice') await elsewhere.focus()
        if (at.startsWith('at the page itself'))
          await page.getByRole('main').focus()
        if (at === 'at the address in the notice')
          await notice.getByRole('link').focus()

        await page.clock.fastForward(5_000)
        const words =
          answer === 'a late success'
            ? page.getByText(/Thanks for volunteering/)
            : study.getByRole('alert')
        await expect(words).toBeVisible()
        await expect(moved ? elsewhere : words).toBeFocused()
        // The focus is not moved a moment later either.
        await page.clock.fastForward(1_000)
        await expect(moved ? elsewhere : words).toBeFocused()
        if (answer === 'a late success') {
          await expect(form).toHaveCount(0)
          return
        }
        await expect(words).toHaveText(
          'We couldn’t save your interest. Please try again or email support@quilltip.me.'
        )
        await opensMail(words)
        // Everything typed is still there, and the second try goes through.
        await expect(form.getByLabel('Email address')).toHaveValue(
          'refused@example.test'
        )
        await expect(form.getByRole('checkbox')).toBeChecked()
        await form.getByRole('button', { name: 'Volunteer' }).press('Enter')
        await expect(page.getByText(/Thanks for volunteering/)).toBeFocused()
        await expect(study.getByRole('alert')).toHaveCount(0)
      })

  test('Contact stays usable if the script never loads', async ({ page }) => {
    await page.route('**/*.js', (route) => route.abort())
    await page.goto('/contact#volunteer')
    await expect(page.getByText(/To volunteer by email/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Volunteer' })).toBeDisabled()
    await expect(page.locator('#volunteer a')).toHaveAttribute(
      'href',
      'mailto:support@quilltip.me'
    )
  })

  for (const width of [null, 320]) {
    const at = width ? ` at ${width} px` : ''
    test(`writer can sign up with large text and keyboard controls${at}`, async ({
      page,
    }) => {
      const errors: string[] = []
      page.on('pageerror', (e) => errors.push(e.name))
      if (width) await page.setViewportSize({ width, height: 640 })
      await page.goto('/contact#volunteer')
      await page.addStyleTag({ content: 'html { font-size: 200% !important }' })
      const form = page.getByRole('form', { name: 'Volunteer signup' })
      const writer = form.getByLabel('Write', { exact: true })
      await expect(writer).toBeEnabled()
      await writer.focus()
      await page.keyboard.press('Space')
      await expect(writer).toBeChecked()
      await form.getByLabel('Email address').fill('writer@example.test')
      const consent = form.getByRole('checkbox')
      await consent.focus()
      await page.keyboard.press('Space')
      await expect(consent).toBeChecked()
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth
        )
      ).toBeLessThanOrEqual(0)
      for (const label of await form.locator('label:has(input)').all()) {
        expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(
          HIT_PX
        )
      }
      await form.getByRole('button', { name: 'Volunteer' }).press('Enter')
      await expect(page.getByText(/Thanks for volunteering/)).toBeFocused()
      expect(errors).toEqual([])
    })
  }

  test('landmarks: one main, no banner, the Main navigation', async ({
    page,
  }) => {
    await page.goto('/support')
    await expect(page.getByRole('main')).toHaveCount(1)
    await expect(page.getByRole('banner')).toHaveCount(0)
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible()
    await expect(
      page.getByRole('navigation', { name: 'Quick links' })
    ).toBeVisible()
  })

  for (const width of [320, 360, 375, 390]) {
    test(`no horizontal page scroll at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      for (const { path } of PAGES) {
        await page.goto(path)
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth - innerWidth
          ),
          path
        ).toBeLessThanOrEqual(0)
      }
    })
  }
})

test.describe('with no script', () => {
  test.beforeEach(({}, info) => {
    test.skip(!noScript(info.project.name), 'Runs with JavaScript off')
  })

  test('contact provides an email alternative without JavaScript', async ({
    page,
  }) => {
    await page.goto('/contact#volunteer')
    await expect(page.getByText(/To volunteer by email/)).toBeVisible()
    await expect(page.locator('#volunteer a')).toHaveAttribute(
      'href',
      'mailto:support@quilltip.me'
    )
  })

  test('privacy explains the study purpose, deletion and retention', async ({
    page,
  }) => {
    await page.goto('/privacy')
    await expect(
      page.getByText(
        /Study volunteers:.*up to 90 days.*only to arrange that study.*support@quilltip.me/
      )
    ).toBeVisible()
  })

  test('the policies read in full with no script', async ({ page }) => {
    await page.goto('/terms')
    await expect(
      page.getByRole('heading', { level: 1, name: 'Terms of Service' })
    ).toBeVisible()
    await expect(
      page.getByText(termsSections.at(-1)!.paragraphs.at(-1)!)
    ).toBeVisible()
  })
})
