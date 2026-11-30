'use client'

/**
 * Turning tips on with the writer's passkey, for the tips block after
 * publish (`lib/passkey/turnOnTips.ts` holds the rules).
 *
 * Nothing of the check, the hash or the signer is in a page's first load:
 * they load here, once the block passes a published article and every part
 * of the wiring is present (the block reaches "ready"). Until then the state
 * is 'idle' (no wiring) or 'checking' (loading). `run` is called from the
 * tap itself; it awaits nothing before the system sheet opens.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PasskeyChain } from '@/lib/balance/passkeySigner'
import type { LedgerClock } from '@/lib/passkey/ledgerClock'
import type {
  TipsArticle,
  TurnOnTips,
  TurnOnTipsServer,
  TurnOnTipsState,
} from '@/lib/passkey/turnOnTips'

export type TurnOnTipsWiring = {
  /** The writer's deployed passkey account and its passkey, verified. */
  account: { address: string; credentialId: string; publicKey: string } | null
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

export function useTurnOnTips(
  article: TipsArticle | null,
  wiring: TurnOnTipsWiring
): {
  state: TurnOnTipsState
  run: () => void
  retry: () => void
  reload: () => void
} {
  const { account, chain, rpcUrl, server, registered } = wiring
  const wired = Boolean(article && account && chain && rpcUrl && server)
  const [state, setState] = useState<TurnOnTipsState>('idle')
  const controller = useRef<TurnOnTips | null>(null)
  const latest = useRef(article)
  latest.current = article

  // One controller per account, chain and server; dropped when any changes.
  useEffect(() => {
    if (!wired || !account || !chain || !rpcUrl || !server) {
      setState('idle')
      return
    }
    let gone = false
    let clock: LedgerClock | null = null
    let refreshTimer: ReturnType<typeof setInterval> | null = null
    setState('checking')
    const refresh = () => {
      if (!clock || document.visibilityState === 'hidden') return
      void clock.refresh().catch(() => {})
    }
    void Promise.all([
      import('@/lib/passkey/turnOnTips'),
      import('@/lib/passkey/ledgerClock'),
    ]).then(([{ createTurnOnTips }, { createLedgerClock }]) => {
      if (gone) return
      clock = createLedgerClock({ rpcUrl })
      const c = createTurnOnTips({
        account,
        chain,
        server,
        ledger: () => clock?.current() ?? null,
        onChange: (next) => {
          if (!gone) setState(next)
        },
      })
      controller.current = c
      refresh()
      refreshTimer = setInterval(refresh, LEDGER_REFRESH_MS)
      c.show(latest.current)
    })
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      gone = true
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('focus', refresh)
      if (refreshTimer !== null) clearInterval(refreshTimer)
      controller.current?.dispose()
      controller.current = null
    }
  }, [wired, account, chain, rpcUrl, server])

  // Every article version shown is checked again.
  useEffect(() => {
    controller.current?.show(article)
  }, [article])

  useEffect(() => {
    if (registered && state !== 'on') controller.current?.confirmed()
  }, [registered, state])

  const run = useCallback(() => controller.current?.run(), [])
  const retry = useCallback(() => controller.current?.retry(), [])
  const reload = useCallback(() => window.location.reload(), [])
  return { state, run, retry, reload }
}
