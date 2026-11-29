/**
 * Deleting drafts from the desk, with a short Undo. A draft leaves the
 * list at once and can be brought back for `undoMs`; then it goes (the
 * account deletes it first, and only then this device's copies). From the
 * moment the deletion starts, Undo is no longer offered: it could not keep
 * its promise. No React here; `hooks/write/useDrafts` binds it to the desk.
 */
import type { Timers } from './session'

export type DeletePhase = 'undo' | 'going'

export type Deleting<T> = { item: T; phase: DeletePhase }

const realTimers: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) =>
    clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export class DeleteQueue<T extends { key: string }> {
  private readonly entries = new Map<
    string,
    { item: T; phase: DeletePhase; timer: unknown }
  >()
  private readonly timers: Timers

  constructor(
    private readonly options: {
      undoMs: number
      /** Deletes for good; the draft returns to the list once it settles
       * (gone on success, back on failure). */
      finish: (item: T) => Promise<void>
      onChange: () => void
      timers?: Timers
    }
  ) {
    this.timers = options.timers ?? realTimers
  }

  /** Takes the draft off the list; it goes after the Undo window. */
  remove(item: T) {
    if (this.entries.has(item.key)) return
    const timer = this.timers.setTimeout(
      () => void this.start(item.key),
      this.options.undoMs
    )
    this.entries.set(item.key, { item, phase: 'undo', timer })
    this.options.onChange()
  }

  /** Brings the draft back, while it can be. True when it is back. */
  undo(key: string): boolean {
    const entry = this.entries.get(key)
    if (!entry || entry.phase !== 'undo') return false
    this.timers.clearTimeout(entry.timer)
    this.entries.delete(key)
    this.options.onChange()
    return true
  }

  /** The drafts being deleted, in the order they were. */
  list(): Deleting<T>[] {
    return [...this.entries.values()].map(({ item, phase }) => ({
      item,
      phase,
    }))
  }

  has(key: string): boolean {
    return this.entries.has(key)
  }

  /** Leaving the desk: drafts still in their Undo window go now, as
   * promised. */
  flush() {
    for (const [key, entry] of this.entries)
      if (entry.phase === 'undo') {
        this.timers.clearTimeout(entry.timer)
        void this.start(key)
      }
  }

  private async start(key: string) {
    const entry = this.entries.get(key)
    if (!entry || entry.phase !== 'undo') return
    entry.phase = 'going'
    this.options.onChange()
    try {
      await this.options.finish(entry.item)
    } finally {
      this.entries.delete(key)
      this.options.onChange()
    }
  }
}
