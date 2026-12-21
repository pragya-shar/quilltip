/**
 * Moves of the reading page that bring a chosen line into view
 * (components/read/LineEngine.tsx), counted. The dock's page hold for focus
 * (shell/dockMeasure.ts) leaves the page alone from such a move until the
 * page is still again: the line stays above the bar.
 */
let lineMoves = 0

/** The page starts to move to bring the chosen line into view. */
export function lineMoveStarts() {
  lineMoves++
}

/** How many such moves have started. */
export const lineMovesStarted = () => lineMoves
