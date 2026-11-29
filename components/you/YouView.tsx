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
 * Said to every signed-in person, under Account. True in every
 * configuration the contract allows: a withdrawal and every tip from money
 * the reader adds need the reader's own key. Practice money is narrower: a
 * grantor's key alone can register a key that spends the gift, so the
 * sentence names money you add, not the whole balance.
 */
export const ONLY_YOU =
  'Only you can approve tips and withdrawals from money you add.'
/** Added for a passkey account only; still true once a backup exists. */
export const NO_BACKUP =
  'If you lose every passkey and have no backup, this balance cannot be recovered.'

/**
 * You: who you are on Quilltip and your account. The profile (photo,
 * name, handle, line) edits in a sheet; Sign out is the shell's control
 * (it says first what sign-out would strand, then runs the cleanups);
 * Delete account opens a sheet that says what deleting means; under it,
 * one sentence on money (ONLY_YOU, and NO_BACKUP for a passkey
 * account). Send feedback, last, opens a sheet. Only settings that work
 * are listed.
 *
 * A new account has no name and a handle Quilltip made up: until the
 * person chooses, the page says "Your account" and asks them to choose,
 * instead of showing the made-up handle as their name.
 */
export function YouView() {
  const view = useProfile()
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
        <p className="qt-you__plain qt-you__money">
          {view.passkeyAccount ? `${ONLY_YOU} ${NO_BACKUP}` : ONLY_YOU}
        </p>
      </section>

      <ListRow
        title="Send feedback"
        subtitle="What broke, what confused you, or what you’d like next."
        onPress={() => sheetStack.open(FEEDBACK_SHEET)}
      />
    </div>
  )
}
