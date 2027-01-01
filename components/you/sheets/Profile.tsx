'use client'

import type { SheetBodyProps } from '@/shell/sheets/types'
import { useKeptAnswer } from '@/shell/sheets/useKeptAnswer'
import { useProfile } from '@/hooks/profile/useProfile'
import { ProfileForm } from '../ProfileForm'

/** The profile sheet: photo, name, handle and one line. */
export default function ProfileSheet({ close }: SheetBodyProps) {
  const live = useProfile()
  const view = useKeptAnswer(live, live.status !== 'loading')
  if (view.status !== 'ready')
    return <p className="qt-you__plain">Your profile is loading.</p>
  return <ProfileForm saved={view.saved} shown={view.profile} close={close} />
}
