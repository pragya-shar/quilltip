import { FIRST_TIP_SHEET } from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import { showToast } from '@/system/toast'
import { createFlow, type Flow } from './flow'
import type { NewcomerServices } from './services'
import { tabLock } from './tabLock'

let flow: Flow | null = null
let flowServices: NewcomerServices | null = null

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
  flow = createFlow({
    services,
    lock: tabLock(storage()),
    ui: {
      open: (intent) => {
        sheetStack.open(FIRST_TIP_SHEET, { intent })
      },
      close: () => sheetStack.close(FIRST_TIP_SHEET),
      toast: ({ title, body }) => {
        showToast(body ? { title, description: body } : { title })
      },
    },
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

/** For tests: forget the page's flow. */
export function resetPageFlow() {
  flow = null
  flowServices = null
}
