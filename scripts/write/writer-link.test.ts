import { describe, expect, it } from 'vitest'
import {
  writerLink,
  writerLinkHost,
  writerLinkPrefix,
} from '@/lib/drafts/writerLink'

// The writer's link as Write shows it leads to the writer's page from where
// the writer is: the site's own address on the site, the page's own host
// anywhere else, where the site's address would open another deployment.

describe("the writer's link", () => {
  it('is the site’s address on the site and its subdomains', () => {
    expect(writerLink('noor', 'quilltip.me')).toBe('quilltip.me/noor')
    expect(writerLink('noor', 'www.quilltip.me')).toBe('quilltip.me/noor')
  })

  it('names the host the page is on anywhere else', () => {
    expect(writerLink('noor', 'quilltip-git-main-team.vercel.app')).toBe(
      'quilltip-git-main-team.vercel.app/noor'
    )
    expect(writerLinkPrefix('localhost:3000')).toBe('localhost:3000/')
    // A host that only ends in the site's name is another site.
    expect(writerLinkHost('notquilltip.me')).toBe('notquilltip.me')
  })

  it('is the site’s address with no page to read (the server)', () => {
    expect(writerLinkHost(undefined)).toBe('quilltip.me')
    expect(writerLinkHost('')).toBe('quilltip.me')
    expect(typeof window).toBe('undefined')
    expect(writerLink('noor')).toBe('quilltip.me/noor')
  })
})
