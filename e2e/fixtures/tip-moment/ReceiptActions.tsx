import { useState } from 'react'
import { Button } from '../../../system/components/Button'
import { DoneIcon, ShareIcon } from '../../../system/icons'
import { PasskeyOffer } from './PasskeyOffer'
import type { Payer } from './model'

/** Share leads: the line came from a share. Saving is second, and only for a
 * reader with no account. */
export function ReceiptActions({ payer }: { payer: Payer }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="tm-actions">
      <Button
        variant="primary"
        block
        icon={copied ? DoneIcon : ShareIcon}
        onClick={() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        }}
      >
        {copied ? 'Link copied' : 'Share this line'}
      </Button>
      {payer === 'balance' ? null : <PasskeyOffer />}
    </div>
  )
}
