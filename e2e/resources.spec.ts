import { expect, test } from '@playwright/test'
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
    await page.goto('/contact#volunteer')
    const form = page.getByRole('form', { name: 'Volunteer signup' })
    await form.getByLabel('Read', { exact: true }).check()
    await form.getByLabel('Email address').fill('slow@example.test')
    await form.getByRole('checkbox').check()
    const submit = form.getByRole('button', { name: 'Volunteer' })
    await submit.press('Enter')
    await expect(form.getByRole('status')).toHaveText('Saving your interest…')
    await page.clock.fastForward(16_000)
    await expect(form.getByRole('status')).toContainText(
      'email support@quilltip.me'
    )
    await expect(form.getByRole('status')).toBeFocused()
    await expect(submit).toBeDisabled()
    await page.clock.fastForward(5_000)
    await expect(page.getByText(/Thanks for volunteering/)).toBeFocused()
    await expect(form).toHaveCount(0)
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
