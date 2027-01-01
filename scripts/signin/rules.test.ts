import { beforeEach, describe, expect, it } from 'vitest'
import { AUTH_MESSAGES, authFailure } from '@/lib/auth/authErrors'
import {
  handOverIntent,
  keepHandedIntent,
  onStorageChange,
} from '@/lib/auth/intentStore'
import {
  buildLoginHref,
  getCurrentReturnPath,
  getSafeReturnPath,
} from '@/lib/auth/safeReturnPath'
import {
  INTENT_KEY,
  INTENT_TTL_MS,
  amountWithin,
  clearIntent,
  followIntent,
  markIntentSignedIn,
  keepIntent,
  parseIntent,
  publishIntent,
  draftIntent,
  readIntent,
  tipIntent,
  saveIntent,
  takeIntent,
  takeIntentWithOrigin,
} from '@/lib/auth/intent'
import {
  RETURN_PATH_MAX,
  legacyReturnPathFrom,
  returnPathFrom,
  sameSitePath,
  withFragment,
} from '@/lib/auth/returnPath'
import { CONFIRM_MS, authPhase } from '@/lib/auth/session'
import { resetHref } from '@/components/signin/resetHref'
import { goBackPlan } from '@/components/signin/goBack'
import { makeRedirector } from '@/lib/routing/redirects'
import { redirects as signinRedirects } from '@/lib/routing/redirects/signin'
import { SIGNED_IN_MARKER, setSigningOut } from '@/shell/signOut/state'

