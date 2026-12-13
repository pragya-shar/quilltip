/** How long a tap on Follow waits for the server before it goes back. */
export const FOLLOW_ANSWER_MS = 8000

/** The server's code for a refusal (`convex/follows.ts`), or null. */
function refusalCode(error: unknown): string | null {
  const data = (error as { data?: unknown } | null)?.data
  const code = (data as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : null
}

/** What the reader is told when a tap on Follow or Following did not hold. */
export function followRefusal(
  on: boolean,
  writer: string,
  error?: unknown
): string {
  switch (refusalCode(error)) {
    case 'FOLLOW_LIMIT':
      return `Not following ${writer}. You already follow 200 writers, the most you can.`
    case 'NOT_SIGNED_IN':
      return on
        ? `Not following ${writer}. Sign in again, then try once more.`
        : `You still follow ${writer}. Sign in again, then try once more.`
    case 'WRITER_NOT_FOUND':
      return 'This writer is no longer on Quilltip.'
    default:
      return on
        ? `Not following ${writer}. Try again.`
        : `You still follow ${writer}. Try again.`
  }
}
