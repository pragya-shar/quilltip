/**
 * The older tab screens' live key guards: Web Locks, and the reservation
 * shared with Add money (`lib/addMoney/keyReservation.ts`).
 */
import { crossTabLocksSupported } from '@/lib/browser/crossTabLock'
import { browserReservationDeps } from '@/lib/addMoney/keyReservation'
import type { TabServices } from './types'

export const liveKeyGuards: Pick<
  TabServices,
  'locksSupported' | 'reservations'
> = {
  locksSupported: crossTabLocksSupported,
  reservations: browserReservationDeps,
}
