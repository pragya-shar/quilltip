import { describe, expect, it } from 'vitest'
import { servedByLegacy } from '@/lib/routing/legacyRoutes'
import { legacyRouteTree } from '@/lib/routing/legacyRouteTree'
import { appModules, withoutComments } from './app-modules'

// Moving between pages of the new app never reloads the page: the shell,
// its state and its connection to the backend stay. A full page load is
// allowed only where it is the point (below, each with its reason). Every
// module a page under app/(app) can load is searched.

/** A full load in the code: assigning or replacing the address, a reload,
 * or a plain link. */
const FULL_LOAD =
  /location\.(?:assign|replace|reload)\s*\(|location\.href\s*=|window\.location\s*=|<a\s[^>]*\bhref=/g

/** Full loads that are the point, by "file: what". */
const ALLOWED: Record<string, string> = {
  'shell/signOut/SignOutControl.tsx: location.replace(':
    'sign-out: no copy of the session may stay in memory',
  'shell/signOut/thisDevice.ts: location.replace(':
    'sign-out: no copy of the session may stay in memory',
  'shell/sheets/SheetLoadBoundary.tsx: location.reload(':
    'a reload the reader asked for: the page is from an earlier version and its sheet code is gone from the server ("Quilltip has been updated", Reload)',
  'lib/auth/accountMove.ts: location.reload(':
    'a page load that took one account sees a token for another, or loses its own to a sign-out in another tab: its client is closed and the page loads again to start afresh, once per move; and a sign-in on a page that holds an account loads it afresh instead',
  'lib/auth/accountMove.ts: location.assign(':
    'a sign-in on a sign-in page whose page load holds an account, or is retired: a full load of its target instead',
  'shell/signOut/SignOutControl.tsx: location.assign(':
    "sign-out: the account's end is the page's end; no copy of the session may stay in memory",
  'components/signin/SignInForm.tsx: <a href=':
    'the reader chooses a fresh sign-in after a stored session blocked submission. A full load discards the previous client and the unsent form',
  'components/signin/AnotherAccountPanel.tsx: location.assign(':
    'a sign-in page opened with no account, in a browser where another tab has signed in since: the reader chose to continue as that account, and a full load starts a client that holds it',
  'components/signin/ResetPassword.tsx: <a href=':
    "after a reset, the sign-in page by a full load: the reset's session leaves no client behind",
  'shell/PushedHeader.tsx: <a href=':
    "a full-load back link when requested, used on /signin/reset after a finished reset so the reset's session leaves no client behind",
  'components/write/editor/SignedOutNotice.tsx: location.reload(':
    'a page retired by an account change whose own load the reader refused: the load, offered as a button',
  'components/read/ReaderIsland.tsx: location.reload(':
    'a full reload the reader asked for ("This article was updated.", Reload); a later change may refresh the article in place',
  'components/read/heldWays.tsx: location.reload(':
    'a reload the reader asked for: the page is from an earlier release, and the server makes no new tip for it ("This page is out of date.", Reload)',
  'components/signin/useGoBack.ts: location.replace(':
    'to a page outside the new app (goBackPlan), or from a page load that held another account before this sign-in (it is retired); other in-app targets use the router',
  'components/signin/useGoBack.ts: location.assign(':
    'to a page outside the new app (goBackPlan), or from a page load that held another account before this sign-in (it is retired); other in-app targets use the router',
  'system/components/ReadingUnavailable.tsx: <a href=':
    'Try again must work with no script',
  'system/components/AppLink.tsx: <a href=':
    'a page a legacy layout serves: crossing root layouts is a full load (the routes are listed below)',
  'components/resources/ResourceAnchor.tsx: <a href=':
    'a mail address or an external site; site paths use AppLink',
  'components/resources/VolunteerForm.tsx: <a href=':
    'the support mail address, in a sentence of the form',
  'system/components/TextLink.tsx: <a href=': 'another site, in a new tab',
  'components/pocket/money/WalletChoice.tsx: <a href=':
    "a wallet's install page, another site, in a new tab",
  'shell/AppShell.tsx: <a href=': 'the skip link, to #content on this page',
  'components/newcomer/InAppBrowser.tsx: location.assign(':
    "out of an app's own browser into the system browser (an intent or x-safari link), the only way to make a passkey there",
  'components/read/TipBar.tsx: <a href=':
    'the sign-in link with no script; with one, every press is handled',
  'system/gallery/Gallery.tsx: <a href=':
    'the gallery index, to a place on this page',
  'components/writer/WriterView.tsx: <a href=':
    "the writer's own website and social pages, other sites",
  'components/write/sheets/WalletPickerSheet.tsx: <a href=':
    "a wallet's install page, another site, in a new tab",
}

/** Known full loads to an in-app route, to be removed. */
const KNOWN: Record<string, string> = {
  'shell/BalanceItem.tsx: <a href=': 'known: a full load to an in-app route',
}

/**
 * Pages a legacy layout serves that the new app links to: each is a full
 * page load until its page moves into the new app. `path` is one address of
 * it. The list only shrinks, with one exception: a page that moves into the
 * new app may keep its link to a legacy page, pinned below to its source
 * file (Help & Support's link to wallet practice).
 */
const LEGACY_LINKS: Record<string, string> = {
  '/wallet/practice': 'the existing wallet setup guide linked from Help',
}

/** Modules whose path strings are not links. */
const NOT_LINKS = new Set([
  'lib/analytics/paths.ts',
  'lib/analytics/webVitals.ts',
  'lib/routing/publicContentPath.ts',
  'lib/security/imageSources.ts',
  'lib/tiptap/sanitizeReadingDoc.ts',
  'system/media/avatarSource.ts',
])

const PATH = /['"`](\/(?![/*])[A-Za-z0-9_\-./]*)(?=[?#'"`$])/g

const modules = appModules()
const tree = legacyRouteTree()

/** "file: what" for each full load in the new app's code. */
function fullLoads(): string[] {
  const found = new Set<string>()
  for (const [file, source] of modules) {
    if (/\.test\.tsx?$/.test(file)) continue
    for (const match of withoutComments(source).matchAll(FULL_LOAD)) {
      const what = match[0].startsWith('<a')
        ? '<a href='
        : match[0].replace(/^window\./, '').replace(/\s+/g, '')
      found.add(
        `${file}: ${what.replace(/^location\.href=$/, 'location.href =')}`
      )
    }
  }
  return [...found].sort()
}

/** A path's page: its address, or `/{handle}` for a writer's page. */
function pageOf(path: string): string {
  const clean = path.replace(/\/+$/, '') || '/'
  const first = clean.split('/')[1] ?? ''
  return tree.segments.includes(first.toLowerCase()) ? clean : '/{handle}'
}

/** The legacy pages the new app's code links to, by literal address. */
function legacyLinks(): Map<string, string[]> {
  const found = new Map<string, string[]>()
  for (const [file, source] of modules) {
    if (NOT_LINKS.has(file) || file.startsWith('convex/')) continue
    for (const match of withoutComments(source).matchAll(PATH)) {
      const path = match[1]!
      if (!servedByLegacy(path, tree)) continue
      const page = pageOf(path)
      found.set(page, [...(found.get(page) ?? []), file])
    }
  }
  return found
}

describe('moving between pages of the new app', () => {
  it('never reloads the page, except where that is the point', () => {
    const found = fullLoads()
    const listed = { ...ALLOWED, ...KNOWN }
    expect(
      found.filter((entry) => !(entry in listed)),
      'a full page load to a page of the app: use AppLink or the router, or allow it here with its reason'
    ).toEqual([])
    expect(
      Object.keys(listed).filter((entry) => !found.includes(entry)),
      'listed but no longer in the code: remove it from the list'
    ).toEqual([])
  })

  it('links to legacy pages only from the list, which only shrinks', () => {
    const found = legacyLinks()
    expect(
      [...found.keys()].filter((page) => !(page in LEGACY_LINKS)),
      'a new link to a legacy page: move the page, or list it'
    ).toEqual([])
    // A listed page still served by a legacy layout; once its page moved,
    // the entry goes. A writer's page is linked by address from data
    // (`article.writer.href`): were it served by a legacy layout again, it
    // would be listed as `/{handle}`.
    for (const page of Object.keys(LEGACY_LINKS)) {
      const served =
        page === '/{handle}' ? tree.writer : servedByLegacy(page, tree)
      expect(served, `${page} is no longer a legacy page: remove it`).toBe(true)
      if (page !== '/{handle}')
        expect(found.has(page), `${page} is no longer linked: remove it`).toBe(
          true
        )
    }
    expect([...new Set(found.get('/wallet/practice'))]).toEqual([
      'lib/copy/support-page.ts',
    ])
    // The writer's page is the new app's: no listed full load to it.
    expect(tree.writer).toBe(false)
  })
})
