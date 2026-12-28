import {
  isSigningOut,
  safely,
  SIGNED_IN_MARKER,
  type MarkerStorage,
} from './state'

// Set when the server ends a session and clears the stored token, before the
// page retires or reloads into `settleSignedOut`.
export function markRetirement(storage: MarkerStorage) {
  if (!isSigningOut())
    safely(() => storage.setItem(SIGNED_IN_MARKER, 'retired'))
}

export function retirementPending(storage: MarkerStorage) {
  try {
    return storage.getItem(SIGNED_IN_MARKER) === 'retired'
  } catch {
    return false
  }
}
