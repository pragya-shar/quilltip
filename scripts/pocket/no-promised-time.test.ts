import { describe, expect, it } from 'vitest'
import { FAILURE_COPY } from '@/lib/copy/payment-states'
import { TAB_FUND_FORM } from '@/lib/copy/tab'
import { pocketTexts, sharedTexts, textsOf } from './sentences'

/**
 * How long Quilltip takes to show what Stellar testnet confirmed is not
 * known, so no sentence about money or quick tips names a time for it. The
 * sentences below name one for another reason, and are the only ones. "As
 * soon as" names what is waited for, and no time.
 */
const NAMES_A_TIME =
  /\b(?:a|one|few|several|\d+)\s*(?:seconds?|moments?|minutes?|hours?)\b|\b(?:shortly|momentarily|instantly|immediately|quickly)\b|\bright away\b|\bin no time\b|(?<!\bas )\bsoon\b/i

const ALLOWED: Record<string, string[]> = {
  'when a press may be tried again': [
    'Your money is safe and nothing you sent is lost. Reading works as usual; try again in a moment.',
    'Quilltip is catching up with Stellar testnet. Try again in a minute.',
    'Quilltip does not list this approval yet. Try again in a minute.',
    'Dollar amounts are not available right now. Try again in a few minutes.',
    'Your balance has not unlocked on Stellar testnet yet. Try again in a few minutes.',
  ],
  'a limit Quilltip sets itself': [
    'Not sent yet. Send it now, or leave it and it is cancelled within a few minutes.',
    'The approval came back too late. Try again and approve within a few minutes.',
  ],
  'how far an estimate can move': [
    'The time follows Stellar testnet and can move by a few minutes.',
  ],
  'how long a tip usually takes, not the balance': [
    'A tip shows here the moment a reader sends it, and usually arrives within a minute on Stellar testnet.',
  ],
  'a withdrawal’s wait, once its estimated day has passed': ['Unlocks soon'],
  'the name of that state in code, never shown': ['soon'],
}

/** The same for the shared copy (`lib/copy`). */
const ALLOWED_IN_SHARED_COPY: Record<string, string[]> = {
  'when a press may be tried again': [
    'The NFT status can’t be read right now. Try again in a minute.',
    'Too many checks in a row. Try again in a minute.',
    'Wait a minute, then try again. Nothing was sent.',
    'Quilltip could not reach Stellar testnet to check this device’s key, so quick tips wait. Try again in a minute, or tip from your wallet.',
    'Recounting your earnings. Check again in a few minutes.',
    'Stellar testnet did not accept it. Try again in a minute.',
    'Quilltip can’t convert this amount yet. Try again in a minute.',
    'Try again in a minute.',
    'Wait a moment, then try again. Nothing was paid.',
    'can’t convert this amount yet. Try again in a minute. Nothing was paid.',
    'Try again in a minute. Nothing was paid.',
  ],
  'how long a check on this screen can take': [
    'This takes a moment.',
    'Checking whether this payment went through. This can take several minutes. If it did not go through, you can try again when the check ends.',
  ],
  'how long a tip usually takes, not the balance': [
    'Settles on Stellar testnet, usually within a minute',
    'No wallet prompt. Quilltip settles it on Stellar testnet, usually within a minute.',
    'Quilltip settles it on Stellar testnet, usually within a minute. Your tab balance already counts it.',
  ],
  'a withdrawal’s wait, once its estimated day has passed': ['Unlocks soon'],
  // Written before this rule, about something other than the balance.
  'an earlier sentence': [
    'Stellar testnet confirmed the mint. The token and its owner show here in a moment.',
    'Stellar testnet confirmed it. The owner shown here updates in a moment.',
    'Tips for this article turn on in a moment.',
    'Install Varial (formerly Freighter), fund with free testnet XLM, and send tips that settle in about 3 seconds.',
    'Tips settle in about 3 seconds with near-zero fees.',
    'Readers connect a Stellar wallet, browse articles, and click Tip to send funds directly to the writer. Transactions complete in a few seconds through Soroban smart contracts. Writers receive funds in their wallet with no withdrawal delay.',
    "We're live on testnet for now and working towards our mainnet launch soon. You can test all features with free testnet XLM — no real money needed.",
  ],
}

const timesIn = (name: string, source: string) =>
  textsOf(name, source).filter((text) => NAMES_A_TIME.test(text))

describe('no sentence names a time that Quilltip cannot keep', () => {
  it('names a time only where one is known', () => {
    const found = pocketTexts().filter((text) => NAMES_A_TIME.test(text))
    expect([...new Set(found)].sort()).toEqual(
      Object.values(ALLOWED).flat().sort()
    )
  })

  it('names a time in the shared copy only where one is listed', () => {
    const found = sharedTexts().filter((text) => NAMES_A_TIME.test(text))
    expect([...new Set(found)].sort()).toEqual(
      Object.values(ALLOWED_IN_SHARED_COPY).flat().sort()
    )
  })

  it('says so of the tab pages’ two sentences too', () => {
    expect(TAB_FUND_FORM.waitUnknown).not.toMatch(NAMES_A_TIME)
    expect(FAILURE_COPY.quickTipsConfirming.detail).not.toMatch(NAMES_A_TIME)
  })

  it('says what Stellar testnet confirmed before it says a figure is updating', () => {
    const updating = pocketTexts().filter((text) =>
      /\b(?:balance is|earnings are) updating\b/.test(text)
    )
    expect(updating).toHaveLength(5)
    for (const text of updating)
      expect(text).toMatch(/Stellar testnet.*\bupdating\b/)
  })

  it('finds a time in a string, a template and an element’s text', () => {
    expect(
      timesIn(
        'sample.tsx',
        [
          "const a = 'Your balance shows it in a few minutes.'",
          'const b = `${c} added. Your balance shows it in a moment.`',
          'const d = <p>Your balance shows it in 5 minutes.</p>',
          "const e = 'Your balance will show it soon.'",
          "const f = 'Your balance shows it right away.'",
          "const g = 'Your balance shows it as soon as Quilltip reads it back.'",
          '// It follows a minute or more later.',
        ].join('\n')
      )
    ).toEqual([
      'Your balance shows it in a few minutes.',
      'added. Your balance shows it in a moment.',
      'Your balance shows it in 5 minutes.',
      'Your balance will show it soon.',
      'Your balance shows it right away.',
    ])
  })
})
