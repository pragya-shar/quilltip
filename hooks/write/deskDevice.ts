'use client'

/**
 * Everything the desk needs from this device (the device store, the
 * housekeeping, sending waiting drafts, the account port), as one module
 * loaded on demand. The desk renders its default export through
 * `next/dynamic`, so the server names this module's files in the page and
 * the browser fetches them with the rest of the page, instead of after
 * hydration; nothing here runs before the desk asks for it.
 */
export { writeStore } from '@/lib/drafts/openStore'
export {
  claimBackups,
  deviceRecords,
  openDraftIds,
  pruneRecords,
} from '@/lib/drafts/maintenance'
export { DraftSession, sendWaitingDrafts } from '@/lib/drafts/session'
export { clearEmergency, safeLocalStorage } from '@/lib/drafts/deviceStore'
export { makeAccountPort, makeRowReader } from './accountPort'

/** Draws nothing: rendered by the desk only so its files load with the page. */
export default function DeskDeviceCode() {
  return null
}
