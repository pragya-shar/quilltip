'use client'

import { PaymentNotice } from '@/components/payments'
import type { NftPanel } from '@/lib/nft/v2-flow'
import { NFT_COPY } from '@/lib/copy/nft-v2'
import { MintAreaView } from './MintAreaView'
import { Figures } from './Figures'

export function ProgressView({
  panel,
  busy,
  onMint,
  onCheckAgain,
}: {
  panel: Extract<NftPanel, { kind: 'progress' }>
  busy: boolean
  onMint: () => void
  onCheckAgain: () => void
}) {
  const { progress, reached, mint } = panel
  return (
    <div className="nft-v2-body">
      {/* Below the threshold the kit's notice states the figures (spec 5.10). */}
      {progress && !progress.reached ? (
        <PaymentNotice
          kind="nft-threshold"
          tipped={progress.total}
          threshold={progress.threshold}
        />
      ) : null}
      {progress ? <Figures figures={progress} line={progress.reached} /> : null}
      {/* Readers get no figures, only whether the threshold is reached. */}
      {!progress && reached === false ? (
        <>
          <p className="nft-muted">{NFT_COPY.belowReader}</p>
          <p className="nft-v2-note">{NFT_COPY.directTipsOnly}</p>
        </>
      ) : null}
      {reached && mint.kind === 'none' ? (
        <p className="nft-muted">{NFT_COPY.reachedReader}</p>
      ) : null}
      {!busy ? (
        <MintAreaView mint={mint} onMint={onMint} onCheckAgain={onCheckAgain} />
      ) : null}
    </div>
  )
}
