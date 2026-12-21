/**
 * Moves of the reading page that bring a chosen line into view
 * (components/read/LineEngine.tsx), counted. The dock's page hold for focus
 * (shell/dockMeasure.ts) leaves the page alone from such a move until the
 * page is still again: a scroll event, then two frames with none, also when
 * that event comes while the hold waits after a focus. A move is counted only
 * when it takes the page a pixel or more, so a scroll event follows every
 * counted move and the hold comes back after it.
 */
let lineMoves = 0

/** The page starts to move to bring the chosen line into view. */
export function lineMoveStarts() {
  lineMoves++
}

/** How many such moves have started. */
export const lineMovesStarted = () => lineMoves
