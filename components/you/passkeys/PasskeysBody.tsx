import { useState } from 'react'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { Skeleton } from '@/system/components/Skeleton'
import { PasskeysFlow } from './PasskeysFlow'
import { SignOutFirst } from './SignOutFirst'
import type { PasskeysRead, PasskeysSource } from './source'
import { HOME } from './words'

export function PasskeysBody({ source }: { source: PasskeysSource }) {
  const live = source.usePasskeys()
  // The session can end before the sign-out here is done, and nothing more is
  // read then: what was drawn stays, with the control that says how it goes.
  const [leaving, setLeaving] = useState<PasskeysRead | null>(null)
  const read = leaving ?? live
  const supported = usePasskeySupported()
  if (read.status === 'loading')
    return (
      <div className="qt-passkeys" aria-busy="true" aria-label="Loading">
        <Skeleton shape="block" height="4rem" />
        <Skeleton shape="block" height="3rem" />
      </div>
    )
  if (read.status === 'unread')
    return (
      <div className="qt-passkeys">
        <p>{HOME.unread}</p>
      </div>
    )
  const signOutFirst = (
    <SignOutFirst source={source} onLeave={() => setLeaving(read)} />
  )
  if (read.status === 'no-passkey-used')
    return (
      <div className="qt-passkeys">
        <p>
          {HOME.noPasskeyUsed} {supported ? HOME.signOutFirst : HOME.cannotUse}
        </p>
        {supported ? signOutFirst : null}
      </div>
    )
  return (
    <PasskeysFlow
      key={read.reader}
      mine={read.mine}
      source={source}
      signOutFirst={signOutFirst}
    />
  )
}
