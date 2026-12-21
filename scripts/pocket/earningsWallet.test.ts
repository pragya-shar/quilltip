import { describe, expect, it } from 'vitest'
import {
  CHANGE_WALLET_LABEL,
  CONFIRM_WALLET_LABEL,
  WALLET_WORDS,
  earningsGoTo,
  earningsWalletAction,
  earningsWalletState,
  linkFailureView,
} from '@/lib/pocket/earningsWallet'
import { CONFIRM_WALLET } from '@/lib/drafts/tipsRegistrar'

const G = `G${'A'.repeat(51)}WXYZ`
const G2 = `G${'B'.repeat(51)}QRST`
const C = `C${'C'.repeat(51)}MNOP`
const signedIn = (address: string | null) => ({ userId: 'u1', address })

describe('the earnings wallet state', () => {
  it('waits for the account and its kind before offering anything', () => {
    expect(earningsWalletState(undefined, false)).toEqual({ kind: 'loading' })
    // A wallet account's kind not known yet: nothing that may change.
    expect(earningsWalletState(signedIn(null), null)).toEqual({
      kind: 'loading',
    })
    expect(earningsWalletAction({ kind: 'loading' })).toBeNull()
    expect(earningsGoTo({ kind: 'loading' })).toBeNull()
  })

  it('signed out: no action', () => {
    const state = earningsWalletState({ userId: null, address: null }, null)
    expect(state).toEqual({ kind: 'signed-out' })
    expect(earningsWalletAction(state)).toBeNull()
  })

  it('a passkey account is never offered a wallet, by its kind or by its C address', () => {
    expect(earningsWalletState(signedIn(C), true)).toEqual({
      kind: 'passkey',
      address: C,
    })
    // The kind not answered yet, but the address is the account itself.
    expect(earningsWalletState(signedIn(C), null)).toEqual({
      kind: 'passkey',
      address: C,
    })
    // A passkey account before its address is verified.
    expect(earningsWalletState(signedIn(null), true).kind).toBe('passkey')
    expect(earningsWalletAction({ kind: 'passkey', address: C })).toBeNull()
    expect(earningsGoTo({ kind: 'passkey', address: C })).toBeNull()
  })

  it('no wallet: one line and Confirm your earnings wallet', () => {
    const state = earningsWalletState(signedIn(null), false)
    expect(state).toEqual({ kind: 'none' })
    expect(earningsWalletAction(state)).toBe(CONFIRM_WALLET_LABEL)
    expect(earningsGoTo(state)).toMatch(/No money moves/)
  })

  it('a confirmed wallet: where earnings go, and Change wallet', () => {
    const state = earningsWalletState(signedIn(G), false)
    expect(state).toEqual({ kind: 'confirmed', address: G })
    expect(earningsWalletAction(state)).toBe(CHANGE_WALLET_LABEL)
    expect(earningsGoTo(state)).toBe('Your earnings go to GAAA…WXYZ.')
  })

  it('the write desk opens the sheet with the same words the Pocket uses', () => {
    expect(CONFIRM_WALLET).toBe(CONFIRM_WALLET_LABEL)
  })
})

describe('the earnings wallet words', () => {
  it('say testnet, that no money moves and that there is no fee, before any wallet is asked', () => {
    const intro = WALLET_WORDS.intro('Stellar testnet')
    expect(intro).toMatch(/Stellar testnet wallet/)
    expect(intro).toMatch(/No money moves/)
    expect(intro).toMatch(/no fee/)
  })

  it('a change says what pauses, that only the old wallet resumes it and that held earnings stay safe', () => {
    const lines = WALLET_WORDS.changeEffects(G)
    expect(lines).toEqual([
      'Articles you turn tips on for from now pay the wallet you confirm.',
      'Articles that already take tips for GAAA…WXYZ pause. Each one moves to your new wallet from its tips step, which GAAA…WXYZ confirms first. Or confirm GAAA…WXYZ again here.',
      'Earnings already held for GAAA…WXYZ, and tips on their way to it, stay held for it. They are safe.',
    ])
    expect(WALLET_WORDS.lostWallet(G)).toBe(
      'If you no longer have GAAA…WXYZ, those articles cannot take tips again for now.'
    )
    expect(WALLET_WORDS.change(G, 'Stellar testnet')).toMatch(/GAAA…WXYZ/)
  })

  it('with a balance on the old wallet, a change says the balance stays with it', () => {
    expect(WALLET_WORDS.changeEffects(G, true).at(-1)).toBe(
      'Your balance stays with GAAA…WXYZ, and shows none until you confirm GAAA…WXYZ again.'
    )
    expect(WALLET_WORDS.changeEffects(G, true)).toHaveLength(4)
  })

  it('Done after a change says which articles pay the new wallet and which stay paused', () => {
    expect(WALLET_WORDS.doneNextPocket(G)).toBe(
      'Articles you turn tips on for from now pay this wallet. Articles set up for GAAA…WXYZ stay paused until you move each one from its tips step, or confirm GAAA…WXYZ again.'
    )
    expect(WALLET_WORDS.doneNextPocket(null)).toBe(
      'To get tips on an article, open it on your write desk and turn its tips on.'
    )
  })

  it('while the balance is being withdrawn, the change waits', () => {
    expect(WALLET_WORDS.closing(G)).toBe(
      'Your balance is being withdrawn to GAAA…WXYZ. You can change your wallet once that withdrawal is done.'
    )
  })

  it('done names the new wallet and the network', () => {
    expect(WALLET_WORDS.done(G2, 'Stellar testnet')).toBe(
      'Your earnings now go to GBBB…QRST on Stellar testnet.'
    )
  })
})

describe('a failed link', () => {
  it('a proof refused by the server is said in its own words, with another wallet to choose', () => {
    expect(
      linkFailureView({
        kind: 'refused',
        message:
          'Each Stellar address can be verified on one Quilltip account.',
      })
    ).toEqual({
      body: 'Each Stellar address can be verified on one Quilltip account.',
      action: 'choose-another',
    })
  })

  it('the writer declining in the wallet is no failure', () => {
    expect(linkFailureView({ kind: 'cancelled' })).toBeNull()
  })

  it('a locked wallet asks to connect again', () => {
    expect(
      linkFailureView({ kind: 'locked', wallet: 'Freighter' })?.action
    ).toBe('connect-again')
  })
})
