import { useEffect, useRef } from 'react'
import { STORY } from './content'
import type { TipMoment } from './useTipMoment'

/** A stand-in for the reader's wallet: another app's screen, drawn plainly so
 * nobody judges it as part of a direction. */
export function WalletStandIn({ tip }: { tip: TipMoment }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const open = tip.phase === 'approving'
  useEffect(() => {
    if (!open) return
    const node = dialog.current
    const wait = setTimeout(() => node?.showModal(), 450)
    return () => {
      clearTimeout(wait)
      node?.close()
    }
  }, [open])
  return (
    <dialog
      ref={dialog}
      className="tm-wallet"
      aria-label="Wallet stand-in"
      onCancel={(event) => {
        event.preventDefault()
        tip.reject()
      }}
    >
      <p className="tm-wallet__tag">Stand-in for your wallet’s own screen</p>
      <p className="tm-wallet__sum">${tip.amount}.00</p>
      <p>To {STORY.writer}, through Quilltip. Stellar testnet.</p>
      <div>
        <button type="button" onClick={tip.reject}>
          Reject
        </button>
        <button type="button" onClick={tip.approve}>
          Approve
        </button>
      </div>
    </dialog>
  )
}
