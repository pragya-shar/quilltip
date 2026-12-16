import { expect, test } from 'vitest'
import { redirectFor } from '../../lib/routing/redirects'
import { supportSections } from '../../lib/copy/support-page'

const at = (path: string) =>
  redirectFor(new URL(path, 'https://www.quilltip.me'))?.toString() ?? null

// The old wallet guide and status pages land on Help & Support: the guide
// on its wallet section, which links on to wallet practice.
test.each([
  ['/guide', 'https://www.quilltip.me/support#wallet'],
  ['/guide/', 'https://www.quilltip.me/support#wallet'],
  ['/status', 'https://www.quilltip.me/support'],
  ['/status/', 'https://www.quilltip.me/support'],
])('%s goes to %s', (path, to) => {
  expect(at(path)).toBe(to)
})

test('Help & Support has the wallet section the guide lands on', () => {
  const wallet = supportSections.find((section) => section.id === 'wallet')
  expect(wallet?.link?.href).toBe('/wallet/practice#wallet-help')
})

test('Help & Support itself is not redirected', () => {
  expect(at('/support')).toBeNull()
})
