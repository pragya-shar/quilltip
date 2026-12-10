/**
 * The device store for this page, opened once and shared by the desk and
 * the editor, with the earlier editor's backup moved in on first use.
 * Browser only; imported after first paint.
 */
import {
  openDeviceStoreFirst,
  safeLocalStorage,
  type DeviceStore,
} from './deviceStore'
import { migrateLegacyBackup } from './legacyBackup'

let opening: ReturnType<typeof openDeviceStoreFirst> | null = null
let migrating: Promise<DeviceStore> | null = null

function opened() {
  opening ??= openDeviceStoreFirst()
  return opening
}

export async function deviceStore(): Promise<DeviceStore> {
  const { store, recovered } = await opened()
  await recovered
  return store
}

/** Opens the store and, once per page, moves the old backup into it as a
 * draft of this browser (no account until the writer adds it). */
export function writeStore(): Promise<DeviceStore> {
  migrating ??= (async () => {
    const store = await deviceStore()
    // A failed move leaves the old backup where it was, to be read again.
    await migrateLegacyBackup(store, safeLocalStorage()).catch(() => null)
    return store
  })()
  return migrating
}

/**
 * The store as soon as it is open, for a new draft, which reads nothing
 * stored. Moving the emergency copy and the old backup in goes on behind
 * it: another page of this browser may hold the store for a while (one in
 * the back-forward cache), and the writer starts meanwhile.
 */
export async function newDraftStore(): Promise<DeviceStore> {
  const { store } = await opened()
  writeStore().catch(() => {})
  return store
}