// sessionStorage for the node environment.
class MemoryStorage {
  private map = new Map<string, string>()
  getItem(key: string) {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  removeItem(key: string) {
    this.map.delete(key)
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null
  }
  get length() {
    return this.map.size
  }
}
const store = new MemoryStorage()
const local = new MemoryStorage()
;(globalThis as unknown as { window: unknown }).window = {
  sessionStorage: store,
  localStorage: local,
}

const tip = {
  kind: 'tip',
  path: '/theo/leave-it-overnight',
  articleId: 'j57a8b9c0d1e2f3',
  passage: { text: 'Leave it overnight.', startOffset: 120, endOffset: 139 },
  amount: { cents: 100, display: '$1.00' },
  writer: 'Theo Marsh',
}

const RESOLVES_OFF_SITE = [
  '/..//evil.example/x',
  '/%2e%2e//evil.example/x',
  '/a/..//evil.example',
  '/.//evil.example',
  '/%2e//evil.example',
  '/%2E%2e//evil.example',
  '/././/evil.example?x=1',
  '/.//evil.example#frag',
  '/x/%2e%2e//evil.example',
  '/.\t.//evil.example',
  '/..\n//evil.example',
]

describe('return paths are same-site paths only', () => {
  it.each([
    '/',
    '/theo/leave-it-overnight',
    '/pocket?tab=x#y',
    '/search?q=a%20b',
  ])('keeps %s', (path) => {
    expect(sameSitePath(path)).toBe(path)
  })

  it.each([
    '//evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'https://evil.example',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'evil.example',
    '/%2F%2Fevil.example',
    '/%5Cevil.example',
    '%2F%2Fevil.example',
    '/%252F%252Fevil.example',
    '/x\u0000y',
    '/x\ny',
    '/%0d%0aSet-Cookie:x',
    `/${'a'.repeat(RETURN_PATH_MAX)}`,
    '',
    '   ',
  ])('refuses %j', (path) => {
    expect(sameSitePath(path, '/fallback')).toBe('/fallback')
  })

  it('refuses a control character anywhere, the query included', () => {
    expect(sameSitePath('/a?b\u0000', '/f')).toBe('/f')
    expect(sameSitePath('/a#b\u007f', '/f')).toBe('/f')
  })

  // A browser removes dot segments first: each of these resolves to a
  // pathname starting "//", another host once used as a link.
  it.each(RESOLVES_OFF_SITE)(
    'refuses %j, which resolves off the site',
    (path) => {
      expect(sameSitePath(path, '/fallback')).toBe('/fallback')
      expect(getSafeReturnPath(path, '/fallback')).toBe('/fallback')
      expect(returnPathFrom(params({ returnTo: path }))).toBe('/')
      expect(legacyReturnPathFrom(params({ returnTo: path }))).toBe('/')
    }
  )

  it('refuses a doubly encoded one once decoded, as a server may decode again', () => {
    expect(sameSitePath('/%252e%252e//evil.example', '/f')).toBe('/f')
    expect(
      returnPathFrom(params({ returnTo: '/%252e%252e//evil.example' }))
    ).toBe('/')
  })

  it('refuses an encoded slash, backslash, percent or control character in the path', () => {
    for (const path of ['/%2F/x', '/a%5cb', '/%25', '/x%0Ay', '/x%7f'])
      expect(getSafeReturnPath(path, '/f'), path).toBe('/f')
    // Other encoded characters, and anything in the query, stay.
    expect(getSafeReturnPath('/caf%C3%A9')).toBe('/caf%C3%A9')
    expect(getSafeReturnPath('/search?q=a%2Fb')).toBe('/search?q=a%2Fb')
  })

  it('decodes only the path part: a query or hash keeps any encoded character', () => {
    for (const path of [
      '/search?q=100%25',
      '/search?q=a%5Cb',
      '/search?q=line%0Abreak',
      '/search?q=%E0',
      '/a#x%25',
    ])
      expect(sameSitePath(path, '/f'), path).toBe(path)
    expect(returnPathFrom(params({ returnTo: '/search?q=100%25' }))).toBe(
      '/search?q=100%25'
    )
    expect(returnPathFrom(params({ returnTo: '/search?q=%E0' }))).toBe(
      '/search?q=%E0'
    )
    // The path part is still decoded and checked.
    expect(sameSitePath('/%2F%2Fevil.example?q=1', '/f')).toBe('/f')
  })

  it('keeps a dot segment that stays on the site', () => {
    expect(sameSitePath('/a/../b')).toBe('/a/../b')
    expect(getSafeReturnPath('/a/../b')).toBe('/a/../b')
    expect(sameSitePath('/articles?tag=a//b')).toBe('/articles?tag=a//b')
  })

  it('refuses what is not a string', () => {
    expect(sameSitePath(undefined)).toBe('/')
    expect(sameSitePath({ toString: () => '/x' })).toBe('/')
  })

  const params = (o: Record<string, string>) => ({
    get: (k: string) => o[k] ?? null,
  })

  it('reads returnTo only on /signin and /signin/reset, checked again', () => {
    expect(returnPathFrom(params({ returnTo: '/a' }))).toBe('/a')
    expect(returnPathFrom(params({ returnTo: '/a?b=1' }))).toBe('/a?b=1')
    expect(returnPathFrom(params({ returnTo: '//x' }))).toBe('/')
    expect(returnPathFrom(params({ returnTo: '/%2F%2Fx' }))).toBe('/')
    // Never back to the sign-in pages: a signed-in arrival there leaves.
    for (const returnTo of [
      '/signin',
      '/signin/reset',
      '/SignIn/',
      '/%73ignin',
      '/signin?returnTo=%2Fa',
    ])
      expect(returnPathFrom(params({ returnTo })), returnTo).toBe('/')
    expect(returnPathFrom(params({ returnTo: '/signing' }))).toBe('/signing')
    // Judged on the resolved path: these reach the sign-in page too.
    for (const returnTo of ['/./signin', '/a/../signin?x=1', '/%2e/signin'])
      expect(returnPathFrom(params({ returnTo })), returnTo).toBe('/')
    // next and redirect were never written to /signin.
    expect(returnPathFrom(params({ next: '/b' }))).toBe('/')
    expect(returnPathFrom(params({ redirect: '/b' }))).toBe('/')
  })

  it('reads the three older names on links to the older pages', () => {
    expect(legacyReturnPathFrom(params({ returnTo: '/a', next: '/b' }))).toBe(
      '/a'
    )
    expect(legacyReturnPathFrom(params({ returnTo: '//x', next: '/b' }))).toBe(
      '/b'
    )
    expect(legacyReturnPathFrom(params({ redirect: '/c' }))).toBe('/c')
    expect(legacyReturnPathFrom(params({ redirect: 'https://x' }))).toBe('/')
  })

  it('writes the way back to the reset page, and back to sign in', () => {
    expect(resetHref()).toBe('/signin/reset')
    expect(resetHref('/')).toBe('/signin/reset')
    expect(resetHref('/a/b')).toBe('/signin/reset?returnTo=%2Fa%2Fb')
    expect(resetHref('//evil.example')).toBe('/signin/reset')
  })
})

describe('a return path keeps the fragment, and the fragment widens nothing (#839)', () => {
  const params = (o: Record<string, string>) => ({
    get: (k: string) => o[k] ?? null,
  })

  it('adds the page fragment to the path and query', () => {
    const path = getCurrentReturnPath(
      '/dashboard/wallet',
      new URLSearchParams('tab=tips')
    )
    expect(withFragment(path, '#tip-history-title')).toBe(
      '/dashboard/wallet?tab=tips#tip-history-title'
    )
    expect(withFragment('/pocket', '#pocket-activity-writer')).toBe(
      '/pocket#pocket-activity-writer'
    )
    expect(withFragment('/search?q=a%20b', '#r%20x')).toBe(
      '/search?q=a%20b#r%20x'
    )
  })

  it('carries it through the sign-in link and back', () => {
    const back = withFragment('/pocket', '#pocket-activity-writer')
    expect(buildLoginHref(back)).toBe(
      '/login?returnTo=%2Fpocket%23pocket-activity-writer'
    )
    const returnTo = new URL(
      buildLoginHref(back),
      'https://q.test'
    ).searchParams.get('returnTo')
    expect(legacyReturnPathFrom(params({ returnTo: returnTo! }))).toBe(back)
    expect(returnPathFrom(params({ returnTo: returnTo! }))).toBe(back)
    // By a full load, where the browser keeps the fragment as it is.
    expect(goBackPlan(back, () => true)).toMatchObject({
      kind: 'full-load',
      target: back,
    })
    expect(goBackPlan('/pocket', () => true)).toEqual({
      kind: 'in-app',
      target: '/pocket',
    })
  })

  it.each(['', '#', 'x', 'pocket', '?a=1', 42, null, undefined])(
    'adds nothing for the empty or malformed fragment %j',
    (hash) => {
      expect(withFragment('/pocket', hash)).toBe('/pocket')
    }
  )

  it.each([
    '#a\\b',
    '#\\evil.example',
    '#a\u0000b',
    '#a\nb',
    '#a\tb',
    '#a\u007fb',
    '#x ',
    `#${'a'.repeat(RETURN_PATH_MAX)}`,
  ])('drops a fragment the checks refuse: %j', (hash) => {
    expect(withFragment('/pocket', hash)).toBe('/pocket')
  })

  it.each([
    'https://evil.example',
    '//evil.example',
    '/\\evil.example',
    'javascript:alert(1)',
    '/%2F%2Fevil.example',
    ...RESOLVES_OFF_SITE,
  ])('never makes the refused path %j acceptable', (path) => {
    const joined = withFragment(path, '#x')
    expect(joined).toBe(path)
    expect(getSafeReturnPath(joined)).toBe('/')
    expect(sameSitePath(getSafeReturnPath(joined))).toBe('/')
    expect(buildLoginHref(joined)).toBe('/login?returnTo=%2F')
  })

  it('keeps the path on this site whatever the fragment holds', () => {
    for (const hash of [
      '#//evil.example',
      '#/../..//evil.example',
      '#https://evil.example',
      '#?returnTo=//evil.example',
      '#%2F%2Fevil.example',
      '#javascript:alert(1)',
    ]) {
      const joined = withFragment('/pocket', hash)
      const url = new URL(joined, 'https://q.test')
      expect(url.origin, hash).toBe('https://q.test')
      expect(url.pathname, hash).toBe('/pocket')
      expect(returnPathFrom(params({ returnTo: joined })), hash).toBe(joined)
    }
  })

  it('adds nothing to a path the checks would change, even when the joined path would pass', () => {
    // The checks trim "/pocket " to "/pocket": not accepted as it is, so no
    // fragment is added, although "/pocket #x" itself passes both checks.
    expect(sameSitePath(getSafeReturnPath('/pocket #x'), '')).toBe('/pocket #x')
    expect(withFragment('/pocket ', '#x')).toBe('/pocket ')
    expect(buildLoginHref(withFragment('/pocket ', '#x'))).toBe(
      '/login?returnTo=%2Fpocket'
    )
  })

  it('adds no second fragment, and a fragment does not unlock the sign-in page', () => {
    expect(withFragment('/pocket#a', '#b')).toBe('/pocket#a')
    for (const returnTo of ['/signin#x', '/signin/reset#x', '/./signin#x'])
      expect(returnPathFrom(params({ returnTo })), returnTo).toBe('/')
  })
})

describe('an intent is validated, bounded and expires', () => {
  beforeEach(() => {
    clearIntent()
    setSigningOut(false)
    local.removeItem(SIGNED_IN_MARKER)
    local.removeItem('__convexAuthJWT_x')
  })

  it('keeps a valid intent and gives it back once, for its own page', () => {
    expect(saveIntent(tip, 1_000)).toBe(true)
    markIntentSignedIn('u1', 1_500)
    expect(takeIntent('tip', '/elsewhere', 'u1', 2_000)).toBeNull()
    expect(takeIntent('keep', tip.path, 'u1', 2_000)).toBeNull()
    expect(takeIntent('tip', tip.path, 'u1', 2_000)).toEqual(tip)
    expect(readIntent(2_000)).toBeNull()
  })

  it('belongs to the sign-in that follows it in this tab, and to no other', () => {
    // Not given back before a sign-in has marked it.
    expect(saveIntent(tip, 1_000)).toBe(true)
    expect(takeIntent('tip', tip.path, 'u1', 2_000)).toBeNull()
    expect(readIntent(2_000)).toEqual(tip)
    markIntentSignedIn('u1', 2_500)
    expect(takeIntent('tip', tip.path, 'u1', 3_000)).toEqual(tip)
    // An intent kept after a sign-in is not that sign-in's.
    markIntentSignedIn('u1', 3_500)
    expect(saveIntent(tip, 4_000)).toBe(true)
    expect(takeIntent('tip', tip.path, 'u1', 5_000)).toBeNull()
    // A mark on an expired intent drops it.
    clearIntent()
    saveIntent(tip, 0)
    markIntentSignedIn('u1', INTENT_TTL_MS + 1)
    expect(store.getItem(INTENT_KEY)).toBeNull()
  })

  describe('whether the sign-in made the account', () => {
    const kept = () =>
      JSON.parse(store.getItem(INTENT_KEY)!) as Record<string, unknown>
    const plant = (extra: Record<string, unknown>) =>
      store.setItem(INTENT_KEY, JSON.stringify({ ...kept(), ...extra }))

    it('a create in this page: created, with its token in the record', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      expect(kept().signedIn).toBe(true)
      expect(kept().account).toBe('u1')
      expect(typeof kept().createdBy).toBe('string')
      expect(kept().createdBy as string).toMatch(/^[0-9a-f]{32}$/)
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)).toEqual({
        intent: tip,
        created: true,
        account: 'u1',
      })
    })

    it('a plain mark: not created, and no token in the record', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100)
      expect(kept().signedIn).toBe(true)
      expect(kept()).not.toHaveProperty('createdBy')
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)?.created).toBe(
        false
      )
    })

    it('a later plain mark removes an earlier create’s token, in the record and in memory', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const token = kept().createdBy
      markIntentSignedIn('u1', 1_200)
      expect(kept()).not.toHaveProperty('createdBy')
      plant({ createdBy: token })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_300)?.created).toBe(
        false
      )
    })

    it('the record’s token must be there: this page’s token alone is not enough', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const { createdBy: _token, ...rest } = kept()
      store.setItem(INTENT_KEY, JSON.stringify(rest))
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)?.created).toBe(
        false
      )
    })

    it('a record planted with any token, and no create in this page, is not created', () => {
      for (const token of ['', 'x', '0'.repeat(32), 'f'.repeat(32), 1, true]) {
        saveIntent(tip, 1_000)
        plant({ signedIn: true, account: 'u1', createdBy: token })
        expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_100)).toEqual({
          intent: tip,
          created: false,
          account: 'u1',
        })
      }
    })

    it('a session from another tab before the take: not created (and clearing storage drops the intent)', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      onStorageChange({ key: '__convexAuthJWT_backend' })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)?.created).toBe(
        false
      )
      // Another key's change does not end it; a cleared storage drops it.
      saveIntent(tip, 2_000)
      markIntentSignedIn('u1', 2_100, { created: true })
      onStorageChange({ key: 'theme' })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 2_200)?.created).toBe(
        true
      )
      saveIntent(tip, 3_000)
      markIntentSignedIn('u1', 3_100, { created: true })
      onStorageChange({ key: null })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 3_200)).toBeNull()
    })

    it('a cleared intent ends the create: a record planted after it, even with the old token, is not created', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const token = kept().createdBy
      clearIntent()
      saveIntent(tip, 1_200)
      plant({ signedIn: true, account: 'u1', createdBy: token })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_300)?.created).toBe(
        false
      )
    })

    it('a take that finds nothing uses the create up', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      expect(takeIntentWithOrigin('keep', tip.path, 'u1', 1_200)).toBeNull()
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_300)?.created).toBe(
        false
      )
    })

    it('two forms on one page do not share an attempt', () => {
      // Form A creates; form B keeps its own intent and signs in.
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const token = kept().createdBy
      saveIntent(tip, 1_200)
      markIntentSignedIn('u1', 1_300)
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_400)?.created).toBe(
        false
      )
      // Form B's record given form A's token is not created either.
      saveIntent(tip, 2_000)
      markIntentSignedIn('u1', 2_100, { created: true })
      saveIntent(tip, 2_200)
      plant({ signedIn: true, account: 'u1', createdBy: token })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 2_300)?.created).toBe(
        false
      )
    })

    it('a record whose token differs from this page’s is not created', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const token = kept().createdBy as string
      const other = token.replace(/^./, token[0] === 'a' ? 'b' : 'a')
      plant({ createdBy: other })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)?.created).toBe(
        false
      )
    })

    it('clearIntent ends this page’s create: the same record written back is not created', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const record = store.getItem(INTENT_KEY)!
      clearIntent()
      // Written back as it was, token and all, with no save in between.
      store.setItem(INTENT_KEY, record)
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)?.created).toBe(
        false
      )
    })

    it('saveIntent ends this page’s create: a new record given its token is not created', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      const token = kept().createdBy
      saveIntent(tip, 1_200)
      plant({ signedIn: true, account: 'u1', createdBy: token })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_300)?.created).toBe(
        false
      )
    })

    it('a mark with no kept intent makes no attempt', () => {
      clearIntent()
      markIntentSignedIn('u1', 1_000, { created: true })
      saveIntent(tip, 1_100)
      plant({ signedIn: true, account: 'u1', createdBy: 'f'.repeat(32) })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_200)?.created).toBe(
        false
      )
    })

    it('a record no sign-in marked is never taken, token or not', () => {
      saveIntent(tip, 1_000)
      plant({ createdBy: 'f'.repeat(32) })
      expect(takeIntentWithOrigin('tip', tip.path, 'u1', 1_100)).toBeNull()
      expect(readIntent(1_100)).toEqual(tip)
    })

    it('takeIntent gives the intent alone, as before', () => {
      saveIntent(tip, 1_000)
      markIntentSignedIn('u1', 1_100, { created: true })
      expect(takeIntent('tip', tip.path, 'u1', 1_200)).toEqual(tip)
    })
  })

  it('a sign-in page keeps only an intent the sheet handed to it, once', () => {
    // Not handed over: the reset page and the /signin page both drop it.
    saveIntent(tip)
    keepHandedIntent({ consume: false })
    expect(store.getItem(INTENT_KEY)).toBeNull()
    saveIntent(tip)
    keepHandedIntent({ consume: true })
    expect(store.getItem(INTENT_KEY)).toBeNull()
    // Handed over by the sheet's reset link: the reset page keeps it, the
    // /signin page keeps it and uses the hand-over up, a later visit drops it.
    saveIntent(tip)
    handOverIntent()
    keepHandedIntent({ consume: false })
    expect(readIntent()).toEqual(tip)
    keepHandedIntent({ consume: true })
    expect(readIntent()).toEqual(tip)
    keepHandedIntent({ consume: true })
    expect(store.getItem(INTENT_KEY)).toBeNull()
    // A handed intent still needs its sign-in's mark to be taken.
    saveIntent(tip)
    handOverIntent()
    keepHandedIntent({ consume: true })
    expect(takeIntent('tip', tip.path, 'u1')).toBeNull()
    markIntentSignedIn('u1')
    expect(takeIntent('tip', tip.path, 'u1')).toEqual(tip)
  })

  it('a publish handed to a sign-in page keeps no name and link: a create there publishes nothing without a press', () => {
    const draft = '/write/l-0b8a2c4e-5f61-4a7b-9c3d-2e1f0a9b8c7d'
    const withFields = publishIntent({
      path: draft,
      draftId: draft.slice('/write/'.length),
      name: 'Noor Haddad',
      handle: 'noor_haddad',
    })!
    saveIntent(withFields)
    handOverIntent()
    keepHandedIntent({ consume: true })
    markIntentSignedIn('u1', undefined, { created: true })
    const taken = takeIntentWithOrigin('publish', draft, 'u1')
    expect(taken?.created).toBe(true)
    expect(taken?.intent).toEqual({
      kind: 'publish',
      path: draft,
      draftId: withFields.draftId,
    })
  })

  it('lives 30 minutes', () => {
    expect(INTENT_TTL_MS).toBe(30 * 60 * 1000)
    saveIntent(tip, 0)
    expect(readIntent(30 * 60 * 1000)).toEqual(tip)
    expect(readIntent(30 * 60 * 1000 + 1)).toBeNull()
  })

  it('sign-out drops it: the cleanup is registered and clears it', async () => {
    const { cleanups } = await import('@/shell/signOut/signin')
    const entry = cleanups.find((cleanup) => cleanup.name === 'sign-in intent')
    expect(entry).toBeDefined()
    saveIntent(tip)
    markIntentSignedIn('u1')
    await entry!.run({ unfinished: [] })
    expect(store.getItem(INTENT_KEY)).toBeNull()
  })

  it('the sheet title shows a writer name of up to 120 characters, and no longer one', async () => {
    const { sheets } = await import('@/shell/sheets/signin')
    const title = sheets['sign-in']!.title as (props: unknown) => string
    const named = (writer: string) =>
      title({ intent: { kind: 'follow', writer } })
    expect(named('W'.repeat(120))).toBe(`Follow ${'W'.repeat(120)}`)
    expect(named('W'.repeat(121))).toBe('Sign in to Quilltip')
    // A tip with no line names its writer under the same limit.
    const tipped = (writer: string) =>
      title({
        intent: {
          kind: 'tip',
          writer,
          amount: { cents: 100, display: '$1.00', short: '$1' },
        },
      })
    expect(tipped('W'.repeat(120))).toBe(`Tip ${'W'.repeat(120)} $1`)
    expect(tipped('W'.repeat(121))).toBe('Sign in to Quilltip')
  })

  it('expires', () => {
    saveIntent(tip, 0)
    expect(readIntent(INTENT_TTL_MS)).toEqual(tip)
    expect(readIntent(INTENT_TTL_MS + 1)).toBeNull()
    // And an expired one is cleared.
    expect(store.getItem(INTENT_KEY)).toBeNull()
  })

  it('refuses unsafe paths, odd ids, amounts out of range and oversized text', () => {
    for (const bad of [
      { ...tip, path: '//evil.example' },
      { ...tip, path: 'https://evil.example/x' },
      { ...tip, articleId: '../x' },
      { ...tip, amount: { cents: 0, display: '$0.00' } },
      { ...tip, amount: { cents: 1.5, display: '$0.015' } },
      { ...tip, amount: { cents: 5_001, display: '$50.01' } },
      {
        ...tip,
        passage: { text: 'x'.repeat(5_001), startOffset: 0, endOffset: 1 },
      },
      { ...tip, passage: { text: 'x', startOffset: 5, endOffset: 5 } },
      { ...tip, kind: 'send' },
      null,
      'tip',
    ])
      expect(saveIntent(bad), JSON.stringify(bad).slice(0, 60)).toBe(false)
  })

  it('drops a stored value that was tampered with', () => {
    store.setItem(
      INTENT_KEY,
      JSON.stringify({
        v: 1,
        savedAt: Date.now(),
        intent: { ...tip, path: '//evil.example' },
      })
    )
    expect(readIntent()).toBeNull()
    store.setItem(INTENT_KEY, 'not json')
    expect(readIntent()).toBeNull()
    store.setItem(INTENT_KEY, 'x'.repeat(5_000))
    expect(readIntent()).toBeNull()
  })

  it('writes nothing while the person is signing out', () => {
    setSigningOut(true)
    expect(saveIntent(tip)).toBe(false)
    setSigningOut(false)
    expect(saveIntent(tip)).toBe(true)
  })

  it('writes nothing while a sign-out elsewhere is unfinished', () => {
    // The shell's marker says this browser was signed in, and the token is
    // gone: the cleanups have not run yet.
    local.setItem(SIGNED_IN_MARKER, '1')
    expect(saveIntent(tip)).toBe(false)
    local.setItem('__convexAuthJWT_x', 'token')
    expect(saveIntent(tip)).toBe(true)
  })

  it('keeps the kinds it knows, and only their fields', () => {
    expect(
      parseIntent({ kind: 'publish', path: '/write/abc', draftId: 'abc', x: 1 })
    ).toEqual({ kind: 'publish', path: '/write/abc', draftId: 'abc' })
    expect(
      parseIntent({
        kind: 'keep',
        path: '/a/b',
        articleId: 'a1',
        passage: null,
      })
    ).toBeNull()
  })
})

