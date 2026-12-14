import './supporter.css'
import { supporterWords } from '@/lib/payments/supporter'

/**
 * "You're supporter 12 of this article.", the same in both receipts. Its
 * space is held from the start, so the number moves nothing under it when it
 * answers, and it is said then: a status region, empty until it does.
 */
export function SupporterLine({ number }: { number: number | null }) {
  return (
    <div className="qt-supporter">
      <p role="status">{supporterWords(number)}</p>
    </div>
  )
}
