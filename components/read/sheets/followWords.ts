import { isolated } from '@/lib/text/isolate'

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
  const name = isolated(writer)
  switch (refusalCode(error)) {
    case 'FOLLOW_LIMIT':
      return `Not following ${name}. You already follow 200 writers, the most you can.`
    case 'NOT_SIGNED_IN':
      return on
        ? `Not following ${name}. Sign in again, then try once more.`
        : `You still follow ${name}. Sign in again, then try once more.`
    case 'WRITER_NOT_FOUND':
      return 'This writer is no longer on Quilltip.'
    default:
      return on
        ? `Not following ${name}. Try again.`
        : `You still follow ${name}. Try again.`
  }
}
