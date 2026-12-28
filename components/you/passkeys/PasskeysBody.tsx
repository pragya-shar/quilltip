import { useState } from 'react'
import { useSettlingPresses } from '@/hooks/addMoney/useSettlingPresses'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { Skeleton } from '@/system/components/Skeleton'
import { PasskeysFlow } from './PasskeysFlow'
import { SignOutFirst, type SignOutStands } from './SignOutFirst'
import type { PasskeysRead, PasskeysSource } from './source'
import { HOME } from './words'

/** The server still answers this session. */
const lives = ({ status }: PasskeysRead) =>
  status === 'ready' || status === 'no-passkey-used'
const same = (a: PasskeysRead, b: PasskeysRead) =>
  a.status === 'ready' && b.status === 'ready'
    ? a.reader === b.reader && a.mine === b.mine
    : a.status === b.status

export function PasskeysBody({ source }: { source: PasskeysSource }) {
  const live = source.usePasskeys()
  // A screen with "Sign out" has nothing else to press. From the press on it
  // stays as it is, whatever the server says meanwhile, and its control says
  // how the sign-out goes. After that a session that is here still is read
  // again, and one that gives no answer any more keeps the control.
  const [control, setControl] = useState<SignOutStands>('none')
  const [last, setLast] = useState(live)
  const pressed = control === 'under-way'
  if (!pressed && lives(live) && !same(last, live)) setLast(live)
  const read = pressed || (control === 'here' && !lives(live)) ? last : live
  const supported = usePasskeySupported()
  // The second press of a double press on the row that opened this can land on
  // "Sign out", which comes by itself once the read is done.
  const body = useSettlingPresses<HTMLDivElement>(
    read.status,
    undefined,
    read.status === 'loading'
  )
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
  const signOutFirst = <SignOutFirst source={source} onStands={setControl} />
  if (read.status === 'no-passkey-used')
    return (
      <div className="qt-passkeys" ref={body}>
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
