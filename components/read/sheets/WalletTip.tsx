'use client'

import '../../pocket/money/addMoney.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useConvex } from 'convex/react'
import { PassageMark } from '@/system/components/PassageMark'
import { Prose } from '@/system/components/Prose'
import type { SheetBodyProps } from '@/shell/sheets/types'
import { walletTipRun, type WalletTipPhase } from '@/lib/walletTip/flow'
import type { WalletTipServices } from '@/lib/walletTip/services'
import { readPending } from '@/lib/walletTip/pending'
import { TESTNET, amountLine } from '@/lib/walletTip/words'
import { loadWalletTipServices } from '../walletTipLoader'
import type { WalletTipProps } from '../walletTip'
import { WalletTipBody } from './WalletTipBody'

type Loaded =
  | { status: 'loading' }
  | { status: 'ready'; services: WalletTipServices }
  | { status: 'failed' }

/**
 * Tip from wallet: one press on the tip bar opened this sheet. With a
 * wallet already connected the wallet is asked at once; otherwise the
 * reader chooses one and the wallet is asked after it connects. It says
 * Sending until the server has verified the payment on Stellar testnet,
 * then Sent. While this browser has a wallet tip open, the sheet shows
 * that tip instead of starting another. A lazily loaded sheet body
 * (shell/sheets/read.ts): the wallet kit and the Stellar client load with
 * it.
 */
export default function WalletTip({
  props,
  close,
}: SheetBodyProps<WalletTipProps>) {
  const convex = useConvex()
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading' })
  const [phase, setPhase] = useState<WalletTipPhase>({ phase: 'loading' })
  const run = useRef<ReturnType<typeof walletTipRun> | null>(null)
  // The tip this sheet shows: this browser's open one, or this press's.
  const [shown] = useState(() => {
    const open = readPending()
    return open && open.submissionId
      ? { line: open.line, amountCents: open.amountCents }
      : { line: props.line, amountCents: props.amountCents }
  })

  useEffect(() => {
    let alive = true
    loadWalletTipServices(convex)
      .then((services) => alive && setLoaded({ status: 'ready', services }))
      .catch(() => alive && setLoaded({ status: 'failed' }))
    return () => {
      alive = false
    }
  }, [convex])

  useEffect(() => {
    if (loaded.status !== 'ready') return
    const current = walletTipRun(
      loaded.services,
      {
        articleId: props.articleId,
        articleSlug: props.articleSlug,
        amountCents: props.amountCents,
        line: props.line,
        payee: props.payee,
      },
      setPhase
    )
    run.current = current
    void current.start()
    return () => current.stop()
    // One run per opening of the sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded.status])

  const load = useCallback(
    () =>
      loaded.status === 'ready'
        ? loaded.services.wallets()
        : Promise.resolve([]),
    [loaded]
  )

  if (loaded.status === 'failed')
    return (
      <div className="qt-add" data-wallet-tip="unloaded">
        <p className="qt-add__body">
          Tipping from a wallet did not load. Check your connection, then try
          again. Nothing was sent.
        </p>
        <p className="qt-add__foot">{TESTNET}</p>
      </div>
    )

  const amount = amountLine(
    shown.amountCents === props.amountCents
      ? props.amountDisplay
      : `$${(shown.amountCents / 100).toFixed(2)}`,
    null
  )

  return (
    <div className="qt-add" data-wallet-tip={phase.phase}>
      {shown.line ? (
        <Prose variant="line" className="qt-wallet-tip__line">
          <p>
            <PassageMark state="chosen">{shown.line.text}</PassageMark>
          </p>
        </Prose>
      ) : null}
      <p className="qt-add__lead">
        {amount} to {props.writerName}
      </p>
      <div className="qt-add__content" role="status" aria-live="polite">
        <WalletTipBody
          phase={phase}
          writerName={props.writerName}
          load={load}
          onChoose={(row) => void run.current?.choose(row)}
          withoutWallet={props.withoutWallet ?? null}
          shown={{
            articleId: props.articleId,
            amountCents: shown.amountCents,
            line: shown.line,
          }}
          close={close}
        />
      </div>
      <p className="qt-add__foot">{TESTNET}</p>
    </div>
  )
}
