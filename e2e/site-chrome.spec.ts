import { test, expect } from '@playwright/test'

// The resource pages (support, contact, privacy, terms) moved to the
// application shell; their checks are e2e/resources.spec.ts. The old guide
// and status pages now redirect to Help & Support; what remains here is the
// legacy wallet help those pages used to lead to.

test('the old guide and status pages land on Help & Support', async ({
  page,
}) => {
  await page.goto('/guide')
  await expect(page).toHaveURL(/\/support#wallet$/)
  await expect(
    page.getByRole('heading', { name: 'Wallet and tipping help' })
  ).toBeVisible()
  await page.goto('/status')
  await expect(page).toHaveURL(/\/support$/)
})

test('wallet help lists the wallets and keeps its place after a choice', async ({
  page,
}) => {
  await page.goto('/wallet/practice#wallet-help')
  await expect(
    page.getByText(
      'Reading is free. A wallet is only needed to send or receive tips.',
      { exact: true }
    )
  ).toBeVisible()
  const trigger = page.getByRole('button', {
    name: 'Choose a Stellar wallet',
    exact: true,
  })
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    await trigger.click()
    const dialog = page.getByRole('dialog', {
      name: 'Make room for a little appreciation.',
    })
    await expect(dialog).toBeVisible()
    for (const [name, href] of [
      [
        'Varial Formerly Freighter. Browser extension Open site',
        'https://varialwallet.com',
      ],
      ['xBull Browser extension Open site', 'https://xbull.app'],
      ['Rabet Browser extension Open site', 'https://rabet.io'],
      ['Hana Browser extension Open site', 'https://hanawallet.io'],
      ['Scopuly Browser extension Open site', 'https://extension.scopuly.com'],
      ["D'CENT Browser extension Open site", 'https://dcentwallet.com'],
      [
        'xBull Web wallet; opens in a new window Open site',
        'https://wallet.xbull.app',
      ],
      [
        'Albedo Web wallet; opens in a new window Open site',
        'https://albedo.link',
      ],
    ] as const) {
      const link = dialog.getByRole('link', { name, exact: true })
      await expect(link).toHaveAttribute('target', '_blank')
      await expect(link).toHaveAttribute('href', href)
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth)
    ).toBeLessThanOrEqual(width)
    const bounds = await dialog.boundingBox()
    expect(bounds!.width).toBeLessThanOrEqual(width)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(trigger).toBeFocused()
    await expect(page).toHaveURL(/\/wallet\/practice#wallet-help$/)
  }
})
