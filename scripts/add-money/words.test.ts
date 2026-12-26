import { describe, expect, it } from 'vitest'
import { consentFigures, keyUntil, limitCents } from '@/lib/addMoney/consent'
import { failureView } from '@/lib/addMoney/failures'
import type { StepFailure } from '@/lib/addMoney/services'
import {
  heldElsewhereWords,
  balanceQuickTipsLine,
  noKeyReviewLine,
  capWords,
  consentLine,
  feeRow,
  feeSpoken,
  formatUntil,
  networkName,
  addedToast,
  REQUEST_ADDED_NOTHING,
  NOTHING_SET_UP,
  QUICK_TIPS_NOT_ON,
  noWalletLine,
  priceWords,
  quickTipsOnToast,
  replacesLine,
  signingLine,
  TESTNET_SHORT,
  WITHDRAWAL_UNCHECKED,
} from '@/lib/addMoney/words'
import { baseUnitsToCents, formatMoney } from '@/lib/payments/money'
import { TESTNET_NOTE_SHORT } from '@/system/components/TestnetNote'
import { stepFailureFromWallet } from '@/lib/addMoney/walletFailure'
import {
  SIGNED_FOR_ANOTHER_NETWORK,
  WalletError,
} from '@/lib/stellar/v2/wallet-errors'

const DAY_LEDGERS = 17_280

describe('the consent, from the prepared request', () => {
  it('states the last moment tips are accepted, one day before the end, as a date and a time', () => {
    const clock = { sequence: 1000, closedAt: Date.UTC(2026, 10, 28, 14, 20) }
    const figures = consentFigures(
      { validUntil: 1000 + 7 * DAY_LEDGERS, spendLimit: '865000000' },
      clock,
      0.12,
      'UTC'
    )
    expect(figures.until).toBe('Fri 4 Dec, 14:20')
    expect(figures.cap).toBe('86.5 XLM (≈ $10.38)')
    expect(consentLine(figures.until, figures.cap)).toBe(
      'Tip from your balance on this device until Fri 4 Dec, 14:20, up to 86.5 XLM (≈ $10.38), without asking your wallet each time.'
    )
    expect(consentLine(figures.until, figures.cap)).not.toMatch(/7 days|week/)
  })

  it('leads with Lumens, and drops the dollars with no price', () => {
    expect(capWords('500000000', null)).toBe('50 XLM')
    expect(capWords('500000000', 637)).toBe('50 XLM (≈ $6.37)')
  })

  it('one limit is one dollar figure in the consent line, the line it replaces and the list of devices', () => {
    // A $50 limit at $0.123 a Lumen is 406.5040650 XLM: rounded it is
    // $50.00, floored it would be $49.99.
    const spendLimit = '4065040650'
    expect(limitCents(spendLimit, 0.123)).toBe(5000)
    expect(baseUnitsToCents(BigInt(spendLimit), 0.123)).toBe(4999)
    const consent = consentFigures(
      { validUntil: 100 + 8 * DAY_LEDGERS, spendLimit },
      { sequence: 100, closedAt: 0 },
      0.123,
      'UTC'
    ).cap
    const replaced = replacesLine({
      signer: 'wallet',
      spendLimit,
      capCents: limitCents(spendLimit, 0.123),
      until: null,
    })
    expect(consent).toBe('406.504065 XLM (≈ $50.00)')
    expect(replaced).toContain(consent)
    // No price, or one that is not a price: no dollars.
    for (const price of [null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY])
      expect(limitCents(spendLimit, price)).toBeNull()
  })

  it('says what the current approval allows when a new one replaces it: XLM exact for a wallet, dollars and the day for a passkey', () => {
    const base = {
      spendLimit: '392772977',
      capCents: 500,
      until: new Date(Date.UTC(2026, 11, 4, 14, 20)),
      timeZone: 'UTC',
    }
    expect(replacesLine({ ...base, signer: 'wallet' })).toBe(
      "This replaces this device's current approval, which allows up to 39.2772977 XLM (≈ $5.00) until Fri 4 Dec, 14:20."
    )
    expect(replacesLine({ ...base, signer: 'passkey' })).toBe(
      "This replaces this device's current approval, which allows up to about $5.00 until Fri 4 Dec."
    )
    expect(replacesLine({ ...base, signer: 'passkey' })).not.toMatch(
      /XLM|\d\d:\d\d/
    )
  })

  it('has no date without a ledger clock', () => {
    expect(keyUntil(5000, null)).toBeNull()
  })

  it('writes the time on a 24 hour clock', () => {
    expect(formatUntil(new Date(Date.UTC(2026, 11, 4, 9, 5)), 'UTC')).toBe(
      'Fri 4 Dec, 09:05'
    )
  })
})

