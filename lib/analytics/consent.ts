// Consent for optional product analytics, stored only in this browser.
// Nothing is recorded, and no identifier exists, until a visitor allows it.

import { disableVitalsForPageLoad } from './pageState'

export type AnalyticsConsent = 'granted' | 'denied'

const CONSENT_KEY = 'quilltip.analytics-consent'
const ID_KEY = 'quilltip.analytics-id'
export const CONSENT_EVENT = 'quilltip:analytics-consent'

/** Do Not Track or Global Privacy Control count as a refusal. */
export function browserOptsOut(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & {
    globalPrivacyControl?: boolean
    msDoNotTrack?: string
  }
  const win =
    typeof window !== 'undefined'
      ? (window as Window & { doNotTrack?: string })
      : undefined
  return (
    nav.doNotTrack === '1' ||
    nav.doNotTrack === 'yes' ||
    nav.msDoNotTrack === '1' ||
    win?.doNotTrack === '1' ||
    nav.globalPrivacyControl === true
  )
}

/** Removes any stored analytics identifier from this browser. */
export function clearAnalyticsId() {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(ID_KEY)
  } catch {
    // Storage blocked: nothing to clear.
  }
}

export function readConsent(): AnalyticsConsent | null {
  if (browserOptsOut()) {
    clearAnalyticsId()
    disableVitalsForPageLoad()
    return 'denied'
  }
  try {
    const value = window.localStorage.getItem(CONSENT_KEY)
    if (value === 'denied') {
      clearAnalyticsId()
      disableVitalsForPageLoad()
    }
    return value === 'granted' || value === 'denied' ? value : null
  } catch {
    return null
  }
}

/**
 * Saves the visitor's analytics choice in localStorage and notifies the
 * current window. Returns false when browser storage blocks saving.
 */
export function writeConsent(value: AnalyticsConsent): boolean {
  const effective: AnalyticsConsent = browserOptsOut() ? 'denied' : value
  if (effective === 'denied') disableVitalsForPageLoad()
  let saved = false
  try {
    window.localStorage.setItem(CONSENT_KEY, effective)
    if (effective === 'denied') window.localStorage.removeItem(ID_KEY)
    saved = true
  } catch {
    // Storage blocked: nothing can be saved or sent.
  }
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: effective }))
  return saved
}

/** Random, per-browser id created only after consent. */
export function analyticsId(): string | null {
  if (readConsent() !== 'granted') return null
  try {
    let id = window.localStorage.getItem(ID_KEY)
    if (!id) {
      id = crypto.randomUUID()
      window.localStorage.setItem(ID_KEY, id)
    }
    return id
  } catch {
    return null
  }
}
