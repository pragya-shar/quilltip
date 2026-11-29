/**
 * Wallet tip history fixture page (#706, #707): `/history?state=<full|empty|
 * loading|error>`. It renders the wallet page's own history subtree,
 * `ActivityBoundary` > `WalletActivity`, as WalletAccountContent does. The
 * real `useTipActivity` and `normalizeTipActivity` run over the stand-in
 * reads in history-runtime.ts.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '../../../components/account/account.css'
import { ActivityBoundary } from '../../../components/account/ActivityBoundary'
import { WalletActivity } from '../../../components/dashboard/WalletActivity'

const state = new URLSearchParams(location.search).get('state') ?? 'full'

function Fixture() {
  return (
    // The account pages' own wrappers (AccountSurface), for their styles.
    <div className="account-surface">
      <main id="account-content" className="account-folio">
        <p data-testid="fixture-state">Fixture: tip history, {state}</p>
        <ActivityBoundary resetKey="qa-user">
          <WalletActivity />
        </ActivityBoundary>
      </main>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>
)
