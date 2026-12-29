import { Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../system/fixture.css'
import '../../../components/write/write.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { PushedScreen } from '../../../shell/PushedScreen'
import { BalanceSourceContext } from '../../../shell/balance'
import { SignOutWatch } from '../../../shell/SignOutWatch'
import { DeskBoundary } from '../../../components/write/DeskBoundary'
import { WriteDesk } from '../../../components/write/WriteDesk'
import { EditorScreen } from '../../../components/write/EditorScreen'
import { EditorPlaceholder } from '../../../components/write/EditorPlaceholder'
import { NeedsScript } from '../../../components/write/NeedsScript'
import { isDeviceId, isServerId } from '../../../lib/drafts/record'
import type { DraftAddress } from '../../../hooks/write/useDraft'
import { signInAs, useConvexAuth } from './convex-react'
import { SignOutControl } from '../../../shell/signOut/SignOutControl'
import { LiveSignOutViewer } from '../../../shell/signOut/liveViewer'
import { FixtureArticle } from './FixtureArticle'
import { FixtureSignInSheet } from './FixtureSignInSheet'
import { useShownPath } from './navigation'
import { registerSheet } from '../../../shell/sheetRegistry'
import { SIGN_IN_SHEET } from '../../../shell/signIn'

// The sign-in sheet as the Account surface will register it.
registerSheet(SIGN_IN_SHEET, FixtureSignInSheet)

// Write inside the real application shell, against the fixture account
// (backend.mjs). The pages route by address, as the app does: /write is
// the desk, /write/<id> the editor, /<user>/<slug> a published article.
// The router moves between them in the page (navigation.ts); links load
// a new page.

function useFixtureBalance() {
  const { isAuthenticated } = useConvexAuth()
  return {
    auth: isAuthenticated ? ('signed-in' as const) : ('signed-out' as const),
    available: null,
    status: 'unavailable' as const,
  }
}

function addressOf(id: string): DraftAddress | null {
  if (id === 'new') return { kind: 'new' }
  if (isDeviceId(id)) return { kind: 'local', localId: id }
  if (isServerId(id)) return { kind: 'account', serverId: id }
  return null
}

function route(pathname: string) {
  const parts = pathname.split('/').filter(Boolean)
  // The sentence the server sends with the page (lib/drafts/deskWorth.ts)
  // for today's terms: a tip opens at $1.
  if (parts[0] === 'write' && parts.length === 1)
    return (
      <DeskBoundary>
        <WriteDesk worth="Write something worth a dollar." />
      </DeskBoundary>
    )
  if (parts[0] === 'write' && parts.length === 2) {
    const address = addressOf(decodeURIComponent(parts[1]!))
    if (!address) return <p>This page is not here.</p>
    return (
      <PushedScreen>
        <NeedsScript />
        <EditorScreen address={address}>
          <EditorPlaceholder />
        </EditorScreen>
      </PushedScreen>
    )
  }
  if (parts.length === 2) return <FixtureArticle path={pathname} />
  // Another surface with the shell's sign-out (You): Write's code has not
  // run on this page when it loads here.
  if (parts[0] === 'you' && parts.length === 1)
    return (
      <main id="content">
        <LiveSignOutViewer>
          <SignOutControl signOut={async () => signInAs(null)} />
        </LiveSignOutViewer>
      </main>
    )
  return <p>This page is not here.</p>
}

function Page() {
  const pathname = useShownPath()
  // A new page for each place, as a navigation gives.
  return <Fragment key={pathname}>{route(pathname)}</Fragment>
}

// `qt_faces=1`: what the root layout writes from system/fonts.ts, with the
// fixture's family names (fixture.css), so the shell upgrades the reading
// faces at a change of page as the app does.
if (document.cookie.split('; ').includes('qt_faces=1'))
  document.documentElement.dataset.readingFaces = JSON.stringify({
    pairs: {
      latin: {
        first: "'Literata Fixture'",
        next: "'Literata Fixture Next'",
        italic: false,
      },
      latinItalic: {
        first: "'Literata Fixture Italic'",
        next: "'Literata Fixture Italic Next'",
        italic: true,
      },
      extended: {
        first: "'Literata Fixture Ext'",
        next: "'Literata Fixture Ext Next'",
        italic: false,
      },
      extendedItalic: {
        first: "'Literata Fixture Ext Italic'",
        next: "'Literata Fixture Ext Italic Next'",
        italic: true,
      },
    },
    lists: {
      '--qt-face-read': ['latin', 'extended', 'Quilltip Read Fallback'],
      '--qt-face-read-italic': [
        'latinItalic',
        'extendedItalic',
        'Quilltip Read Italic Fallback',
      ],
    },
  })

createRoot(document.getElementById('root')!).render(
  <BalanceSourceContext.Provider value={useFixtureBalance}>
    <AppShell
      beside={
        <>
          <SheetHost />
          <ToastRegion />
          <SignOutWatch />
        </>
      }
    >
      <Page />
    </AppShell>
  </BalanceSourceContext.Provider>
)
