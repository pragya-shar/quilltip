/**
 * The wallet tip sheet's rows (lib/walletTip/rows.ts) from the wallet
 * adapter's own list (lib/stellar/v2/wallet.ts), on a phone browser with no
 * extension: the web wallets alone when WalletConnect is not configured,
 * and the mobile wallet row too when it is. The line a phone shows names
 * only what works there.
 */
import { describe, expect, test, vi } from 'vitest'
import { Networks } from '@stellar/stellar-sdk'
import {
  createWalletAdapter,
  type KitBundle,
  type KitFacade,
} from '../../lib/stellar/v2/wallet'
import { phoneNoteOf, siteLineOf, walletRowsOf } from '../../lib/walletTip/rows'
import type { WalletRow } from '../../lib/walletTip/services'

type Supported = { id: string; name: string }

const XBULL = { id: 'xbull', name: 'xBull' }
const ALBEDO = { id: 'albedo', name: 'Albedo' }
const WALLETCONNECT = { id: 'wallet_connect', name: 'WalletConnect' }

/** The adapter over a kit that supports these wallets, on a phone. */
function adapterWith(supported: Supported[]) {
  const kit = {
    init: vi.fn(),
    setWallet: vi.fn(),
    authModal: vi.fn(),
    refreshSupportedWallets: async () =>
      supported.map((s) => ({
        ...s,
        type: 'HOT_WALLET',
        isAvailable: true,
        isPlatformWrapper: false,
        icon: '',
        url: '',
      })),
    on: vi.fn(() => () => {}),
  }
  const bundle: KitBundle = {
    kit: kit as unknown as KitFacade,
    modules: [],
    events: { stateUpdated: 'STATE_UPDATE', disconnect: 'DISCONNECT' },
  }
  return createWalletAdapter({
    loadKit: async () => bundle,
    networkPassphrase: Networks.TESTNET,
    page: { isHttps: () => true, hasXbullExtension: () => false },
  })
}

const usable = (rows: WalletRow[]) =>
  rows.filter((r) => ['installed', 'web', 'mobile'].includes(r.access))

describe('wallet tip rows on a phone', () => {
  test('without WalletConnect: the two web wallets, and a line naming only them', async () => {
    const rows = walletRowsOf(await adapterWith([XBULL, ALBEDO]).listWallets())
    expect(rows).toEqual([
      expect.objectContaining({
        id: 'xbull',
        name: 'xBull',
        access: 'web',
        howToUse: 'Opens wallet.xbull.app in a new window',
      }),
      expect.objectContaining({
        id: 'albedo',
        name: 'Albedo',
        access: 'web',
        howToUse: 'Opens albedo.link in a new window',
      }),
    ])
    const note = phoneNoteOf(usable(rows))
    expect(note).toBe('On this phone, xBull and Albedo work in this browser.')
    // Under a heading that says they open in a new window: the site alone.
    expect(rows.map(siteLineOf)).toEqual([
      'Opens wallet.xbull.app',
      'Opens albedo.link',
    ])
    expect(note).not.toMatch(/extension|app|desktop/i)
  })

  test('with WalletConnect configured: the mobile wallet row, and a line for wallet apps', async () => {
    const rows = walletRowsOf(
      await adapterWith([XBULL, ALBEDO, WALLETCONNECT]).listWallets()
    )
    expect(rows.at(-1)).toEqual(
      expect.objectContaining({
        id: 'wallet_connect',
        name: 'Mobile wallet',
        access: 'mobile',
        howToUse: 'Opens a wallet app on your phone',
      })
    )
    expect(phoneNoteOf(usable(rows))).toBe(
      'A wallet app on this phone connects through Mobile wallet. xBull and Albedo also work in this browser.'
    )
    expect(siteLineOf(rows.at(-1)!)).toBe('Opens a wallet app on your phone')
  })

  test('one wallet, or none', () => {
    const row = (name: string, access: WalletRow['access']): WalletRow => ({
      id: name,
      name,
      access,
      howToUse: '',
    })
    expect(phoneNoteOf([row('Albedo', 'web')])).toBe(
      'On this phone, Albedo works in this browser.'
    )
    expect(phoneNoteOf([row('Mobile wallet', 'mobile')])).toBe(
      'A wallet app on this phone connects through Mobile wallet.'
    )
    expect(phoneNoteOf([])).toBeNull()
  })
})
