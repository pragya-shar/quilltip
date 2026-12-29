// Consent for optional product analytics, stored only in this browser.
// Nothing is recorded, and no identifier exists, until a visitor allows it.

import { disableVitalsForPageLoad } from './pageState'

export type AnalyticsConsent = 'granted' | 'denied'

const CONSENT_KEY = 'quilltip.analytics-consent'
const ID_KEY = 'quilltip.analytics-id'
// Kept only in a browser where one of our own test accounts signed in.
const TEST_KEY = 'quilltip.analytics-test-browser'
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

/**
 * Our own checks are not readers: a browser driven by automation, and one
 * where a test account has signed in, count as a refusal.
 */
function isOurOwnCheck(): boolean {
  if (typeof navigator === 'undefined') return false
  if (navigator.webdriver) return true
  try {
    return window.localStorage.getItem(TEST_KEY) === '1'
  } catch {
    return false
  }
}

/** A test account is signed in: this browser is refused from now on, also
 * after sign-out, and its identifier goes. */
export function refuseTestBrowser() {
  clearPermission()
  try {
    window.localStorage.setItem(TEST_KEY, '1')
  } catch {
    // No room for the mark: without a permission nothing is counted.
  }
  disableVitalsForPageLoad()
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT))
}

/**
 * Takes a stored permission and the identifier away; a stored refusal stays.
 * Always before a refusal is saved: a full storage refuses a new value but
 * never a removal, and the removal makes the room.
 */
function clearPermission() {
  try {
    if (window.localStorage.getItem(CONSENT_KEY) === 'granted')
      window.localStorage.removeItem(CONSENT_KEY)
  } catch {
    // Storage blocked: no permission can be read from it either.
  }
  clearAnalyticsId()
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
  if (browserOptsOut() || isOurOwnCheck()) {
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
 * current window. Returns false when browser storage blocks saving; a refusal
 * that cannot be saved still takes an earlier permission away.
 */
export function writeConsent(value: AnalyticsConsent): boolean {
  const effective: AnalyticsConsent =
    browserOptsOut() || isOurOwnCheck() ? 'denied' : value
  if (effective === 'denied') {
    disableVitalsForPageLoad()
    clearPermission()
  }
  let saved = false
  try {
    window.localStorage.setItem(CONSENT_KEY, effective)
    saved = true
  } catch {
    // Storage blocked or full: nothing can be saved or sent.
  }
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: effective }))
  return saved
}

/**
 * Calls `listener` whenever the choice may have changed: here, in another tab
 * of this browser, or while this page was hidden or put aside (a sleeping page
 * may miss the other tab's message). The listener reads the choice again.
 */
export function onConsentChange(listener: () => void): () => void {
  const onStorage = ({ key }: StorageEvent) => {
    if (key === null || key === CONSENT_KEY || key === TEST_KEY) listener()
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') listener()
  }
  window.addEventListener(CONSENT_EVENT, listener)
  window.addEventListener('storage', onStorage)
  window.addEventListener('pageshow', listener)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    window.removeEventListener(CONSENT_EVENT, listener)
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('pageshow', listener)
    document.removeEventListener('visibilitychange', onVisible)
  }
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
