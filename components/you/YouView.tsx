'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Avatar } from '@/system/components/Avatar'
import { Button } from '@/system/components/Button'
import { EmptyState } from '@/system/components/EmptyState'
import { Heading } from '@/system/components/Heading'
import { ListRow } from '@/system/components/ListRow'
import { Skeleton } from '@/system/components/Skeleton'
import { TextLink } from '@/system/components/TextLink'
import { showToast } from '@/system/toast'
import { openSignIn } from '@/shell/signIn'
import { sheetStack } from '@/shell/sheetStack'
import { useSignOut } from '@/hooks/auth/useSignOut'
import { useProfile } from '@/hooks/profile/useProfile'
import { SITE_HOST } from '@/lib/profile/profileUrl'
import {
  DELETE_ACCOUNT_SHEET,
  FEEDBACK_SHEET,
  PROFILE_SHEET,
  YOU_PATH,
} from './sheetIds'

/**
 * You: who you are on Quilltip and your account. The profile (photo,
 * name, handle, line) edits in a sheet; Sign out uses the shell's
 * sign-out; Delete account opens a sheet that says what deleting means.
 * Send feedback opens a sheet. Only settings that work are listed.
 */
export function YouView() {
  const view = useProfile()
  const signOut = useSignOut()
  const router = useRouter()
  const [signingOut, setSigningOut] = useState(false)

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
              <Button
                variant="primary"
                href={`/signin?next=${encodeURIComponent(YOU_PATH)}`}
              >
                Sign in
              </Button>
            </span>
          }
        />
      </div>
    )

  const { profile } = view
  const leave = async () => {
    if (signingOut) return
    setSigningOut(true)
    try {
      await signOut()
      router.push('/')
    } catch {
      setSigningOut(false)
      showToast({
        title: 'You are still signed in. Try again.',
        tone: 'failure',
      })
    }
  }

  return (
    <div className="qt-you">
      <div className="qt-you__head">
        <Avatar name={profile.name} src={profile.avatar} size={56} decorative />
        <div className="qt-you__who">
          <p className="qt-you__name">{profile.name}</p>
          <TextLink href={`/${encodeURIComponent(profile.username)}`}>
            {`${SITE_HOST}/${profile.username}`}
          </TextLink>
        </div>
      </div>

      <section className="qt-you__section" aria-labelledby="you-profile">
        <Heading level={2} variant="section" id="you-profile">
          Profile
        </Heading>
        <ListRow
          title="Name, handle and bio"
          subtitle={`${profile.name} · @${profile.username}`}
          onPress={() => sheetStack.open(PROFILE_SHEET)}
        />
      </section>

      <section className="qt-you__section" aria-labelledby="you-help">
        <Heading level={2} variant="section" id="you-help">
          Quilltip
        </Heading>
        <ListRow
          title="Send feedback"
          subtitle="What broke, what confused you, or what you’d like next."
          onPress={() => sheetStack.open(FEEDBACK_SHEET)}
        />
      </section>

      <section className="qt-you__section" aria-labelledby="you-account">
        <Heading level={2} variant="section" id="you-account">
          Account
        </Heading>
        <ListRow
          title={signingOut ? 'Signing out…' : 'Sign out'}
          onPress={() => void leave()}
        />
        <ListRow
          title={<span className="qt-you__danger">Delete account</span>}
          onPress={() => sheetStack.open(DELETE_ACCOUNT_SHEET)}
        />
      </section>
    </div>
  )
}
