/**
 * An emulated wallet and server for Tip from wallet in the read fixture, in
 * place of components/read/walletTipLoader.ts: no network, no keys, no
 * backend. The real flow (lib/walletTip/flow.ts), sheet and pending store
 * run on top of it.
 *
 *   ?wallet=connected   a wallet is already connected in the page
 *   ?wallets=phone      the wallets the kit offers a phone browser with no
 *                       extension: xBull's and Albedo's web wallets
 *   ?walletconnect=<id> with ?wallets=phone, a site configured with this
 *                       WalletConnect project ID (checked as the build
 *                       checks it): the mobile wallet row is added
 *   ?walletsMs=         how long the kit takes to list its wallets
 *                       (default 50)
 *
 * `window.__walletTip.next`: approve (default) or decline, the wallet's
 * answer to the one approval it is asked for.
 *
 * The server's check of a sent tip is held until the spec verifies it:
 * `localStorage['fixture.walletTip.verified'] = '1'` (kept across a
 * reload, as the server's own record is). Until then the receipt reads
 * `checking`. The emulated server keeps every tip, by id, in local
 * storage, so tabs share it as they share the real server; the page keeps
 * its own open tip in the tab's session storage, as the live page does.
 */
import type { ConvexReactClient } from 'convex/react'
import type { WalletOption } from '../../../lib/stellar/v2/wallet'
import { walletConnectProjectId } from '../../../lib/stellar/v2/walletconnect-gate'
import { walletRowsOf } from '../../../lib/walletTip/rows'
import type {
  PayInput,
  PayResult,
  WalletRow,
  WalletTipReceiptView,
  WalletTipServices,
} from '../../../lib/walletTip/services'

declare global {
  interface Window {
    __walletTip: {
      next: 'approve' | 'decline'
      /** Every request the wallet was asked to approve. */
      approvals: number
      connects: number
    }
  }
}

const ADDRESS = 'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ'
const VERIFIED = 'fixture.walletTip.verified'
const SUBMISSION = 'fixture.walletTip.submission.'
const params = new URLSearchParams(location.search)
let connected = params.get('wallet') === 'connected' ? ADDRESS : null

window.__walletTip ??= { next: 'approve', approvals: 0, connects: 0 }

/** The kit's list on a phone browser with no extension, in its order
 * (lib/stellar/v2/wallet-kit.ts), as the adapter reports it. */
function phoneOptions(): WalletOption[] {
  const options: WalletOption[] = [
    {
      id: 'xbull',
      name: 'xBull',
      isAvailable: true,
      url: 'https://xbull.app',
      webUrl: 'https://wallet.xbull.app',
      access: 'web',
      kind: 'extension-or-web',
    },
    {
      id: 'albedo',
      name: 'Albedo',
      isAvailable: true,
      url: 'https://albedo.link',
      access: 'web',
      kind: 'web',
    },
  ]
  if (walletConnectProjectId(params.get('walletconnect') ?? undefined))
    options.push({
      id: 'wallet_connect',
      name: 'Mobile wallet',
      isAvailable: true,
      url: 'https://walletconnect.network',
      access: 'mobile',
      kind: 'mobile',
    })
  return options
}

const WALLETS: WalletRow[] =
  params.get('wallets') === 'phone'
    ? walletRowsOf(phoneOptions())
    : [
        {
          id: 'varial',
          name: 'Varial',
          access: 'web',
          howToUse: 'Opens in a new window',
        },
      ]

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0')
  ).join('')

function receiptOf(submissionId: string): WalletTipReceiptView | null {
  const sub = localStorage.getItem(SUBMISSION + submissionId)
  if (!sub) return null
  const { id, txHash, amountCents, line, declined } = JSON.parse(sub) as {
    id: string
    txHash: string | null
    amountCents: number
    line: string | null
    declined: boolean
  }
  if (id !== submissionId) return null
  const base = {
    amountCents,
    writerName: 'Tomás Reyes',
    line,
    txHash,
    failureReason: null,
    paid: null,
  }
  if (declined)
    return {
      ...base,
      status: 'FAILED',
      uiState: 'failed',
      failureReason: 'wallet_rejected',
    }
  if (txHash && localStorage.getItem(VERIFIED) === '1')
    // $1 at the fixture's 10¢ price: 10 XLM, 2.5% to Quilltip.
    return {
      ...base,
      status: 'CONFIRMED',
      uiState: 'confirmed',
      paid: { gross: '100000000', fee: '2500000', net: '97500000' },
    }
  return { ...base, status: 'SUBMITTED', uiState: 'checking' }
}

const services: WalletTipServices = {
  async connection() {
    await pause(50)
    return connected
  },
  async wallets() {
    await pause(Number(params.get('walletsMs') ?? 50))
    return WALLETS
  },
  async connect() {
    window.__walletTip.connects++
    await pause(200)
    connected = ADDRESS
    return ADDRESS
  },
  async pay(input: PayInput): Promise<PayResult> {
    await pause(150)
    const id = `sub-${input.requestId}`
    const keep = (txHash: string | null, declined = false) =>
      localStorage.setItem(
        SUBMISSION + id,
        JSON.stringify({
          id,
          txHash,
          amountCents: input.request.amountCents,
          line: input.request.line?.text ?? null,
          declined,
        })
      )
    keep(null)
    input.onPrepared(id, Math.floor(Date.now() / 1000) + 300, Date.now())
    input.onSigning()
    window.__walletTip.approvals++
    await pause(400)
    if (window.__walletTip.next === 'decline') {
      window.__walletTip.next = 'approve'
      keep(null, true)
      return { kind: 'cancelled', submissionId: id }
    }
    const txHash = hex(32)
    keep(txHash)
    input.onSent(txHash)
    return { kind: 'sent', submissionId: id, txHash }
  },
  async record() {},
  watch(submissionId, _key, onReceipt) {
    let last = ''
    const tick = () => {
      const receipt = receiptOf(submissionId)
      const seen = JSON.stringify(receipt)
      if (seen !== last) {
        last = seen
        onReceipt(receipt)
      }
    }
    tick()
    const timer = setInterval(tick, 100)
    return () => clearInterval(timer)
  },
  newObserverKey: () => hex(32),
  newRequestId: () => `r${hex(8)}`,
  now: () => Date.now(),
  store: () => sessionStorage,
}

export async function loadWalletTipServices(
  _convex: ConvexReactClient | null
): Promise<WalletTipServices> {
  return services
}
