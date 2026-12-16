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
import { paymentsStore } from '../../../lib/payments/store'
import type { BalanceView } from '../../../lib/payments/types'
import YouRoute from '../../../app/(app)/(signed-in)/you/page'
import * as backend from './backend'

declare global {
  interface Window {
    __you: {
      state: () => backend.YouState
      latency: (ms: number) => void
      failNext: (name: string) => void
      failUpload: () => void
      feedbackSent: (n: number) => void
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
  })
  history.replaceState(null, '', location.pathname)
}
window.__you = {
  state: () => backend.current(),
  latency: (ms) => backend.update((s) => void (s.latencyMs = ms)),
  failNext: (name) => backend.update((s) => void (s.failNext = name)),
  failUpload: () => backend.update((s) => void (s.failUpload = true)),
  feedbackSent: (n) => backend.update((s) => void (s.feedbackThisHour = n)),
}

const useReading = (): BalanceReading =>
  backend.current().user
    ? held
      ? { auth: 'signed-in', available: held, status: 'ready' }
      : { auth: 'signed-in', available: null, status: 'unavailable' }
    : { auth: 'signed-out', available: null, status: 'unavailable' }

createRoot(document.getElementById('root')!).render(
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
)
