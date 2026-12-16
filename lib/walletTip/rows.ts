/**
 * The wallet kit's wallets as rows of the wallet tip sheet, and the one
 * line a phone shows under them. Used by the live services
 * (`lib/walletTip/live.ts`) and by the fixture's stand-in, so the rows a
 * test sees are the rows a reader sees for the same wallets.
 */
import type { WalletOption } from '@/lib/stellar/v2/wallet'
import type { WalletRow } from './services'

function siteOf(url: string | undefined): string {
  try {
    return url ? new URL(url).host : ''
  } catch {
    return ''
  }
}

/** How a web wallet opens: said once above the rows where room is short
 * (`siteLineOf`). */
const IN_A_WINDOW = ' in a new window'

function howToUse(access: WalletRow['access'], url?: string): string {
  if (access === 'web') return `Opens ${siteOf(url)}${IN_A_WINDOW}`
  if (access === 'mobile') return 'Opens a wallet app on your phone'
  if (access === 'not-installed') return 'Browser extension'
  if (access === 'installed') return 'Installed'
  return 'Cannot be used on this page'
}

export function walletRowsOf(options: readonly WalletOption[]): WalletRow[] {
  return options.map((o) => ({
    id: o.id,
    name: o.name,
    access: o.access,
    howToUse:
      o.access === 'unavailable'
        ? (o.unavailableReason ?? howToUse(o.access))
        : howToUse(o.access, o.webUrl ?? o.url),
    icon: o.icon,
    installUrl: o.url,
    unavailableReason: o.unavailableReason,
  }))
}

/** A web wallet's second line without "in a new window", for a list
 * whose heading says it ("Opens albedo.link"). */
export function siteLineOf(row: WalletRow): string {
  return row.access === 'web' && row.howToUse.endsWith(IN_A_WINDOW)
    ? row.howToUse.slice(0, -IN_A_WINDOW.length)
    : row.howToUse
}

function listOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * On a phone, what works here, from the rows it can use: a wallet app
 * through the mobile wallet row when the site has one, and the wallets
 * that open in this browser. Nothing about extensions or apps that cannot
 * connect here. Null when no row can be used (the sheet says so).
 */
export function phoneNoteOf(usable: readonly WalletRow[]): string | null {
  const app = usable.find((r) => r.access === 'mobile')
  const here = [
    ...new Set(usable.filter((r) => r.access !== 'mobile').map((r) => r.name)),
  ]
  const work = here.length === 1 ? 'works' : 'work'
  if (app && here.length > 0)
    return `A wallet app on this phone connects through ${app.name}. ${listOf(here)} also ${work} in this browser.`
  if (app) return `A wallet app on this phone connects through ${app.name}.`
  if (here.length > 0)
    return `On this phone, ${listOf(here)} ${work} in this browser.`
  return null
}
