import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { REDIRECTS, redirectFor } from '@/lib/routing/redirects'
import { handleCheckMessage } from '@/lib/profile/handleEditor'
import { handleFormatError } from '@/lib/profile/handleRules'
import { profileBioError, profileNameError } from '@/lib/profile/profileRules'
import { pendingProfile, withPending } from '@/lib/profile/pendingProfile'
import {
  FEEDBACK_MAX,
  FEEDBACK_MIN,
  feedbackMessageError,
} from '@/hooks/feedback/useSendFeedback'
import { FEEDBACK_MAX_LENGTH, FEEDBACK_MIN_LENGTH } from '../../convex/feedback'

const at = (p: string) =>
  redirectFor(new URL(p, 'https://www.quilltip.me'))?.toString() ?? null

test.each([
  '/settings',
  '/settings/',
  '/settings/profile',
  '/profile',
  '/profile?tab=nfts',
  '/welcome',
  '/welcome?next=%2Fwrite',
  '/dashboard/feedback',
  '/dashboard/feedback?from=%2Fwrite',
])('%s moves to You', (p) => {
  expect(at(p)).toBe('https://www.quilltip.me/you')
})

test.each(['/you', '/settingsx', '/kim/settings', '/profiles'])(
  '%s does not move',
  (p) => {
    expect(at(p)).toBeNull()
  }
)

/** First segments of every page folder under app/, route groups flattened. */
function routeSegments(dir: string): string[] {
  const found = new Set<string>()
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const full = path.join(at, name)
      if (!statSync(full).isDirectory()) continue
      if (/^\(.*\)$/.test(name)) walk(full)
      else if (!name.startsWith('[') && !name.startsWith('_')) found.add(name)
    }
  }
  walk(dir)
  return [...found].sort()
}

test('no route folder and no redirected path can ever be a handle', () => {
  const routes = routeSegments(path.join(process.cwd(), 'app'))
  const redirected = REDIRECTS.map((r) => r.from.split('/')[1]!).filter(Boolean)
  expect(routes).toContain('you')
  const allowed = [...new Set([...routes, ...redirected])].filter(
    (segment) =>
      handleFormatError(segment) === null ||
      handleFormatError(segment.toUpperCase()) === null
  )
  expect(allowed).toEqual([])
})

test('the handle field says what it found, in words', () => {
  const host = 'quilltip.me'
  expect(handleCheckMessage({ kind: 'current' }, 'kim', host)).toBeNull()
  expect(handleCheckMessage({ kind: 'checking' }, 'kim2', host)).toBe(
    'Checking…'
  )
  expect(handleCheckMessage({ kind: 'available' }, 'kim2', host)).toBe(
    'quilltip.me/kim2 is free.'
  )
  expect(handleCheckMessage({ kind: 'taken' }, 'noor', host)).toBe(
    'That handle is taken.'
  )
  expect(
    handleCheckMessage(
      { kind: 'invalid', message: 'That handle is reserved.' },
      'you',
      host
    )
  ).toBe('That handle is reserved.')
})

test('a pending edit shows at once and a failed one rolls back to the saved value', () => {
  const saved = {
    name: 'Kim',
    bio: '',
    username: 'kim',
    avatar: null,
    links: ['https://kim.example/'],
  }
  pendingProfile.set({ name: 'Kim M.', username: 'kim_m' })
  expect(withPending(saved, pendingProfile.get())).toMatchObject({
    name: 'Kim M.',
    username: 'kim_m',
  })
  // The name failed: it goes back; the handle is still on its way.
  pendingProfile.drop(['name'])
  expect(withPending(saved, pendingProfile.get())).toMatchObject({
    name: 'Kim',
    username: 'kim_m',
  })
  pendingProfile.clear()
  expect(withPending(saved, pendingProfile.get())).toEqual(saved)
})

test('the feedback form holds the server’s limits', () => {
  expect(FEEDBACK_MIN).toBe(FEEDBACK_MIN_LENGTH)
  expect(FEEDBACK_MAX).toBe(FEEDBACK_MAX_LENGTH)
  expect(feedbackMessageError('too short')).toBe(
    'Write at least 10 characters so we can act on it.'
  )
  expect(feedbackMessageError('  long enough now  ')).toBeNull()
})

test('the profile forms count cleaned UTF-16 units', () => {
  expect(profileNameError('😀'.repeat(25) + '\u202e ')).toBeNull()
  expect(profileNameError('😀'.repeat(26))).toMatch(/50/)
  expect(profileBioError('😀'.repeat(250) + '\u0000')).toBeNull()
  expect(profileBioError('😀'.repeat(251))).toMatch(/500/)
  expect(profileNameError('\u202e')).toBe('Enter the name readers will see.')
})
