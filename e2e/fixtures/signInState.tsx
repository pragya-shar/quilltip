import { useLayoutEffect, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { PrivateView, type Visibility } from '../../lib/auth/privateView'

declare global {
  interface Window {
    /** What this page knows of its reader's sign-in from now on. It is in the
     * document when this returns, and not drawn by the browser yet. */
    __signIn: (view: Visibility) => void
  }
}

/** A fixture page whose sign-in can be checked again or end while it is open
 * (components/providers/AuthSessionProvider.tsx does this in the app). */
export function SignInState({ children }: { children: ReactNode }) {
  const [view, setView] = useState<Visibility>('current')
  useLayoutEffect(() => {
    window.__signIn = (next) => flushSync(() => setView(next))
  }, [])
  return <PrivateView.Provider value={view}>{children}</PrivateView.Provider>
}
