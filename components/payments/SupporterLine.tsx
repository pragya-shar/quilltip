import './supporter.css'
import { supporterWords, SUPPORTERS_COUNTED } from '@/lib/payments/supporter'

/**
 * "You're supporter 12 of this article.", the same in both receipts. Its
 * space is held from the start by the longest sentences it can say, undrawn
 * and unread in the same cell (supporter.css), so the number moves nothing
 * under it when it answers, at any width and text size. It is said then: a
 * status region, empty until it does.
 */
export function SupporterLine({ number }: { number: number | null }) {
  return (
    <div
      className="qt-supporter"
      data-first={supporterWords(1)}
      data-last={supporterWords(SUPPORTERS_COUNTED)}
    >
      <p role="status">{supporterWords(number)}</p>
    </div>
  )
}
