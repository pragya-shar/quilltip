import { FIRST_TIP_SHEET, THIS_PHONE_SHEET } from '@/shell/firstTip'
import { sheetStack } from '@/shell/sheetStack'
import { showToast } from '@/system/toast'
import { createFlow, type Flow } from './flow'
import { createPhoneFlow, type PhoneFlow } from './phoneFlow'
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

let phone: PhoneFlow | null = null
let phoneServices: NewcomerServices | null = null
let phoneProps: unknown = null

/** The page's one flow for "Tip from this phone" and renewal. */
export function pagePhoneFlow(services: NewcomerServices): PhoneFlow {
  if (phone && phoneServices === services) return phone
  phoneServices = services
  phone = createPhoneFlow({
    services,
    ui: {
      open: () => {
        sheetStack.open(THIS_PHONE_SHEET, phoneProps)
      },
      close: () => sheetStack.close(THIS_PHONE_SHEET),
    },
    mark: (name) => {
      try {
        performance.mark(name)
      } catch {
        // Timing marks are a nicety.
      }
    },
  })
  return phone
}

/** The props the sheet was last opened with, to open it again. */
export function rememberPhoneProps(props: unknown) {
  phoneProps = props
}

/** For tests: forget the page's flow. */
export function resetPageFlow() {
  flow = null
  flowServices = null
  phone = null
  phoneServices = null
}
