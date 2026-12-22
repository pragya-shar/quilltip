import { describe, expect, it } from 'vitest'
import { pocketTexts, sharedTexts, textsOf } from './sentences'

/**
 * A withdrawal pays what the reader added. Practice money stays in the
 * balance, so no sentence says that the whole balance goes to the wallet.
 * Text split by a value is read in its pieces.
 */
const NAMES_THE_WHOLE_BALANCE = [
  // The balance as what is paid.
  /\byour (?:whole |entire |full |tab )?balance (?:can|will be|will go|goes|went|is ready|is back)\b.*\b(?:withdraw|wallet)/i,
  /\b(?:sends?|withdraw|withdrawing|withdrew|receives?) your (?:whole |entire |full |tab )?balance\b/i,
  /\bbalance is being withdrawn to\b/i,
  // "It", said of the balance.
  /\bwithdraw it\b/i,
  /\b(?:all of it|everything)\b.*\b(?:wallet|comes? back|goes? back)\b/i,
  // The balance as the one word for the money, between two values.
  /^your balance$/i,
]

const namesTheWhole = (texts: string[]) =>
  texts.filter((text) => NAMES_THE_WHOLE_BALANCE.some((r) => r.test(text)))

const ALLOWED = [
  // Signed out: the action's name, with nothing read and no amount.
  'Sign in to withdraw your balance. It is safe.',
  'Sign in to withdraw your balance. It is safe.',
  // No wallet is linked: nothing goes anywhere.
  ', so there is nowhere to send your balance. It is safe.',
  // A row's name in a tip's receipt.
  'Your balance',
  // Only when the server says there is no practice money; else "The money
  // you added", in the same line.
  'Your balance',
  'Your balance',
  'can now be withdrawn to your wallet. Adding money cancels the withdrawal, and your balance stays here. To withdraw it later, you start again and wait about',
]

/** The shared copy (`lib/copy`): the earlier tab page's own sentences. */
const ALLOWED_IN_SHARED_COPY = [
  'Your balance went back to your wallet. Open a tab again to tip without a wallet prompt.',
  'Your tab balance is back in your wallet.',
  'Your balance is ready to withdraw',
]

describe('a withdrawal pays what the reader added', () => {
  it('and no sentence says that the whole balance goes to the wallet', () => {
    expect(namesTheWhole(pocketTexts()).sort()).toEqual([...ALLOWED].sort())
  })

  it('and the shared copy says it only in the sentences listed', () => {
    expect(namesTheWhole(sharedTexts()).sort()).toEqual(
      [...ALLOWED_IN_SHARED_COPY].sort()
    )
  })

  it('finds it in a string, a template, a choice between values and an element’s text', () => {
    const sample = [
      "const a = 'Your balance can be withdrawn once it unlocks.'",
      'const b = `Your balance is being withdrawn to ${c}.`',
      "const d = `Withdrawing ${e ? f(e) : 'your balance'}.`",
      'const g = <p>It sends your balance to {h}.</p>',
      "const i = 'Once it unlocks, withdraw it to your wallet.'",
      "const j = 'The money you added can be withdrawn once it unlocks.'",
      "const k = 'In three days your whole balance goes to your wallet.'",
      "const l = 'All of it comes back to you.'",
      '// Your balance can go to your wallet.',
    ].join('\n')
    expect(namesTheWhole(textsOf('sample.tsx', sample))).toEqual([
      'Your balance can be withdrawn once it unlocks.',
      'Your balance is being withdrawn to',
      'your balance',
      'It sends your balance to',
      'Once it unlocks, withdraw it to your wallet.',
      'In three days your whole balance goes to your wallet.',
      'All of it comes back to you.',
    ])
  })
})