describe('the line for a reader with no wallet', () => {
  it('says what a wallet is for, and offers no passkey path while it is off', () => {
    expect(noWalletLine(false)).toBe(
      'A wallet holds your own testnet XLM; it is how you add money here.'
    )
    expect(noWalletLine(true)).toBe(
      'A wallet holds your own testnet XLM; it is how you add money here. Practice money with a passkey needs no wallet.'
    )
  })
})

describe('the fee and the signing line', () => {
  it('shows the fee in exact Lumens, to match the wallet, and dollars to the cent', () => {
    expect(feeRow('953987', 1.21)).toBe(
      '0.0953987 XLM (≈\u00a0$0.01), paid by your wallet'
    )
    expect(feeRow('4213', 0.0054)).toBe(
      '0.0004213 XLM (less than $0.01), paid by your wallet'
    )
    expect(feeRow('4213', null)).toBe('0.0004213 XLM, paid by your wallet')
    // A passkey account's fee is paid by Quilltip's sponsor.
    expect(feeRow('1364691', 1.7, 'quilltip')).toBe(
      '0.1364691 XLM (≈\u00a0$0.02), paid by Quilltip'
    )
  })

  it('says the fee as the row shows it: Lumens, the dollars, and who pays', () => {
    expect(feeSpoken('953987', 'wallet', 1.21)).toBe(
      '0.0953987 lumens, about 1 cent, paid by your wallet'
    )
    expect(feeSpoken('4213', 'wallet', 0.0054)).toBe(
      '0.0004213 lumens, less than 1 cent, paid by your wallet'
    )
    expect(feeSpoken('1364691', 'quilltip', 1.7)).toBe(
      '0.1364691 lumens, about 2 cents, paid by Quilltip'
    )
    // No price: no dollars in the row, and none spoken.
    expect(feeSpoken('4213', 'wallet', null)).toBe(
      '0.0004213 lumens, paid by your wallet'
    )
    expect(feeSpoken('4213')).toBe('0.0004213 lumens, paid by your wallet')
  })

  it("states one Lumen's price in four decimals, floored, as the balance sheet does", () => {
    expect(priceWords(0.123457)).toBe('$0.1234')
    expect(priceWords(0.1235)).toBe('$0.1235')
    expect(priceWords(0.5)).toBe('$0.50')
    // The money layer's own form (lib/payments/views.ts, `price.perToken`).
    for (const usd of [0.08, 0.123457, 0.29999, 1.23456789])
      expect(priceWords(usd)).toBe(
        formatMoney(Math.floor(usd * 10_000 + 1e-6) / 100)
      )
  })

  it('names the network from the configuration', () => {
    expect(networkName('TESTNET')).toBe('Stellar testnet')
    expect(networkName(undefined)).toBe('Stellar testnet')
  })

  it('says what the wallet is asked, with quick tips when they are part of it', () => {
    const line = signingLine({
      xlm: '78.5546121 XLM',
      dollars: '$10.00',
      fee: '0.0004213 XLM',
      network: 'Stellar testnet',
      quickTips: { until: 'Fri 4 Dec, 14:20', cap: '86.5 XLM' },
    })
    expect(line).toBe(
      'Approve in your wallet. It asks you to send 78.5546121 XLM ($10.00) to your Quilltip balance on Stellar testnet, and to let this device tip from it until Fri 4 Dec, 14:20, up to 86.5 XLM, plus the 0.0004213 XLM network fee.'
    )
  })
})

