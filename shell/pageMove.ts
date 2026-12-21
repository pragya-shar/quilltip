/**
 * Moves of the reading page that bring a chosen line into view
 * (components/read/LineEngine.tsx), counted. The dock's page hold for focus
 * (shell/dockMeasure.ts) leaves the page alone from such a move until two
 * frames pass with no scroll event, also when the move made none (the page
 * was at its place already): the line stays above the bar.
 */
let lineMoves = 0
const listeners = new Set<() => void>()

/** The page starts to move to bring the chosen line into view. */
export function lineMoveStarts() {
  lineMoves++
  for (const listener of listeners) listener()
}

/** How many such moves have started. */
export const lineMovesStarted = () => lineMoves

/** Calls `listener` when such a move starts; returns the way to stop. */
export function onLineMoveStart(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
