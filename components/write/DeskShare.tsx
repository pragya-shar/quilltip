'use client'

import {
  useMyPasskeyAccount,
  usePasskeyTipsClosed,
  useWriterPasskeyAvailability,
} from '@/hooks/write/passkeyTips'
import { usePasskeySupported } from '@/hooks/auth/usePasskeySupported'
import { deskSaysShare } from '@/lib/drafts/tipsRow'
import { WRITER_SHARE } from '@/lib/drafts/writerShare'

/**
 * The empty desk's share sentence. The share is a promise about money:
 * said only where this person can turn tips on, by the Publish sheet's own
 * rule (`deskSaysShare`). Loaded after the page, so the passkey tips code
 * stays out of the desk's first load; until then nothing is said.
 */
export default function DeskShare({ signedOut }: { signedOut: boolean }) {
  const passkeysHere = usePasskeySupported()
  const passkey = useMyPasskeyAccount()
  const availability = useWriterPasskeyAvailability()
  const passkeyClosed = usePasskeyTipsClosed()
  const share = deskSaysShare({
    signedOut,
    passkeysHere,
    passkey: passkey.stage,
    availability,
    passkeyClosed,
  })
  return share ? <>{` You keep ${WRITER_SHARE} of every tip.`}</> : null
}
