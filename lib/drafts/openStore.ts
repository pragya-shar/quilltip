/**
 * The device store for this page, opened once and shared by the desk and
 * the editor, with the earlier editor's backup moved in on first use.
 * Browser only; imported after first paint.
 */
import {
  openDeviceStore,
  safeLocalStorage,
  type DeviceStore,
} from './deviceStore'
import { migrateLegacyBackup } from './legacyBackup'

let opening: Promise<DeviceStore> | null = null
let migrated = false

export function deviceStore(): Promise<DeviceStore> {
  opening ??= openDeviceStore()
  return opening
}

/** Opens the store and, once per page, moves the old backup into it as a
 * draft of whoever is signed in (or of this browser). */
export async function writeStore(ownerId: string | null): Promise<DeviceStore> {
  const store = await deviceStore()
  if (!migrated) {
    migrated = true
    await migrateLegacyBackup(store, safeLocalStorage(), ownerId)
  }
  return store
}
