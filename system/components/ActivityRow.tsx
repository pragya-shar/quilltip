import { AppLink as Link } from './AppLink'
import type { ReactNode } from 'react'
import { cx } from '../cx'
import { FailIcon, PendingIcon } from '../icons'
import type { MoneyValue } from '../money/figure'
import { Icon } from './Icon'
import { MoneyFigure } from './MoneyFigure'

export type ActivityStatus = 'sending' | 'pending' | 'done' | 'failed'

type ActivityRowBase = {
  /** An Avatar, or a round glyph for money added or withdrawn. */
  lead: ReactNode
  /** Who: "Tomás Reyes", "A reader", "AI reader", "Added money". */
  name: string
  /** The whole row's name for its link or button, when `name` alone does
   * not say enough: "A reader, plus 98 cents, open receipt". Start with the
   * visible name, so a voice command that says it still works. Without it,
   * the link or button is named by `name`. A row with neither `href` nor
   * `onPress` has no control to name. */
  label?: string
  /** What: the passage or the article title, quoted in the serif. */
  about?: string
  /** Left out for a tip waiting for the reader's balance: such a row
   * states no amount and no time. */
  amount?: MoneyValue
  /** in: money received (marker-ink, "+"). out: money sent ("−"). */
  direction: 'in' | 'out'
  status: ActivityStatus
  /** "Just now", "9:38", "Yesterday". Formatted by the surface. */
  time?: string
  /** Overrides the status words. Defaults follow the copy deck. */
  statusText?: string
  /** A second fact under the name, apart from the time: "from a $2 tip",
   * "A reader". With `detailIcon: 'pending'` it carries the clock. */
  detail?: ReactNode
  detailIcon?: 'pending'
  /** Marks a row that arrived this session. */
  isNew?: boolean
  /** One action beside the amount, such as Thank. Never inside the row's
   * own link or button. */
  action?: ReactNode
  className?: string
}

/**
 * A row navigates (`href`: a page) or acts (`onPress`: a receipt sheet), or
 * neither; never both. The whole row is the target, with the same states
 * and keyboard behaviour either way.
 */
export type ActivityRowProps = ActivityRowBase &
  (
    | { href: string; onPress?: never }
    | { onPress: () => void; href?: never }
    | { href?: never; onPress?: never }
  )

const STATUS_TEXT: Record<ActivityStatus, string> = {
  sending: 'Sending',
  pending: 'On its way',
  done: '',
  // No promise about money here: a row is a failure the server recorded,
  // and the surface that knows says what it cost (a confirmed refusal: "You
  // were not charged").
  failed: 'Did not go through.',
}

/**
 * A money movement in a list. The amount is the money layer's figure; a
 * failed one is grey with no sign and counts in no total. Pending says "On
 * its way" with a clock, never in lime and never in red.
 */
export function ActivityRow({
  lead,
  name,
  label,
  about,
  amount,
  direction,
  status,
  time,
  statusText,
  detail,
  detailIcon,
  isNew,
  href,
  onPress,
  action,
  className,
}: ActivityRowProps) {
  const failed = status === 'failed'
  const words = statusText ?? STATUS_TEXT[status]
  const title =
    href !== undefined ? (
      <Link className="qt-activity__link" href={href} aria-label={label}>
        {name}
      </Link>
    ) : onPress ? (
      <button
        type="button"
        className="qt-activity__link"
        aria-label={label}
        onClick={onPress}
      >
        {name}
      </button>
    ) : (
      name
    )
  return (
    <div className={cx('qt-activity', className)} data-status={status}>
      <span className="qt-activity__lead">{lead}</span>
      <span className="qt-activity__main">
        <span className="qt-activity__name">
          {title}
          {isNew ? <span className="qt-activity__new">New</span> : null}
        </span>
        {detail ? (
          <span className="qt-activity__detail">
            {detailIcon === 'pending' ? (
              <Icon icon={PendingIcon} size={16} />
            ) : null}
            {detail}
          </span>
        ) : null}
        {about ? <span className="qt-activity__about">{about}</span> : null}
        {words ? (
          <span className="qt-activity__status">
            {status === 'pending' || status === 'sending' ? (
              <Icon icon={PendingIcon} size={16} />
            ) : failed ? (
              <Icon icon={FailIcon} size={16} />
            ) : null}
            {words}
          </span>
        ) : null}
      </span>
      <span className="qt-activity__end">
        {amount ? (
          <MoneyFigure
            value={amount}
            size="s"
            tone={failed ? 'muted' : direction === 'in' ? 'in' : 'default'}
            sign={failed ? undefined : direction === 'in' ? '+' : '−'}
          />
        ) : null}
        {time ? <span className="qt-activity__time">{time}</span> : null}
        {action ? <span className="qt-activity__action">{action}</span> : null}
      </span>
    </div>
  )
}
