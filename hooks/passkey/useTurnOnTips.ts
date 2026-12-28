'use client'

/**
 * Turning tips on with the writer's passkey, for the tips block after
 * publish (`lib/passkey/turnOnTips.ts` holds the rules).
 *
 * A mount asks for nothing: no request, no ledger reading, and none of the
 * check, the hash or the signer loads. The writer's first press (`retry`,
 * "Turn on tips") loads them, starts the page's own ledger reading and
 * prepares the request; later presses prepare again. `run` is the second
 * press, from the tap itself: it awaits nothing before the system sheet
 * opens. Until every part of the wiring is present the state is 'idle' and
 * `wired` is false; a part that does not load gives 'unavailable', and a
 * press loads it again.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PasskeyChain } from '@/lib/passkey/approve'
import type { LedgerClock } from '@/lib/passkey/ledgerClock'
import type {
  TipsArticle,
  TurnOnTips,
  TurnOnTipsServer,
  TurnOnTipsState,
} from '@/lib/passkey/turnOnTips'

export type TurnOnTipsWiring = {
  /** The writer's deployed passkey account and its passkey, verified. */
  account: {
    address: string
    credentialId: string
    publicKey: string
    ruleId?: number
  } | null
  /** From the build. */
  chain: (PasskeyChain & { coreContractId: string }) | null
  /** The build's Stellar RPC URL, for the page's own ledger reading. */
  rpcUrl: string | null
  server: TurnOnTipsServer | null
  /** The network confirmed this article's registration. */
  registered: boolean
}

/** How often the page reads the ledger while a request is checked or held. */
export const LEDGER_REFRESH_MS = 12_000

type Live = { controller: TurnOnTips; stop: () => void }

export function useTurnOnTips(
  article: TipsArticle | null,
  wiring: TurnOnTipsWiring
): {
  state: TurnOnTipsState
  /** Every part is here: a press can prepare. */
  wired: boolean
  /** The second press: opens the passkey sheet for the held request. */
  run: () => void
  /** Closes a passkey sheet nobody answered. */
  cancel: () => void
  /** A press that prepares: the first "Turn on tips", and every Try again. */
  retry: () => void
} {
  const { account, chain, rpcUrl, server, registered } = wiring
  const wired = Boolean(article && account && chain && rpcUrl && server)
  const [state, setState] = useState<TurnOnTipsState>('idle')
  /** The controller once pressed for; `epoch` is bumped when the wiring
   * changes, and a load started before it is dropped. */
  const [box] = useState<{
    live: Live | null
    epoch: number
    loading: boolean
  }>(() => ({ live: null, epoch: 0, loading: false }))
  const latest = useRef({ article, wiring, wired })
  latest.current = { article, wiring, wired }

  // A change of account, chain or server drops the controller and any
  // request it holds; the next press starts again.
  useEffect(() => {
    setState('idle')
    return () => {
      box.epoch++
      box.loading = false
      box.live?.stop()
      box.live = null
    }
  }, [box, wired, account, chain, rpcUrl, server])

  // Every article version shown is checked against the request held.
  useEffect(() => {
    box.live?.controller.show(article)
  }, [box, article])

  useEffect(() => {
    if (registered) box.live?.controller.confirmed()
  }, [box, registered])

  const run = useCallback(() => box.live?.controller.run(), [box])
  const cancel = useCallback(() => box.live?.controller.cancel(), [box])
  const retry = useCallback(() => {
    const now = latest.current
    if (!now.wired) return
    if (box.live) {
      box.live.controller.show(now.article)
      box.live.controller.retry()
      return
    }
    if (box.loading) return
    const { account, chain, rpcUrl, server } = now.wiring
    if (!account || !chain || !rpcUrl || !server) return
    box.loading = true
    const mine = box.epoch
    setState('checking')
    Promise.all([
      import('@/lib/passkey/turnOnTips'),
      import('@/lib/passkey/ledgerClock'),
    ]).then(
      ([{ createTurnOnTips }, { createLedgerClock }]) => {
        if (mine !== box.epoch) return
        box.loading = false
        const clock: LedgerClock = createLedgerClock({ rpcUrl })
        const refresh = () => {
          if (document.visibilityState === 'hidden') return
          void clock.refresh().catch(() => {})
        }
        const controller = createTurnOnTips({
          account,
          chain,
          server,
          ledger: () => clock.current(),
          onChange: (next) => {
            if (mine === box.epoch) setState(next)
          },
        })
        refresh()
        const timer = setInterval(refresh, LEDGER_REFRESH_MS)
        document.addEventListener('visibilitychange', refresh)
        window.addEventListener('focus', refresh)
        box.live = {
          controller,
          stop: () => {
            clearInterval(timer)
            document.removeEventListener('visibilitychange', refresh)
            window.removeEventListener('focus', refresh)
            controller.dispose()
          },
        }
        controller.show(latest.current.article)
        controller.retry()
      },
      () => {
        if (mine !== box.epoch) return
        box.loading = false
        setState('unavailable')
      }
    )
  }, [box])

  return {
    state: registered ? 'on' : wired ? state : 'idle',
    wired,
    run,
    cancel,
    retry,
  }
}
