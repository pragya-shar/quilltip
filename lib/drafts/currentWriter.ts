/**
 * The writer signed in on this page, as Write last saw it, for code that
 * runs without React (the sign-out warning). Set by `useWriterAuth`.
 */
let writer: string | null = null

export function setCurrentWriter(userId: string | null) {
  writer = userId
}

export function currentWriter(): string | null {
  return writer
}
