'use client'

import { useAccount } from '@/lib/auth/account'
import { AppLink } from '@/system/components/AppLink'
import { Icon } from '@/system/components/Icon'
import { TipIcon } from '@/system/icons'
import type { ThanksSummary } from './thanksNotice'
import { noteThanksSeen } from './thanksSeen'

/** A writer thanked the reader for a tip. A press opens the article and
 * the thanks is seen on this device. */
export function ThanksRow({ thanks }: { thanks: ThanksSummary }) {
  const account = useAccount()
  const seen = () => {
    if (typeof account === 'string') noteThanksSeen(account, thanks.newestAt)
  }
  return (
    <AppLink
      href={thanks.href}
      className="qt-today__row"
      data-row="thanks"
      aria-label={`${thanks.writer} thanked you for your tip on “${thanks.title}”. Read more`}
      onClick={seen}
    >
      <Icon icon={TipIcon} size={20} />
      <span className="qt-today__row-stack">
        <span className="qt-today__row-label">
          <bdi>{thanks.writer}</bdi> thanked you
        </span>
        <span className="qt-today__row-title">{thanks.title}</span>
      </span>
      <span className="qt-today__row-go">Read more</span>
    </AppLink>
  )
}
