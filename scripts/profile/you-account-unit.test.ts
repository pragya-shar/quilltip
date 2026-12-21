import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { redirectFor } from '@/lib/routing/redirects'
import { redirects as youRedirects } from '@/lib/routing/redirects/you'
import { pendingProfile } from '@/lib/profile/pendingProfile'
import { SIGN_OUT_PACKAGES, runSignOutCleanups } from '@/shell/signOut'
import { UserAvatar } from '@/components/ui/user-avatar'
import { oneLine } from '@/lib/profile/profileRules'
import {
  DELETE_REQUEST_PAGE_PATH,
  FEEDBACK_PAGE_PATH,
  feedbackPagePath,
} from '@/components/you/FeedbackForm'
import { DELETION_REQUEST_PAGE_PATH } from '../../convex/feedback'

test('sign-out empties the profile edits not yet confirmed', async () => {
  pendingProfile.set({ name: 'Previous Person', username: 'prev_one' })
  await runSignOutCleanups(SIGN_OUT_PACKAGES.you)
  expect(pendingProfile.get()).toEqual({})
})

test('every old account page moves to You by a fixed target, with no query', () => {
  for (const redirect of youRedirects) {
    expect(redirect.to).toBe('/you')
    expect(redirect.keepQuery).toBeUndefined()
  }
  for (const path of [
    '/settings?next=https://evil.example/',
    '/settings?returnTo=//evil.example',
    '/welcome?next=%2F%2Fevil.example',
    '/profile?tab=wallet',
    '/dashboard/feedback?from=https://evil.example',
    '/settings///',
    '/profile#https://evil.example',
  ]) {
    const to = redirectFor(new URL(path, 'https://www.quilltip.me'))
    expect(to?.origin, path).toBe('https://www.quilltip.me')
    expect(to?.pathname, path).toBe('/you')
    expect(to?.search, path).toBe('')
  }
})

test('the older avatar draws only an image this deployment stores', () => {
  for (const src of [
    'https://tracker.convex.site/pixel.png',
    'javascript:alert(1)',
    'https://example.com/me.png',
  ]) {
    const html = renderToStaticMarkup(
      createElement(UserAvatar, { src, alt: 'Kim', name: 'Kim' })
    )
    expect(html, src).not.toContain('<img')
    expect(html, src).toContain('K')
  }
})

test('feedback is stored with its page, and a deletion request with its own', () => {
  expect(feedbackPagePath('delete')).toBe(DELETE_REQUEST_PAGE_PATH)
  expect(DELETE_REQUEST_PAGE_PATH).toBe('/you/delete')
  // The server sends a deletion notice for exactly this path.
  expect(DELETION_REQUEST_PAGE_PATH).toBe(DELETE_REQUEST_PAGE_PATH)
  expect(feedbackPagePath(undefined)).toBe(FEEDBACK_PAGE_PATH)
  expect(FEEDBACK_PAGE_PATH).toBe('/you')
  expect(feedbackPagePath('delete', '/elsewhere')).toBe('/you/delete')
})

test('a line from the older editor shows joined with spaces in the one-line field', () => {
  expect(oneLine('Rivers,\nwinters\r\n\n  and books.')).toBe(
    'Rivers, winters and books.'
  )
  expect(oneLine('One line.')).toBe('One line.')
  expect(oneLine('')).toBe('')
})