describe('wallet errors, from the existing mapping', () => {
  it('treats declining, closing the window and no answer as the reader’s choice', () => {
    for (const kind of ['rejected', 'cancelled', 'timeout'] as const)
      expect(stepFailureFromWallet(new WalletError(kind, 'x'))).toEqual({
        kind: 'cancelled',
      })
    expect(
      failureView({ kind: 'cancelled' }, { balance: null, verb: 'add' })
    ).toBeNull()
  })

  it('says a request the wallet approved and Quilltip dropped in its own sentence, apart from one the wallet was never asked for', () => {
    const changed =
      'A withdrawal of your balance just started, changed or ended. Check your balance before you try again.'
    const unread =
      'Quilltip couldn’t check for a withdrawal. Check your balance and try again.'
    const view = (failure: StepFailure) =>
      failureView(failure, { balance: null, verb: 'add' })
    // Never asked: the reason, and that nothing was sent.
    expect(
      view({ kind: 'withdrawal-check', reason: 'changed', message: changed })
    ).toEqual({ body: `${changed} Nothing was sent.`, action: 'try-again' })
    expect(
      view({ kind: 'withdrawal-check', reason: 'unavailable', message: unread })
    ).toEqual({ body: `${unread} Nothing was sent.`, action: 'try-again' })
    // Approved: what the reader did, what became of it, then the reason.
    expect(
      view({
        kind: 'withdrawal-check',
        reason: 'changed',
        message: changed,
        approved: true,
      })
    ).toEqual({
      body: `You approved this in your wallet, but Quilltip did not send it. ${changed}`,
      action: 'try-again',
    })
    expect(
      view({
        kind: 'withdrawal-check',
        reason: 'unavailable',
        message: unread,
        approved: true,
      })
    ).toEqual({
      body: `You approved this in your wallet, but Quilltip did not send it. ${unread}`,
      action: 'try-again',
    })
    // One sentence for a wait that could not be read, whoever found it.
    expect(WITHDRAWAL_UNCHECKED).toBe(unread)
  })

  it('keeps a blocked window in the sheet, naming the wallet', () => {
    const failure = stepFailureFromWallet(
      new WalletError('popup-blocked', 'x', { walletId: 'albedo' })
    )
    expect(failure).toEqual({ kind: 'popup-blocked', wallet: 'Albedo' })
    expect(failureView(failure, { balance: null, verb: 'add' })).toEqual({
      body: 'Your browser blocked the Albedo window. Allow pop-ups for this site, then tap Try again. Nothing was sent.',
      action: 'try-again',
    })
  })

  it('tells a network refused before the prompt from a signature made for another', () => {
    const before = stepFailureFromWallet(
      new WalletError('wrong-network', 'x', {
        walletPassphrase: 'Public Global Stellar Network ; September 2015',
      })
    )
    expect(failureView(before, { balance: null, verb: 'add' })?.body).toBe(
      'Switch your wallet to Testnet. It is on Mainnet. Quilltip runs on Stellar testnet only. Nothing was sent.'
    )
    const after = stepFailureFromWallet(
      new WalletError('wrong-network', SIGNED_FOR_ANOTHER_NETWORK)
    )
    expect(failureView(after, { balance: null, verb: 'add' })?.body).toBe(
      'Your wallet signed for another network. Switch it to Testnet, then try again. Nothing was sent.'
    )
  })

  it('names both accounts when the wallet is on another one', () => {
    const failure = stepFailureFromWallet(
      new WalletError('wrong-account', 'x', {
        expectedAddress:
          'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ',
        walletAddress:
          'GDEFDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSSTUV',
      })
    )
    expect(failureView(failure, { balance: null, verb: 'add' })).toEqual({
      body: 'Switch your wallet to GABC…WXYZ. That is the wallet linked to your Quilltip account. Your wallet is on GDEF…STUV. Switch accounts in your wallet, then connect again. Nothing was signed.',
      action: 'connect-again',
    })
  })

  it('says nothing was sent, and never that nothing was signed, when another account signed', () => {
    const signed = (expectedAddress?: string) =>
      failureView(
        stepFailureFromWallet(
          new WalletError('wrong-account', 'x', { expectedAddress })
        ),
        { balance: null, verb: 'add' }
      )
    expect(
      signed('GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ')
    ).toEqual({
      body: 'Your wallet signed with another account. Switch it to GABC…WXYZ, the one linked to your Quilltip account, then connect again. Nothing was sent.',
      action: 'connect-again',
    })
    // While a wallet is being linked, there is no linked one to name.
    expect(signed()).toEqual({
      body: 'Your wallet signed with another account. Switch it back to the one you connected, then connect again. Nothing was sent.',
      action: 'connect-again',
    })
  })

  it('speaks of the refused request only: another tab can have added money', () => {
    const refused = (balance: string | null) =>
      failureView({ kind: 'failed' }, { balance, verb: 'add' })
    expect(refused('≈ $0.40')).toEqual({
      body: 'This did not go through, so it added no money. Your balance shows ≈ $0.40, and it can take a while to update.',
      action: 'try-again',
    })
    // No balance is read: none is named.
    expect(refused(null)?.body).toBe(
      'This did not go through, so it added no money.'
    )
    expect(REQUEST_ADDED_NOTHING).toBe(
      'This request was cancelled, so it added no money.'
    )
  })

  it('refuses a changed envelope and a fee above the ceiling with nothing signed or sent', () => {
    expect(
      failureView({ kind: 'envelope-changed' }, { balance: null, verb: 'add' })
        ?.body
    ).toMatch(/not sent/)
    expect(
      failureView(
        {
          kind: 'fee-too-high',
          feeStroops: '20000000',
          ceilingStroops: '10000000',
        },
        { balance: null, verb: 'add' }
      )?.body
    ).toBe(
      'The Stellar testnet fee for this request is 2 XLM right now, far above normal. Nothing was sent. Try again later.'
    )
  })
})

