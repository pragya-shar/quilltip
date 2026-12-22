'use client'

import './addMoney.css'
import './claim.css'
import { useState } from 'react'
import type { EarningsView } from '@/lib/pocket/types'
import { ClaimFlow } from './ClaimFlow'
import type { Here } from './AwayBody'
import { useClaimServices } from './claimServices'

/** The wallet's withdrawal, with its services loaded with the sheet. */
export function ClaimSheet({
  address,
  who,
  linked,
  earnings,
  allowed,
  close,
}: {
  address: string
  who: Here
  linked: () => string | null | undefined
  earnings: EarningsView
  allowed: () => boolean | undefined
  close: () => void
}) {
  const loaded = useClaimServices()
  // Said once: the flow does not say it again when it starts.
  const [loadingSaid] = useState(() => loaded.status === 'loading')
  if (loaded.status === 'failed')
    return (
      <p className="qt-add__body" role="alert">
        Withdrawing with your wallet did not load. Check your connection, then
        try again. Your earnings stay here.
      </p>
    )
  if (loaded.status === 'loading')
    return (
      <p className="qt-add__body qt-add__status" role="status">
        Checking your earnings.
      </p>
    )
  return (
    <ClaimFlow
      services={loaded.services}
      address={address}
      who={who}
      linked={linked}
      earnings={earnings}
      allowed={allowed}
      close={close}
      loadingSaid={loadingSaid}
    />
  )
}
