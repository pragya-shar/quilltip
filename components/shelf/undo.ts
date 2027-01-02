import { readingStopped } from '@/hooks/read/clearReading'
import { readingGeneration } from '@/hooks/read/readingPlace'
import { dismissToast, showToast, toastStore } from '@/system/toast'

/**
 * Undo for removing a Shelf row: one toast with Undo, for as long as the
 * toast shows (6 s with an action), by tap or Ctrl or Cmd+Z. The newest
 * removal is the one undone. Undo never exists for money.
 */
let pending: { reading: boolean; toast: number; undo: () => void } | null = null

toastStore.subscribe((items) => {
  if (pending && !items.some((item) => item.id === pending!.toast))
    pending = null
})

export function forgetReadingUndo() {
  if (pending?.reading) {
    const { toast } = pending
    pending = null
    dismissToast(toast)
  }
}

export function offerUndo(input: {
  reading?: boolean
  title: string
  description: string
  undo: () => void
}) {
  if (pending) dismissToast(pending.toast)
  const generation = input.reading ? readingGeneration() : undefined
  const stopped = input.reading ? readingStopped() : null
  const undo = () => {
    pending = null
    if (
      !stopped?.() &&
      (generation === undefined || generation === readingGeneration())
    )
      input.undo()
  }
  const toast = showToast({
    title: input.title,
    description: input.description,
    tone: 'done',
    action: { label: 'Undo', onAction: undo },
  })
  pending = { toast, undo, reading: input.reading === true }
}

/** Ctrl or Cmd+Z: undoes the newest removal while its toast shows. True
 * when it did. Typing in a field keeps the field's own undo. */
export function undoFromKey(event: KeyboardEvent): boolean {
  if (!pending) return false
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey)
    return false
  if (event.key.toLowerCase() !== 'z') return false
  const target = event.target as HTMLElement | null
  if (target?.closest?.('input, textarea, select, [contenteditable="true"]'))
    return false
  const { toast, undo } = pending
  event.preventDefault()
  dismissToast(toast)
  undo()
  return true
}
