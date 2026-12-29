// @vitest-environment happy-dom
// The kept intent's create token (lib/auth/intentStore.ts) is dropped when
// another tab changes the session: the module listens for `storage` events
// on Convex Auth's keys as soon as it loads in a page.
import { beforeEach, describe, expect, it } from 'vitest'
import {
  INTENT_KEY,
  markIntentSignedIn,
  saveIntent,
  takeIntentWithOrigin,
} from '@/lib/auth/intent'

const tip = {
  kind: 'tip',
  path: '/theo/leave-it-overnight',
  articleId: 'j57a8b9c0d1e2f3',
  passage: { text: 'Leave it overnight.', startOffset: 120, endOffset: 139 },
  amount: { cents: 100, display: '$1.00' },
  writer: 'Theo Marsh',
}

beforeEach(() => {
  sessionStorage.clear()
})

const otherTab = (key: string | null) =>
  window.dispatchEvent(new StorageEvent('storage', { key }))

describe('another tab changes the session', () => {
  it('a sign-in there, before the take here: not created', () => {
    expect(saveIntent(tip)).toBe(true)
    markIntentSignedIn('u1', undefined, { created: true })
    expect(sessionStorage.getItem(INTENT_KEY)).toContain('createdBy')
    otherTab('__convexAuthJWT_backend')
    expect(takeIntentWithOrigin('tip', tip.path, 'u1')?.created).toBe(false)
  })

  it('another key’s change keeps it', () => {
    expect(saveIntent(tip)).toBe(true)
    markIntentSignedIn('u1', undefined, { created: true })
    otherTab('theme')
    expect(takeIntentWithOrigin('tip', tip.path, 'u1')?.created).toBe(true)
  })
})
