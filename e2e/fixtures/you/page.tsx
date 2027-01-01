/**
 * You in the real application shell, rendered in the browser: the route
 * (app/(app)/(signed-in)/you/page.tsx), its sheets and the shell's
 * sign-out watch. The backend, Convex hooks, auth actions, the photo upload,
 * next/link and next/navigation are stand-ins (see server.mjs).
 *
 *   ?seed=signed-in (default) | signed-out | new | passkey | older-backend   a fresh
 *   backend (new: an account as sign-up makes it, with no name and a
 *   made-up handle; passkey: a passkey account; older-backend: no
 *   passkeyAccount field)
 *   ?balance=<cents>[&converted=1]            the balance the shell reads
 *   &holds=practice|own|both                  whose money it is, in the
 *   money layer's store
 *   ?passkeys=<state>                         a passkey account whose passkeys
 *   the server lists (./passkeys.ts); window.__passkeys drives them
 *   window.__you.saveTip(id)                  the reader has a saved first
 *   tip, made in this browser: its note, and the server's word of it
 *   /                                         a stand-in Today, for sign-out
 */
import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../system/fixture.css'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { SignOutWatch } from '../../../shell/SignOutWatch'
import {
  BalanceSourceContext,
  type BalanceReading,
} from '../../../shell/balance'
import { SignOutViewerContext } from '../../../shell/signOut/viewer'
import { paymentsStore } from '../../../lib/payments/store'
import type { BalanceView } from '../../../lib/payments/types'
import { hearSavedTip } from '../../../shell/savedTip'
import { noteSavedTip } from '../../../shell/signOut/savedTipNote'
import YouRoute from '../../../app/(app)/(signed-in)/you/page'
import * as backend from './backend'
import { passkeysFixture } from './passkeys'
import { PasskeysSourceContext } from '../../../components/you/passkeys/source'

declare global {
  interface Window {
    __you: {
      state: () => backend.YouState
      latency: (ms: number) => void
      handleAnswer: (ms: number | null) => void
      failNext: (name: string) => void
      failUpload: () => void
      feedbackSent: (n: number) => void
      saveTip: (id: string) => void
    }
  }
}

const params = new URLSearchParams(location.search)
const seed = params.get('seed')
// ?balance=<cents>[&converted=1]: the shell's reading shows that balance,
// written as the money layer writes it. Without it, no figure is known.
const balanceCents = params.get('balance')
const held =
  balanceCents === null
    ? null
    : {
        cents: Number(balanceCents),
        display: '$' + (Number(balanceCents) / 100).toFixed(2),
        converted: params.get('converted') === '1',
      }
const holdsParam = params.get('holds')
const holds =
  holdsParam === 'practice' || holdsParam === 'own' || holdsParam === 'both'
    ? holdsParam
    : null
// Only the field the delete sheet reads; the rest of a balance is unused here.
if (holds) paymentsStore.set({ balance: { holds } as unknown as BalanceView })
if (seed) {
  backend.reset((s) => {
    if (seed === 'signed-out') s.user = null
    if (seed === 'passkey' && s.user) s.user.passkeyAccount = true
    if (seed === 'older-backend' && s.user) s.user.passkeyAccount = null
    if (seed === 'new' && s.user)
      s.user = { ...s.user, name: '', username: 'q1af2e7b996544ff888a' }
    // As long as a handle may be, with no place of its own to break.
    if (seed === 'long-handle' && s.user) s.user.username = 'w'.repeat(30)
  })
  history.replaceState(null, '', location.pathname)
}
const passkeys = passkeysFixture(
  params.get('passkeys'),
  (summary) =>
    backend.update((s) => {
      if (!s.user) return
      s.user.passkeyAccount = true
      s.user.passkeyBackup = summary
    }),
  params.get('signed-in-with') === 'password',
  Number(params.get('read-after'))
)
window.__you = {
  state: () => backend.current(),
  latency: (ms) => backend.update((s) => void (s.latencyMs = ms)),
  handleAnswer: (ms) => backend.update((s) => void (s.handleMs = ms)),
  failNext: (name) => backend.update((s) => void (s.failNext = name)),
  failUpload: () => backend.update((s) => void (s.failUpload = true)),
  feedbackSent: (n) => backend.update((s) => void (s.feedbackThisHour = n)),
  saveTip: (requestId) => {
    const payload = btoa(JSON.stringify({ sub: 'user-kim|fixture-session' }))
    localStorage.setItem('__convexAuthJWT_fixture', `x.${payload}.y`)
    noteSavedTip(requestId)
    hearSavedTip({
      requestId,
      state: 'saved',
      articleId: 'a1',
      path: '/tomas/the-long-way-home',
      title: 'The long way home',
      writer: 'Tomás Reyes',
      highlight: null,
      amountCents: 100,
      endsAt: Date.now() + 6 * 24 * 3600_000,
      reader: 'user-kim',
      here: true,
    })
  },
}

const useReading = (): BalanceReading =>
  backend.current().user
    ? held
      ? { auth: 'signed-in', available: held, status: 'ready' }
      : { auth: 'signed-in', available: null, status: 'unavailable' }
    : { auth: 'signed-out', available: null, status: 'unavailable' }

// As shell/signOut/liveViewer.tsx: who is signing out.
const viewer = async () => (backend.current().user ? 'user-kim' : null)

createRoot(document.getElementById('root')!).render(
  <SignOutViewerContext.Provider value={viewer}>
    <PasskeysSourceContext.Provider value={passkeys}>
      <BalanceSourceContext.Provider value={useReading}>
        <AppShell
          beside={
            <>
              <SheetHost />
              <ToastRegion />
              <SignOutWatch />
            </>
          }
        >
          {location.pathname === '/you' ? (
            <YouRoute />
          ) : (
            <main>
              <h1>Today</h1>
            </main>
          )}
        </AppShell>
      </BalanceSourceContext.Provider>
    </PasskeysSourceContext.Provider>
  </SignOutViewerContext.Provider>
)
