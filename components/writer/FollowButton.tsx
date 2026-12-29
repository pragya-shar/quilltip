'use client'

import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'
import type { Id } from '@/convex/_generated/dataModel'
import { useFollow } from '@/components/read/sheets/useFollow'
import { useResumedIntentWithOrigin } from '@/hooks/auth/useResumedIntent'
import { followIntent } from '@/lib/auth/intent'
import { openSignIn, signInHref } from '@/shell/signIn'
import { Button } from '@/system/components/Button'
import { AddIcon, DoneIcon } from '@/system/icons'

type Props = {
  account: string | null
  writerId: Id<'users'>
  name: string
}

/**
 * The button of `WriterFollow`. Signed out, it asks the person to sign in
 * over the page, then follows: that is what they asked for, it is seen by
 * them alone and one tap undoes it.
 */
export function FollowButton({ account, writerId, name }: Props) {
  const { known, following, said, follow } = useFollow(account, writerId, name)
  const router = useRouter()
  const resumed = useResumedIntentWithOrigin('follow', account)
  const followed = useRef(false)
  useEffect(() => {
    if (
      !account ||
      !resumed ||
      resumed.intent.writerId !== writerId ||
      resumed.account !== account ||
      followed.current
    )
      return
    followed.current = true
    void follow(true, {
      forAccount: resumed.account,
      quietOnWrongAccount: true,
    })
    // Once for the sign-in that followed the press.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, resumed, writerId])

  const press = () => {
    if (account) return void follow(!following)
    const path = window.location.pathname
    if (!openSignIn(followIntent({ path, writerId, writer: name })))
      router.push(signInHref(path))
  }

  // Not known yet, or not read: nothing true to show. The place stays.
  if (account && !known && said === null) return null
  return (
    <>
      <Button
        className="qt-writer__follow"
        icon={following ? DoneIcon : AddIcon}
        aria-label={
          following ? `Following ${name}. Stop following` : `Follow ${name}`
        }
        onClick={press}
      >
        <span data-off={following ? '' : undefined}>Follow</span>
        <span data-off={following ? undefined : ''}>Following</span>
      </Button>
      <span role="status" className="qt-visually-hidden">
        {said === null
          ? null
          : said
            ? `You follow ${name}.`
            : `You stopped following ${name}.`}
      </span>
    </>
  )
}
