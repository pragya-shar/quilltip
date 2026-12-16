import { test, expect } from '@playwright/test'

const guestRoutes = ['/', '/support', '/privacy', '/terms', '/contact']
const destinations = [
  ['Today', '/'],
  ['Shelf', '/shelf'],
  ['Write', '/write'],
  ['Sign in', '/signin'],
] as const

for (const width of [375, 1280]) {
  test(`guest navigation on Today and resource pages at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 })
    for (const path of guestRoutes) {
      await page.goto(path)
      const nav = page.getByRole('navigation', { name: 'Main', exact: true })
      await expect(nav, path).toHaveCount(1)
      for (const [name, href] of destinations) {
        const link = nav.getByRole('link', { name, exact: true })
        await expect(link, path).toBeInViewport()
        await expect(link, path).toHaveAttribute('href', href)
      }
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        path
      ).toBeLessThanOrEqual(width)
    }
  })
}
