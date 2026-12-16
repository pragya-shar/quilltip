import { STORY } from './content'
import type { TipMoment } from './useTipMoment'

/** The one live region: each phase is said once. */
export function SaidAloud({ tip }: { tip: TipMoment }) {
  const words =
    tip.phase === 'approving'
      ? 'Approve in your wallet.'
      : tip.phase === 'sending'
        ? tip.still
          ? 'Still sending. You can keep reading.'
          : `Sending ${tip.amount} dollars.`
        : tip.phase === 'sent'
          ? `Sent. You tipped ${STORY.firstName} ${tip.amount} dollars.`
          : tip.phase === 'failed'
            ? (tip.failure?.reason ?? '')
            : ''
  return (
    <p className="qt-visually-hidden" role="status">
      {words}
    </p>
  )
}
