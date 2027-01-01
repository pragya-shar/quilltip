import { useState } from 'react'
import { useConvex } from 'convex/react'
import { StepError } from '../../../lib/addMoney/services'
import { createLiveServices } from '../../../lib/addMoney/live/services'
import { createLiveWalletTipServices } from '../../../lib/walletTip/live'
import { ARTICLE, AUTHOR } from './runtime'

/**
 * Every wallet on this page is emulated, so a green run proves nothing about a
 * real wallet: each one still has to be tried by hand.
 *
 * The two things a wallet signs for Quilltip, each by its live service: a tip
 * paid from the wallet (lib/walletTip/live.ts) and the proof that the wallet
 * is the reader's (`link`, lib/addMoney/live/services.ts). They ask the wallet
 * that "Connect Wallet" connected. The line under them says how it ended.
 */
export function SigningButtons() {
  const convex = useConvex()
  const [said, setSaid] = useState('')

  const pay = async () => {
    const services = createLiveWalletTipServices(convex)
    const address = await services.connection()
    if (!address) return setSaid('no wallet')
    setSaid('preparing')
    const result = await services.pay({
      request: {
        articleId: ARTICLE.id,
        articleSlug: ARTICLE.slug,
        amountCents: 100,
        line: null,
        payee: AUTHOR,
        reader: null,
      },
      requestId: services.newRequestId(),
      observerKey: services.newObserverKey(),
      address,
      onPrepared: () => {},
      onSigning: () => setSaid('asking the wallet'),
      onSent: () => setSaid('sent'),
    })
    setSaid(result.kind === 'not-sent' ? result.message : result.kind)
  }

  const prove = async () => {
    setSaid('asking the wallet')
    try {
      setSaid(`proved ${await createLiveServices(convex).link()}`)
    } catch (error) {
      setSaid(error instanceof StepError ? error.failure.kind : String(error))
    }
  }

  return (
    <>
      <p>Emulated wallets. This page proves nothing about a real one.</p>
      <button type="button" onClick={() => void pay()}>
        Sign a payment
      </button>{' '}
      <button type="button" onClick={() => void prove()}>
        Sign a proof
      </button>
      <p role="status">{said}</p>
    </>
  )
}
