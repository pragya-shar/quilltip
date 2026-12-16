/** How long the editor or the desk waits for this device's drafts before
 * the screen says why they have not come. A store that answers gives them
 * within a second; one held by another page of this browser (one kept in
 * the back-forward cache) may not answer until that page runs again. */
export const OPEN_SLOW_MS = 5_000
