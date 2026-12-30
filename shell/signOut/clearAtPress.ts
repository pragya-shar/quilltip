import {
  clearReadingPlaces,
  clearReturnTop,
  clearVisits,
} from '@/hooks/read/clearReading'
import { TIP_ACCEPTED_ATTR, forgetTipAcceptedHere } from '../prePaint'

/**
 * Browser-wide reading places and marks that belong to no single account and
 * must leave synchronously at the confirmed sign-out press (or when a
 * server-ended session retires, or before a new sign-in takes over an unsettled
 * signed-out browser). Runs before any `await` so another account signing in
 * meanwhile neither inherits them nor has its own newer places cleared later.
 * Never touches the kept sign-in intent. When signing in on an article,
 * the sheet closes without a reload. Only that page can continue to save.
 */
export function clearBrowserReadingAtSignOut(
  storage: Pick<Storage, 'removeItem'> | null = null,
  { continuing = false }: { continuing?: boolean } = {}
): void {
  clearReadingPlaces(continuing ? 'continue' : 'sign-out')
  clearVisits()
  clearReturnTop()
  let target = storage
  if (!target) {
    try {
      target = typeof localStorage !== 'undefined' ? localStorage : null
    } catch {
      target = null
    }
  }
  if (target) forgetTipAcceptedHere(target)
  if (typeof document !== 'undefined')
    document.documentElement.removeAttribute(TIP_ACCEPTED_ATTR)
}