describe("an intent's amount is a ceiling, never raised", () => {
  it('takes the largest choice at or below it', () => {
    expect(amountWithin(100, [10, 25, 50, 100, 500])).toBe(100)
    expect(amountWithin(75, [10, 25, 50, 100])).toBe(50)
    expect(amountWithin(5, [10, 25])).toBeNull()
  })
})

describe('errors are plain and specific', () => {
  it('tells a network failure from a wrong password', () => {
    expect(authFailure(new TypeError('Failed to fetch'), 'sign-in')).toEqual({
      field: null,
      message: AUTH_MESSAGES.unconfirmed,
      code: 'lost-reply',
    })
    expect(authFailure(new Error('x'), 'sign-in', false).message).toBe(
      AUTH_MESSAGES.unconfirmed
    )
    expect(authFailure({ data: 'INVALID_CREDENTIALS' }, 'sign-in')).toEqual({
      field: 'password',
      message: AUTH_MESSAGES.wrongPassword,
    })
    expect(authFailure({ data: 'TOO_MANY_ATTEMPTS' }, 'sign-in')).toEqual({
      field: 'password',
      message: AUTH_MESSAGES.wrongPassword,
    })
  })

  it('a code decides, whatever the browser says of its connection: the server answered', () => {
    const codes = [
      'INVALID_CREDENTIALS',
      'TOO_MANY_ATTEMPTS',
      'EMAIL_IN_USE',
      'SIGN_UP_RATE_LIMITED',
      'INVALID_PASSWORD',
      'INVALID_EMAIL',
      'SOMETHING_ELSE',
    ]
    for (const mode of ['sign-in', 'create'] as const)
      for (const code of codes)
        for (const error of [
          { data: code },
          Object.assign(new TypeError('Failed to fetch'), { data: code }),
        ]) {
          const offline = authFailure(error, mode, false)
          expect(offline, `${mode} ${code}`).toEqual(
            authFailure({ data: code }, mode, true)
          )
          expect(offline.message, `${mode} ${code}`).not.toBe(
            mode === 'create'
              ? AUTH_MESSAGES.networkCreate
              : AUTH_MESSAGES.unconfirmed
          )
        }
    expect(
      authFailure({ data: 'INVALID_CREDENTIALS' }, 'sign-in', false)
    ).toEqual({ field: 'password', message: AUTH_MESSAGES.wrongPassword })
    expect(authFailure({ data: 'EMAIL_IN_USE' }, 'create', false)).toEqual({
      field: 'email',
      message: AUTH_MESSAGES.emailInUse,
      code: 'email-in-use',
    })
    // With no code, an offline browser still gets the connection sentence.
    expect(authFailure(new Error('x'), 'create', false).message).toBe(
      AUTH_MESSAGES.networkCreate
    )
  })

  it('a sign-up refused as signed in says so', () => {
    expect(authFailure({ data: 'ALREADY_SIGNED_IN' }, 'create')).toEqual({
      field: null,
      message:
        'You are already signed in, so no new account was made. Load the page again to go on.',
    })
  })

  it('reads the code, never the text: a production deployment hides plain error text', () => {
    // What a production deployment sends for a plain error.
    const hidden = new Error(
      '[CONVEX A(auth:signIn)] [Request ID: 3f2a9c] Server Error'
    )
    expect(authFailure(hidden, 'sign-in')).toEqual({
      field: null,
      message: AUTH_MESSAGES.generic,
    })
    expect(authFailure(hidden, 'create')).toEqual({
      field: null,
      message: AUTH_MESSAGES.genericCreate,
    })
    // A ConvexError keeps its code in production: the message follows it,
    // whatever the error's text says.
    const coded = (code: string) =>
      Object.assign(
        new Error('[CONVEX A(auth:signIn)] [Request ID: 3f2a9c] Server Error'),
        { data: code }
      )
    expect(authFailure(coded('EMAIL_IN_USE'), 'create').code).toBe(
      'email-in-use'
    )
    expect(authFailure(coded('SIGN_UP_RATE_LIMITED'), 'create')).toEqual({
      field: 'email',
      message: AUTH_MESSAGES.tooManyCreate,
      code: 'email-in-use',
    })
    expect(authFailure(coded('INVALID_CREDENTIALS'), 'sign-in').message).toBe(
      AUTH_MESSAGES.wrongPassword
    )
    // The library's own words are not read.
    expect(authFailure(new Error('InvalidSecret'), 'sign-in').message).toBe(
      AUTH_MESSAGES.generic
    )
    expect(
      authFailure(new Error('Account a@b.test already exists'), 'create').code
    ).toBeUndefined()
  })

  it('says an email is in use, or a password is too weak, on sign-up', () => {
    expect(authFailure({ data: 'EMAIL_IN_USE' }, 'create')).toEqual({
      field: 'email',
      message: AUTH_MESSAGES.emailInUse,
      code: 'email-in-use',
    })
    expect(authFailure({ data: 'INVALID_PASSWORD' }, 'create')).toEqual({
      field: 'password',
      message: AUTH_MESSAGES.weakPassword,
    })
    expect(authFailure({ data: 'INVALID_EMAIL' }, 'create')).toEqual({
      field: 'email',
      message: AUTH_MESSAGES.invalidEmail,
    })
  })

  it('distinguishes a refusal from a lost reply', () => {
    for (const mode of ['sign-in', 'create'] as const) {
      const message = authFailure(new Error('x'), mode).message
      expect(
        authFailure(new TypeError('Failed to fetch'), mode).message
      ).toContain('couldn’t confirm')
      expect(message).toContain('nothing was sent')
      if (mode === 'create') expect(message).toContain('no account was made')
    }
    expect(authFailure(new TypeError('x'), 'create').message).toBe(
      AUTH_MESSAGES.networkCreate
    )
  })

  it('never shows raw server text', () => {
    const raw =
      '[CONVEX A(auth:signIn)] [Request ID: 1] Server Error\n  at handler'
    expect(authFailure(new Error(raw), 'sign-in').message).toBe(
      AUTH_MESSAGES.generic
    )
  })
})

