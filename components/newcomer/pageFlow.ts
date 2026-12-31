import { FIRST_TIP_SHEET } from '@/shell/firstTip'
import { pageLoad } from '@/lib/payments/pageLoad'
import { paymentsStore } from '@/lib/payments/store'
import { signedInHere } from '@/lib/passkey/signedInHere'
import { sheetStack } from '@/shell/sheetStack'
import { isSigningOut } from '@/shell/signOut/state'
import { SELF_CLOSE_HOLD_MS, holdPresses } from '@/system/pressGuard'
import { firstTipTitle } from './title'
import { createFlow, type Flow } from './flow'
import type { NewcomerServices } from './services'
import { tabLock } from './tabLock'
import { watchPresses } from './watchPresses'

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
    // Kept by the browser and shown again ("Back"): what was under way ended
    // as the page was put away. Its sheets go once the page is back, as a
    // reload leaves none; the place under them is not touched before then.
    let over: ReturnType<Flow['leave']> = null
    const left = () => {
      over = flow?.leave() ?? over
      if (pageLoad.away() || !over) return
      if (over === 'sheet') sheetStack.closeAll()
      else sheetStack.close(FIRST_TIP_SHEET)
      over = null
    }
    const stay = pageLoad.subscribe(left)
    window.addEventListener('pagehide', release)
    window.addEventListener('storage', changed)
    const unwatch = watchPresses((from) => flow?.pressBegan(from))
    unhide = () => {
      stay()
      unwatch()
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
          byItself: true,
        })
      },
      close: (byItself) => {
        // The next Enter was meant for the sheet, and lands on the bar's
        // button that takes its place.
        if (byItself) holdPresses(SELF_CLOSE_HOLD_MS, { keyboard: true })
        sheetStack.close(FIRST_TIP_SHEET)
      },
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
