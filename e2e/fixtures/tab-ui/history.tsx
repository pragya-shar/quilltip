/**
 * Wallet tip history fixture page (#706, #707, #830): `/history?state=<full|
 * empty|unpublished|limit|loading|error|slow>`. It renders the wallet page's own history subtree,
 * `ActivityBoundary` > `WalletActivity`, as WalletAccountContent does. The
 * real `useTipActivity` and `normalizeTipActivity` run over the stand-in
 * reads in history-runtime.ts.
 */
import { createRoot } from 'react-dom/client'

import '../../../components/account/account.css'
import { ActivityBoundary } from '../../../components/account/ActivityBoundary'
import { WalletActivity } from '../../../components/dashboard/WalletActivity'
import { useAuth } from './history-runtime'

const state = new URLSearchParams(location.search).get('state') ?? 'full'

function Fixture() {
  const { user } = useAuth()
  return (
    // The account pages' own wrappers (AccountSurface), for their styles.
    <div className="account-surface">
      <main id="account-content" className="account-folio">
        <p data-testid="fixture-state">Fixture: tip history, {state}</p>
        <ActivityBoundary resetKey={user._id}>
          <WalletActivity />
        </ActivityBoundary>
      </main>
    </div>
  )
}

// No StrictMode: its second mount would count as a second subscription.
createRoot(document.getElementById('root')!).render(<Fixture />)