describe('right after a sign-in, not-yet-answered is not signed out', () => {
  const out = { isLoading: false, isAuthenticated: false }
  it('reads confirming for a while, then signed out', () => {
    expect(authPhase(out, 1_000, 1_000 + CONFIRM_MS - 1)).toBe('confirming')
    expect(authPhase(out, 1_000, 1_000 + CONFIRM_MS)).toBe('signed-out')
    expect(authPhase(out, null, 0)).toBe('signed-out')
    expect(
      authPhase({ isLoading: false, isAuthenticated: true }, 1_000, 1_001)
    ).toBe('signed-in')
    expect(authPhase({ isLoading: true, isAuthenticated: false }, null)).toBe(
      'loading'
    )
  })
})

describe('older sign-in links', () => {
  const to = (path: string) =>
    makeRedirector(signinRedirects)(new URL(path, 'https://q.test'))?.href

  it('keep only a validated return path, as returnTo', () => {
    expect(to('/login?next=%2Fshelf&utm=x&code=1')).toBe(
      'https://q.test/signin?returnTo=%2Fshelf'
    )
    expect(to('/login?redirect=%2Fread%2Fa&returnTo=%2F%2Fevil.test')).toBe(
      'https://q.test/signin?returnTo=%2Fread%2Fa'
    )
    expect(to('/login?next=https%3A%2F%2Fevil.test&x=1')).toBe(
      'https://q.test/signin'
    )
    expect(to('/login?next=javascript:alert(1)')).toBe('https://q.test/signin')
  })

  it('open creating an account from /register', () => {
    expect(to('/register?next=%2Fwrite&ref=y')).toBe(
      'https://q.test/signin?mode=create&returnTo=%2Fwrite'
    )
  })

  it('carry nothing from the query to reset password', () => {
    expect(to('/reset-password?code=12345678&email=a%40b.c')).toBe(
      'https://q.test/signin/reset'
    )
    expect(to('/forgot-password?email=a%40b.c')).toBe(
      'https://q.test/signin/reset'
    )
  })
})

