'use client'

import '../passkeys/passkeys.css'
import { useContext } from 'react'
import { LivePasskeys } from '../passkeys/LivePasskeys'
import { PasskeysBody } from '../passkeys/PasskeysBody'
import { PasskeysSourceContext } from '../passkeys/source'

/** The account's passkeys: a backup added on this device, a lost one
 * removed, and a removal that is not finished. */
export default function PasskeysSheet() {
  const given = useContext(PasskeysSourceContext)
  return given ? <PasskeysBody source={given} /> : <LivePasskeys />
}
