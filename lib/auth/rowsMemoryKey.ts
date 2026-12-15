/** What Today remembers of one account's row, for its next visit
 * (components/today/rowsMemory.ts). Here, so a sign-in and a sign-out can
 * clear it without Today's code. */
export const ROWS_MEMORY_KEY = 'quilltip:today-rows:v1'

/** The next person on this browser gets no place held for the last one. */
export function forgetRowsMemory() {
  try {
    localStorage.removeItem(ROWS_MEMORY_KEY)
  } catch {
    // Storage blocked: nothing is kept.
  }
}
