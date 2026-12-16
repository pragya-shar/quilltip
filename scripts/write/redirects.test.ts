import { describe, expect, it } from 'vitest'
import { makeRedirector } from '@/lib/routing/redirects'
import { redirects } from '@/lib/routing/redirects/write'

const lookup = makeRedirector(redirects)
const at = (path: string) =>
  lookup(new URL(path, 'https://q.test'))?.toString() ?? null

describe('the earlier editor’s addresses', () => {
  it('open the draft by its new address', () => {
    expect(at('/write?id=k7abc')).toBe('https://q.test/write/k7abc')
    expect(at('/write?draft=k7abc')).toBe('https://q.test/write/k7abc')
  })

  it('send the desk and the drafts page to Write', () => {
    expect(at('/write?desk=writing')).toBe('https://q.test/write')
    expect(at('/drafts')).toBe('https://q.test/write')
  })

  it('leave Write itself alone', () => {
    expect(at('/write')).toBeNull()
    expect(at('/write/new')).toBeNull()
  })

  it('never leave the site, whatever the id says', () => {
    expect(at('/write?id=%2F%2Fevil.example')).toBe(
      'https://q.test/write/%2F%2Fevil.example'
    )
    expect(at('/write?id=https://evil.example')).toMatch(
      /^https:\/\/q\.test\/write\//
    )
  })
})
