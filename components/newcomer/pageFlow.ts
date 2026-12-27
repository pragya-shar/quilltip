import { FIRST_TIP_SHEET } from '@/shell/firstTip'
import { canSaveSignInStorage } from '@/lib/auth/storageProbe'
import { paymentsStore } from '@/lib/payments/store'
import { signedInHere } from '@/lib/passkey/signedInHere'
import { sheetStack } from '@/shell/sheetStack'
import { isSigningOut } from '@/shell/signOut/state'
import { firstTipTitle } from './title'
import { createFlow, type Flow } from './flow'
import type { NewcomerServices } from './services'
import { tabLock } from './tabLock'

let flow: Flow | null = null
let flowServices: NewcomerServices | null = null
let unhide: (() => void) | null = null

function storage(): Storage | null {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

/** The page's one first-tip flow, on these services. */
export function pageFlow(services: NewcomerServices): Flow {
  if (flow && flowServices === services) return flow
  flowServices = services
  const lock = tabLock(storage())
  // A page that goes away (a reload, a closed tab) frees the lock at once,
  // so the next page is never told "another tab".
  unhide?.()
  unhide = null
  try {
    const release = () => lock.release()
    // A session signed out in another tab: its refusal is let go at once,
    // in the first-tip sheet or the wallet help, whichever shows it.
    const changed = () => flow?.sessionChanged()
    window.addEventListener('pagehide', release)
    window.addEventListener('storage', changed)
    unhide = () => {
      window.removeEventListener('pagehide', release)
      window.removeEventListener('storage', changed)
    }
  } catch {
    // No window: nothing to release on.
  }
  flow = createFlow({
    services,
    lock,
    ui: {
      open: (intent) => {
        sheetStack.open(FIRST_TIP_SHEET, {
          intent,
          title: firstTipTitle(intent),
        })
      },
      close: () => sheetStack.close(FIRST_TIP_SHEET),
      shown: () =>
        sheetStack
          .get()
          .find((entry) => entry.id === FIRST_TIP_SHEET && entry.open)?.key ??
        null,
    },
    sessionUser: () => {
      paymentsStore.readSession()
      return paymentsStore.get().session?.split('|')[0] ?? null
    },
    signedIn: signedInHere,
    signingOut: () => isSigningOut(storage()),
    canSaveStorage: () => canSaveSignInStorage(),
    mark: (name) => {
      try {
        performance.mark(name)
      } catch {
        // Timing marks are a nicety.
      }
    },
  })
  return flow
}

/** Forget the page's flow (sign-out, and tests). */
export function resetPageFlow() {
  unhide?.()
  unhide = null
  // Stopped, not only forgotten: its run, timers and lock end now.
  flow?.stop()
  flow = null
  flowServices = null
}
