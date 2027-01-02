import {
  READING_PLACE_KEY,
  finishSignOutClear,
} from '@/hooks/read/clearReading'

/** Tries while the sign-in is still stored: no more, whatever other tabs do. */
const ROOM_TRIES = 10

/**
 * Where the browser's store is full, the clear at the press of a sign-out can
 * find no room to tell the other tabs (`hooks/read/clearReading.ts`), and an
 * old article there stores its place once there is room again.
 *
 * So this clears and tells once more at once, then as another tab gives up
 * room or stores a place, and as this page goes. Only while the session that
 * is being signed out is still the one that is `stored`: past that, the places
 * can be a newer reader's. Another tab can end that session too, so this hears
 * of it until `stop`, also past the last of its tries. `gone` is one more try,
 * in the task in which that session went. Where the other tabs know already,
 * nothing is listened for and the store is not asked.
 */
export function tellOtherTabs(stored: () => string | null) {
  const leaving = stored()
  const same = () => leaving !== null && stored() === leaving
  const target = typeof window === 'undefined' ? null : window
  const listening = new AbortController()
  let tries = 0
  let owed = !finishSignOutClear() && same()
  const stop = () => {
    owed = false
    listening.abort()
  }
  const again = () => {
    if (!same()) stop()
    else if (tries < ROOM_TRIES) {
      tries++
      if (finishSignOutClear()) stop()
    }
  }
  const onStorage = ({ key, oldValue, newValue }: StorageEvent) => {
    const freed = newValue === null || newValue.length < (oldValue?.length ?? 0)
    if (freed || key === READING_PLACE_KEY) again()
  }
  if (owed) {
    const { signal } = listening
    target?.addEventListener('storage', onStorage, { signal })
    target?.addEventListener('pagehide', again, { signal })
  }
  return {
    gone() {
      if (!owed || stored() !== null) return
      finishSignOutClear()
      stop()
    },
    stop,
  }
}
