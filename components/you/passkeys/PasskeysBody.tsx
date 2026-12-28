import { Skeleton } from '@/system/components/Skeleton'
import { PasskeysFlow } from './PasskeysFlow'
import type { PasskeysSource } from './source'
import { HOME } from './words'

export function PasskeysBody({ source }: { source: PasskeysSource }) {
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
