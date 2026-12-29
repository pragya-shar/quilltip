// @vitest-environment happy-dom
/**
 * "Create a passkey and publish" through the kept intent, with this tab's
 * real storage: the name and link go with the publish only when the passkey
 * made the account in this tab. A press that made no account, a sign-in in
 * another tab, or another page gets nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  clearIntent,
  markIntentSignedIn,
  readIntent,
  takeIntentWithOrigin,
} from '@/lib/auth/intent'
import { keptFields, passkeyPublishHooks } from '@/lib/drafts/resumedPublish'

const typed = { name: 'Noor Haddad', handle: 'noor_haddad' }
const PAGE = '/write/l-k1'

let closed = 0
const hooks = () =>
  passkeyPublishHooks({
    draftId: 'k1',
    path: () => PAGE,
    close: () => {
      closed += 1
    },
  })
/** What the editor takes back once the auth phase is signed in. */
const resume = (at = PAGE, account: string | null = 'u1') =>
  takeIntentWithOrigin('publish', at, account)

beforeEach(() => {
  clearIntent()
  closed = 0
})
afterEach(() => clearIntent())

describe('the passkey that made the account', () => {
  it('marks the kept press created, so the name and link follow', () => {
    const h = hooks()
    h.keep(typed)
    h.made('u1')
    expect(closed).toBe(1)
    const taken = resume()
    expect(taken?.created).toBe(true)
    expect(taken?.account).toBe('u1')
    expect(taken?.intent.draftId).toBe('k1')
    expect(keptFields(taken)).toEqual(typed)
    // Taken once.
    expect(resume()).toBeNull()
  })

  it('is taken back only on the page it was kept on', () => {
    const h = hooks()
    h.keep(typed)
    h.made('u1')
    expect(resume('/write/l-other')).toBeNull()
  })
})

describe('a press that made no account', () => {
  it('drops what it kept: nothing is taken back', () => {
    const h = hooks()
    h.keep(typed)
    h.drop()
    expect(readIntent()).toBeNull()
    // A later sign-in in this tab finds nothing to publish.
    markIntentSignedIn('u1', undefined, { created: true })
    expect(resume()).toBeNull()
    expect(closed).toBe(0)
  })

  it('kept but not yet made: nothing is taken back', () => {
    const h = hooks()
    h.keep(typed)
    expect(resume()).toBeNull()
    expect(readIntent()).not.toBeNull()
  })
})

describe('an account this tab did not make', () => {
  it('a sign-in that only signs in takes the press without the fields', () => {
    const h = hooks()
    h.keep(typed)
    markIntentSignedIn('u1', undefined, { created: false })
    const taken = resume()
    expect(taken?.created).toBe(false)
    expect(keptFields(taken)).toBeUndefined()
  })

  it('a sign-in in another tab after the passkey voids the created mark', () => {
    const h = hooks()
    h.keep(typed)
    h.made('u1')
    window.dispatchEvent(
      new StorageEvent('storage', { key: '__convexAuthJWT_example' })
    )
    const taken = resume()
    expect(taken?.created).toBe(false)
    expect(keptFields(taken)).toBeUndefined()
  })
})
