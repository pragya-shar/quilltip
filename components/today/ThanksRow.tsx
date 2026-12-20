'use client'

import { useEffect } from 'react'
import { useAccount } from '@/lib/auth/account'
import { AppLink } from '@/system/components/AppLink'
import { Icon } from '@/system/components/Icon'
import { TipIcon } from '@/system/icons'
import type { ThanksSummary } from './thanksNotice'
import { noteThanksSeen } from './thanksSeen'

/**
 * A writer thanked the reader for a tip. A press opens the article. Shown
 * once is seen: the row stays for this visit and does not come back at the
 * next one, so it never holds the one personal row for long. Shown means
 * drawn on a visible page: on a page that is hidden when the row comes (a
 * tab in the background, a restored or prerendered page) it counts from
 * when the page is first visible. The name is
 * the part of the label that shortens; " thanked you" is never cut. In a
 * narrow row the label takes the first line, and the title gives way to
 * "Read more" on the second (today.css).
 */
export function ThanksRow({ thanks }: { thanks: ThanksSummary }) {
  const account = useAccount()
  const { newestAt } = thanks
  useEffect(() => {
    if (typeof account !== 'string') return
    const seen = () => {
      if (document.visibilityState !== 'visible') return false
      noteThanksSeen(account, newestAt)
      return true
    }
    if (seen()) return
    const onVisible = () => {
      if (seen()) document.removeEventListener('visibilitychange', onVisible)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [account, newestAt])
  return (
    <AppLink
      href={thanks.href}
      className="qt-today__row"
      data-row="thanks"
      aria-label={`${thanks.writer} thanked you for your tip on “${thanks.title}”. Read more`}
    >
      <span className="qt-today__thanks-body">
        <Icon icon={TipIcon} size={20} />
        <span className="qt-today__row-stack">
          <span className="qt-today__row-label qt-today__thanks-label">
            <bdi className="qt-today__thanks-name">{thanks.writer}</bdi>
            <span className="qt-today__thanks-verb"> thanked you</span>
          </span>
          <span className="qt-today__row-title">{thanks.title}</span>
        </span>
        <span className="qt-today__row-go">Read more</span>
      </span>
    </AppLink>
  )
}