describe('the toast when quick tips are on, over the tip', () => {
  it('states the end and that no tip was sent', () => {
    expect(quickTipsOnToast('Fri 4 Dec, 02:33')).toEqual({
      title: 'Quick tips are on',
      description: 'Until Fri 4 Dec, 02:33. No tip was sent.',
    })
  })
})

describe('the toast when money added from a tip is in', () => {
  const toast = (state: Parameters<typeof addedToast>[1]) =>
    addedToast('$10.00', state).description
  it('names the amount, then quick tips, the tip it covers or not, and that no tip was sent', () => {
    expect(
      addedToast('$10.00', {
        quickTips: { until: 'Fri 4 Dec, 02:33' },
        ready: true,
        short: null,
      })
    ).toEqual({
      title: '$10.00 added',
      description:
        'Quick tips are on until Fri 4 Dec, 02:33. No tip was sent. Stellar testnet. No cash value.',
    })
    expect(toast({ quickTips: null, ready: true, short: null })).toBe(
      'Ready to tip. No tip was sent. Stellar testnet. No cash value.'
    )
    expect(toast({ quickTips: null, ready: false, short: null })).toBe(
      'No tip was sent. Stellar testnet. No cash value.'
    )
  })

  it('a toast with a figure ends with the testnet line, in the short form the app already has', () => {
    expect(TESTNET_SHORT).toBe(TESTNET_NOTE_SHORT)
    expect(toast({ quickTips: null, ready: true, short: null })).toMatch(
      /No tip was sent\. Stellar testnet\. No cash value\.$/
    )
    // No figure, no testnet line: the quick tips toast.
    expect(quickTipsOnToast('U').description).not.toMatch(/testnet/i)
  })

  it('never says Ready to tip when the balance cannot cover the tip', () => {
    expect(toast({ quickTips: null, ready: false, short: '$5' })).toBe(
      'Still not enough to tip $5. No tip was sent. Stellar testnet. No cash value.'
    )
    expect(
      toast({
        quickTips: { until: 'Fri 4 Dec, 02:33' },
        ready: false,
        short: '$5',
      })
    ).toBe(
      'Quick tips are on until Fri 4 Dec, 02:33. Still not enough to tip $5. No tip was sent. Stellar testnet. No cash value.'
    )
  })
})

