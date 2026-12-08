'use client'

import { useRouter } from 'next/navigation'
import { useAuthActions } from '@convex-dev/auth/react'
import { Avatar } from '@/system/components/Avatar'
import { Icon } from '@/system/components/Icon'
import { YouIcon } from '@/system/icons'
import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { Heading } from '@/system/components/Heading'
import { ListRow } from '@/system/components/ListRow'
import { Skeleton } from '@/system/components/Skeleton'
import { TextLink } from '@/system/components/TextLink'
import { ARTICLE_LINK_PREFETCH } from '@/lib/articles/linkPrefetch'
import { openSignIn, signInHref } from '@/shell/signIn'
import { sheetStack } from '@/shell/sheetStack'
import { SignOutControl } from '@/shell/signOut/SignOutControl'
import { useProfile } from '@/hooks/profile/useProfile'
import { useBalanceReading } from '@/shell/balance'
import type { MoneyValue } from '@/system/money/figure'
import { clearIntent } from '@/lib/auth/intent'
import { isGeneratedHandle } from '@/lib/profile/handleRules'
import { SITE_HOST } from '@/lib/profile/profileUrl'
import {
  DELETE_ACCOUNT_SHEET,
  FEEDBACK_SHEET,
  PROFILE_SHEET,
  YOU_PATH,
} from './sheetIds'

/**
 * Said under Account to an account that is not a passkey account (a wallet
 * or an email account). It holds only money its reader added: a grant of
 * practice money is refused to it on the server (PRACTICE_NOT_PASSKEY,
 * pinned by "serves a passkey account only" in
 * scripts/chain/practice-store.test.ts). Change that rule and this
 * sentence must change with it. "Send", not "approve": quick tips are not
 * approved one by one.
 */
export const ONLY_YOU = 'Only you can send tips or withdraw from your balance.'
/** Said to a passkey account instead of ONLY_YOU (its balance holds
 * practice money granted by Quilltip); still true once a backup exists.
 * The page shows no balance of its own, so the sentence names it: the
 * amount once the shell's reading has it, else "your balance". */
export const noBackup = (balance: MoneyValue | null) =>
  `If you lose every passkey and have no backup, your ${
    balance ? `${balance.display} ` : ''
  }balance cannot be recovered.`

/**
 * You: who you are on Quilltip and your account. The profile (photo,
 * name, handle, line) edits in a sheet; Sign out is the shell's control
 * (it says first what sign-out would strand, then runs the cleanups);
 * Delete account opens a sheet that says what deleting means; under it,
 * one sentence on money (ONLY_YOU, or noBackup for a passkey
 * account). Send feedback, last, opens a sheet. Only settings that work
 * are listed.
 *
 * A new account has no name and a handle Quilltip made up: until the
 * person chooses, the page says "Your account" and asks them to choose,
 * instead of showing the made-up handle as their name.
 */
export function YouView() {
  const view = useProfile()
  const reading = useBalanceReading()
  const { signOut } = useAuthActions()
  const router = useRouter()

  if (view.status === 'loading')
    return (
      <div className="qt-you" aria-busy="true">
        <div className="qt-you__head">
          <Skeleton shape="circle" height="56px" />
          <Skeleton shape="line" width="12rem" />
        </div>
        <Skeleton shape="block" height="4rem" />
        <Skeleton shape="block" height="8rem" />
      </div>
    )

  if (view.status === 'signed-out')
    return (
      <div className="qt-you">
        <EmptyState
          title="Sign in to see your account."
          action={
            <span
              onClickCapture={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey) return
                if (openSignIn()) event.preventDefault()
              }}
            >
              <Button variant="primary" href={signInHref(YOU_PATH)}>
                Sign in
              </Button>
            </span>
          }
        />
      </div>
    )

  const { profile } = view
  const chosen = !isGeneratedHandle(profile.username)
  const named = chosen || profile.name !== profile.username
  const signOutHere = async () => {
    // Nothing the person was about to do waits for the next person.
    clearIntent()
    await signOut()
  }

  return (
    <div className="qt-you">
      <div className="qt-you__head">
        {named || profile.avatar ? (
          <Avatar
            name={named ? profile.name : ''}
            src={profile.avatar}
            size={56}
            decorative
          />
        ) : (
          // No name yet: a neutral mark, no letter.
          <span className="qt-avatar" data-size="56" aria-hidden="true">
            <Icon icon={YouIcon} size={28} />
          </span>
        )}
        <div className="qt-you__who">
          <p className="qt-you__name">
            {named ? profile.name : 'Your account'}
          </p>
          {/* A writer link does not prefetch (#630). */}
          {chosen ? (
            <TextLink
              href={`/${encodeURIComponent(profile.username)}`}
              prefetch={ARTICLE_LINK_PREFETCH}
            >
              {`${SITE_HOST}/${profile.username}`}
            </TextLink>
          ) : null}
        </div>
      </div>

      <section className="qt-you__section" aria-labelledby="you-profile">
        <Heading level={2} variant="section" id="you-profile">
          Profile
        </Heading>
        {chosen ? (
          <ListRow
            title="Name, handle and line"
            subtitle={`${profile.name} · @${profile.username}`}
            onPress={() => sheetStack.open(PROFILE_SHEET)}
          />
        ) : (
          <ListRow
            title="Choose your name and handle"
            subtitle="Your handle is the link to your page."
            onPress={() => sheetStack.open(PROFILE_SHEET)}
          />
        )}
      </section>

      {/* Quilltip never recovers money: an email restores the profile
          only. A passkey account is told that losing every passkey loses
          the balance; the row to add a backup passkey arrives with that
          ceremony. */}
      <section className="qt-you__section" aria-labelledby="you-account">
        <Heading level={2} variant="section" id="you-account">
          Account
        </Heading>
        <div className="qt-you__sign-out">
          <SignOutControl
            signOut={signOutHere}
            onSignedOut={() => router.push('/')}
          />
        </div>
        <ListRow
          title={<span className="qt-you__danger">Delete account</span>}
          onPress={() => sheetStack.open(DELETE_ACCOUNT_SHEET)}
        />
        {/* Only when the backend says which kind of account this is: a
            sentence for the wrong kind would promise what is not true. */}
        {view.passkeyAccount === null ? null : (
          <p className="qt-you__plain qt-you__money">
            {view.passkeyAccount
              ? noBackup(reading.status === 'ready' ? reading.available : null)
              : ONLY_YOU}
          </p>
        )}
      </section>

      {/* No subtitle: the sheet it opens asks the question, and a hint
          here was cut at 375 px. */}
      <ListRow
        title="Send feedback"
        onPress={() => sheetStack.open(FEEDBACK_SHEET)}
      />
    </div>
  )
}
