import { useEffect, useState } from 'react'
import { AppShell } from '../../../shell/AppShell'
import {
  BalanceSourceContext,
  type BalanceReading,
} from '../../../shell/balance'
import { SheetHost } from '../../../shell/SheetHost'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { TodayView } from '../../../components/today/TodayView'
import { paymentsStore } from '../../../lib/payments/store'
import { PocketSourceContext } from '../../../lib/pocket/source'
import { pocketSource } from './pocketSource'
import { todayData, type FixtureState } from './state'

/** The pair the server answered for, and the token's own. */
const SESSION = 'reader1|session1'

/**
 * Today in the real application shell, rendered on the server and hydrated
 * in the browser, as Next.js does. The session answers after `delay`, as
 * the payments shell and engine leave the store; the rows' queries answer as
 * `convex-react.ts` says; everything stored is the browser's real storage.
 */
export function FixtureApp({ state }: { state: FixtureState }) {
  // The spec waits for this, so it reads the hydrated page.
  useEffect(() => {
    document.documentElement.setAttribute('data-fixture-hydrated', '')
  }, [])
  useEffect(() => {
    if (state.auth === 'loading') return
    // No deployment, so no session token: the store reads the pair from here.
    paymentsStore.readSession = () => {}
    const timer = setTimeout(
      () =>
        paymentsStore.set(
          state.auth === 'signed-in'
            ? {
                auth: 'signed-in',
                engine: 'ready',
                owner: SESSION,
                session: SESSION,
              }
            : { auth: 'signed-out', session: null }
        ),
      state.delay
    )
    return () => clearTimeout(timer)
  }, [state.auth, state.delay])
  // An arrival from inside the app: Today is added after hydration.
  const [arrived, setArrived] = useState(state.arrive === 'load')
  useEffect(() => {
    if (arrived) return
    if (state.stale)
      document.documentElement.setAttribute('data-today-fit', state.stale)
    setArrived(true)
  }, [arrived, state.stale])
  const balance: BalanceReading =
    state.auth === 'signed-in'
      ? {
          auth: 'signed-in',
          available: { cents: 1840, display: '$18.40' },
          status: 'ready',
        }
      : { auth: 'signed-out', available: null, status: 'unavailable' }
  return (
    <BalanceSourceContext.Provider value={() => balance}>
      <PocketSourceContext.Provider value={pocketSource}>
        <AppShell
          beside={
            <>
              <SheetHost />
              <ToastRegion />
            </>
          }
        >
          {arrived ? <TodayView data={todayData(state)} /> : null}
        </AppShell>
      </PocketSourceContext.Provider>
    </BalanceSourceContext.Provider>
  )
}