describe('words after a signature', () => {
  // "Nothing was sent" is kept for states where no transaction left the
  // wallet (docs/design-system/payment-states.md). In this file only one
  // cancel sentence, said before anything is signed, may say it.
  it('never say "nothing was sent", but for one cancel sentence', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync('lib/addMoney/words.ts', 'utf8')
    expect(NOTHING_SET_UP).toMatch(/nothing was sent/i)
    const rest = source.replace(/export const NOTHING_SET_UP =[^\n]*\n/, '')
    expect(rest).not.toMatch(/nothing was sent/i)
    const states: Parameters<typeof addedToast>[1][] = [
      { quickTips: { until: 'U' }, ready: true, short: null },
      { quickTips: null, ready: true, short: null },
      { quickTips: null, ready: false, short: '$5' },
      { quickTips: null, ready: false, short: null },
    ]
    const said = [
      ...states.map((s) => addedToast('$10.00', s).description),
      quickTipsOnToast('U').description,
      QUICK_TIPS_NOT_ON,
    ]
    for (const line of said) {
      expect(line).not.toMatch(/nothing was (sent|signed)/i)
      // The last words about the act; only the testnet line may follow.
      expect(line.replace(` ${TESTNET_SHORT}`, '')).toMatch(
        /No tip was sent\.$/
      )
    }
  })
})

describe('a browser that keeps no key', () => {
  it('names the cure for its cause: an updated browser, or a normal window', () => {
    expect(
      balanceQuickTipsLine({ kind: 'unavailable', cause: 'no-lock' })
    ).toBe('This browser cannot use quick tips. An updated browser can.')
    expect(
      balanceQuickTipsLine({ kind: 'unavailable', cause: 'no-storage' })
    ).toBe(
      'This browser cannot save what quick tips need on this device. Allowing site data for Quilltip, or another browser, may fix this.'
    )
    expect(noKeyReviewLine('no-lock')).toBe(
      'This browser cannot use quick tips. An updated browser can. Adding money works as usual.'
    )
  })
})

describe('a refusal that cannot be tried again', () => {
  it('offers no Try again', () => {
    expect(
      failureView(
        { kind: 'refused', message: 'Wait.', retry: false },
        { balance: null, verb: 'add' }
      )
    ).toEqual({ body: 'Wait. No money was sent.', action: 'none' })
    expect(
      failureView(
        { kind: 'refused', message: 'Busy.' },
        { balance: null, verb: 'add' }
      )
    ).toEqual({ body: 'Busy. No money was sent.', action: 'try-again' })
  })

  it('speaks of the new request only where another one may still add money', () => {
    const context = { balance: null, verb: 'add', now: 1_000 } as const
    expect(
      failureView(
        { kind: 'refused', message: 'Wait.', retry: false, otherRequest: true },
        context
      )
    ).toEqual({
      body: 'Wait. This new request sent no money.',
      action: 'none',
    })
    expect(
      failureView({ kind: 'held-elsewhere', until: 1_000 }, context)
    ).toEqual({
      body: 'Quick tips are being set up in another Quilltip tab. Finish there, or try again here now. This new request sent no money.',
      action: 'try-again',
      retryAt: 1_000,
    })
  })
})

describe('a quick tips setup another tab holds', () => {
  const until = Date.UTC(2026, 10, 30, 10, 42)
  it('says when to try again, as a time of day, then "now"', () => {
    expect(heldElsewhereWords(until, until - 60_000, 'UTC')).toBe(
      'Quick tips are being set up in another Quilltip tab. Finish there, or try again here after 10:42.'
    )
    expect(heldElsewhereWords(until, until, 'UTC')).toBe(
      'Quick tips are being set up in another Quilltip tab. Finish there, or try again here now.'
    )
  })

  it('offers Try again, which opens at that time', () => {
    expect(
      failureView(
        { kind: 'held-elsewhere', until },
        { balance: null, verb: 'approve', now: until - 1 }
      )
    ).toMatchObject({ action: 'try-again', retryAt: until })
  })
})
