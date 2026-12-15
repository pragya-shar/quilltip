import { thankerName } from '@/lib/payments/thanks'

/**
 * "Tomás thanked you", on a tip the reader sent: the writer's first name by
 * the rule every tip's words use (a name over 20 letters, or none, reads
 * "The writer"). The stored name is isolated from the words around it.
 */
export function ThankedYou({ writerName }: { writerName: string | null }) {
  return (
    <span>
      <bdi>{thankerName(writerName)}</bdi> thanked you
    </span>
  )
}
