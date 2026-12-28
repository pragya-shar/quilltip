'use client'

import '../passkeys/passkeys.css'
import { Skeleton } from '@/system/components/Skeleton'
import { PasskeysFlow } from '../passkeys/PasskeysFlow'
import { usePasskeysSource } from '../passkeys/source'
import { HOME } from '../passkeys/words'

/** The account's passkeys: a backup added on this device, a lost one
 * removed, and a removal that is not finished. */
export default function PasskeysSheet() {
  const source = usePasskeysSource()
  const read = source.usePasskeys()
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
  return <PasskeysFlow key={read.reader} mine={read.mine} source={source} />
}
