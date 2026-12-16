import { useEffect } from 'react'

export function useScreenWakeLock(open: boolean) {
  useEffect(() => {
    const wakeLock = navigator.wakeLock
    if (!open || !wakeLock) return
    let current: WakeLockSentinel | undefined
    let generation = 0

    const release = () => {
      generation++
      const lock = current
      current = undefined
      void lock?.release().catch(() => {})
    }
    const sync = async () => {
      if (document.visibilityState !== 'visible') return release()
      if (current && !current.released) return
      const request = ++generation
      try {
        const lock = await wakeLock.request('screen')
        if (request === generation) current = lock
        else await lock.release()
      } catch {
        // Sharing the address still works when the screen cannot stay awake.
      }
    }

    void sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      release()
    }
  }, [open])
}