describe('intents are built by the contract’s builders', () => {
  beforeEach(() => clearIntent())

  it('builds each kind from exactly its fields', () => {
    const { kind: _kind, ...fields } = tip
    expect(tipIntent(fields)).toEqual(tip)
    expect(
      tipIntent({
        ...fields,
        amount: { cents: 100, display: '$1.00', short: '$1' },
      })?.amount
    ).toEqual({ cents: 100, display: '$1.00', short: '$1' })
    expect(
      keepIntent({
        path: tip.path,
        articleId: tip.articleId,
        passage: tip.passage,
      })
    ).toMatchObject({ kind: 'keep', passage: tip.passage })
    expect(publishIntent({ path: '/write/abc', draftId: 'abc' })).toEqual({
      kind: 'publish',
      path: '/write/abc',
      draftId: 'abc',
    })
    expect(
      followIntent({ path: '/theo', writerId: 'w1', writer: 'Theo Marsh' })
    ).toMatchObject({ kind: 'follow', writer: 'Theo Marsh' })
    // A device draft id or an article id; nothing else.
    const deviceId = 'l-0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(
      draftIntent({ path: `/write/${deviceId}`, draftId: deviceId })
    ).toEqual({ kind: 'draft', path: `/write/${deviceId}`, draftId: deviceId })
    expect(draftIntent({ path: '/write/x', draftId: 'a b' })).toBeNull()
    expect(draftIntent({ path: '//evil.example', draftId: 'abc' })).toBeNull()
  })

  it('returns null for input that is not valid', () => {
    const { kind: _kind, ...fields } = tip
    expect(tipIntent({ ...fields, path: '//evil.example' })).toBeNull()
    expect(
      tipIntent({ ...fields, amount: { cents: 0, display: '$0.00' } })
    ).toBeNull()
    // The article view's earlier shape (start and end) is refused.
    expect(
      parseIntent({
        ...tip,
        passage: { text: 'Leave it overnight.', start: 120, end: 139 },
      })
    ).toBeNull()
  })

  it('a resumed intent matches its page whatever the query', () => {
    expect(saveIntent(tip)).toBe(true)
    markIntentSignedIn('u1')
    expect(takeIntent('tip', `${tip.path}?from=today`, 'u1')).toEqual(tip)
  })
})
