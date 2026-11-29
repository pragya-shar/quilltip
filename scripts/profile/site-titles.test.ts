import { expect, test, vi } from 'vitest'

// The root layout and the Terms page are imported for their metadata only;
// their components and request APIs are stubbed.
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/components/providers/Providers', () => ({ default: () => null }))
vi.mock('@vercel/analytics/react', () => ({ Analytics: () => null }))
vi.mock('@/components/analytics/AnalyticsConsent', () => ({
  AnalyticsConsent: () => null,
}))
vi.mock('@/components/legal/LegalPageLayout', () => ({
  LegalPageLayout: () => null,
}))
vi.mock('../../app/globals.css', () => ({}))

const { metadata: root } = await import('../../app/layout')
const { metadata: terms } = await import('../../app/terms/page')

// The site's default title is the plain brand name, and no default text
// calls the platform decentralized (#793).
test('the default page title is "Quilltip"', () => {
  expect(root.title).toBe('Quilltip')
})

test('the Terms description is plain and keeps "Stellar testnet"', () => {
  expect(terms.description).toBe(
    'Terms of Service for Quilltip, where writers publish articles and readers send tips on Stellar testnet.'
  )
})

test('no default title or description says "decentralized"', () => {
  for (const text of [
    root.title,
    root.description,
    terms.title,
    terms.description,
  ])
    expect(String(text)).not.toMatch(/decentrali[sz]ed/i)
})
