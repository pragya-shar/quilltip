/**
 * The public resource pages name themselves in tabs, search results and
 * shared links: a title, a description and Open Graph and Twitter tags
 * (#413), as the home, writer and article pages do. Wallet practice, a
 * legacy page, sets its own title only.
 */
import type { Metadata } from 'next'
import { describe, expect, it, vi } from 'vitest'
import { metadata as contact } from '../../app/(app)/(public)/contact/page'
import { metadata as privacy } from '../../app/(app)/(public)/privacy/page'
import { metadata as support } from '../../app/(app)/(public)/support/page'
import { metadata as terms } from '../../app/(app)/(public)/terms/page'
import { metadata as practice } from '../../app/(legacy)/wallet/practice/page'

// The pages' style sheets need the app's PostCSS set-up, which unit runs do
// not load; the metadata does not depend on them.
vi.mock('@/components/resources/resources.css', () => ({}))
vi.mock('@/components/resources/volunteer.css', () => ({}))
vi.mock('@/components/wallet-practice/wallet.css', () => ({}))

describe('resource page metadata', () => {
  it.each<[string, string, Metadata]>([
    ['/support', 'Help & Support', support],
    ['/terms', 'Terms of Service', terms],
    ['/privacy', 'Privacy Policy', privacy],
    ['/contact', 'Contact', contact],
  ])('%s has a title, a description and share tags', (path, title, page) => {
    expect(page.title).toBe(title)
    expect(String(page.description).length).toBeGreaterThan(40)
    expect(page.alternates?.canonical).toBe(path)
    expect(page.openGraph).toEqual({
      type: 'website',
      url: path,
      siteName: 'Quilltip',
      title,
      description: page.description,
    })
    expect(page.twitter).toEqual({
      card: 'summary',
      title,
      description: page.description,
    })
  })

  it('/wallet/practice has its own title, not the default', () => {
    expect(practice).toEqual({ title: 'Wallet practice · Quilltip' })
  })
})
