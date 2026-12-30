// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'

// Separate module instances, one localStorage. A second tab has already
// reloaded when this page or a fresh one finishes the late cleanup.
it.each(['after reload', 'while leaving'])(
  'a retiring article alone stops across a late cleanup %s',
  async (when) => {
    localStorage.clear()
    const leaving = await import('@/hooks/read/clearReading')
    const earlier = leaving.readingStopped()
    leaving.clearReadingPlaces('sign-out')
    const stoppedAt = localStorage.getItem('quilltip:reading-sign-out:v1')
    expect(stoppedAt).toBeTruthy()
    vi.resetModules()
    const other = (await import('@/hooks/read/clearReading')).readingStopped()
    vi.resetModules()
    const here = (await import('@/hooks/read/clearReading')).readingStopped()
    const shell = await import('@/shell/signOut/read')
    const state = await import('@/shell/signOut/state')
    state.setSigningOut(when === 'while leaving')
    try {
      await shell.cleanups
        .find((c) => c.name === 'reading places')!
        .run({ unfinished: [] })
      expect(earlier()).toBe(true)
      expect(other()).toBe(false)
      expect(here()).toBe(when === 'while leaving')
      expect(localStorage.getItem('quilltip:reading-sign-out:v1')).toBe(
        stoppedAt
      )
    } finally {
      state.setSigningOut(false)
      vi.resetModules()
    }
  }
)
