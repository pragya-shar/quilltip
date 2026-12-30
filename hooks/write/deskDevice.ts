'use client'

import { useEffect } from 'react'
import { writeStore } from '@/lib/drafts/openStore'
import {
  claimBackups,
  deviceRecords,
  openDraftIds,
  pruneRecords,
  removeDeleted,
} from '@/lib/drafts/maintenance'
import { addChosen } from '@/lib/drafts/addChosen'
import { DraftSession, sendWaitingDrafts } from '@/lib/drafts/session'
import { safeLocalStorage } from '@/lib/drafts/deviceStore'
import { makeAccountPort, makeRowReader } from './accountPort'

/**
 * Everything the desk needs from this device (the device store, the
 * housekeeping, sending waiting drafts, the account port), loaded on
 * demand through one import only: the desk renders this module's component
 * through `next/dynamic`, so the server names its files in the page and the
 * browser fetches them with the rest of the page instead of after
 * hydration. The component hands these functions to the desk; nothing here
 * runs before the desk asks for it.
 */
export const deskDevice = {
  addChosen,
  writeStore,
  claimBackups,
  deviceRecords,
  openDraftIds,
  pruneRecords,
  removeDeleted,
  DraftSession,
  sendWaitingDrafts,
  safeLocalStorage,
  makeAccountPort,
  makeRowReader,
}
export type DeskDevice = typeof deskDevice

/** Draws nothing: gives the desk this device's side once it has loaded. */
export default function DeskDeviceCode({
  onReady,
}: {
  onReady: (device: DeskDevice) => void
}) {
  useEffect(() => onReady(deskDevice), [onReady])
  return null
}
