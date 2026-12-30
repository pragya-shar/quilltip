import { describe, expect, it } from 'vitest'
import { pocketTexts, textsOf } from './sentences'

/**
 * Where tips, earnings or a figure cannot be read, the page says that, and
 * adds no promise about the money: it has not seen it. The sentences below
 * are about the balance, beside a step that is paused or did not load, and
 * are the only ones. A new one needs a reason to be here.
 */
const PROMISES = /\b(?:is|are|stays?) safe\b|\bis lost\b/i

const ALLOWED = [
  ', so there is nowhere to send your balance. It is safe.',
  'Adding money is not available right now. Your balance is safe.',
  'Dollar amounts are not available right now, so adding money is paused. Your balance is safe.',
  'Dollar amounts are not available right now, so setting up quick tips is paused. Your balance is safe.',
  'Quick tips on this phone need your wallet to approve this phone, here. Your balance is safe and shows on every device you sign in on. You can tip from the computer where your wallet is.',
  'Quick tips stopped on this device after a check did not match. Your balance is safe.',
  'The money you added can be withdrawn here once it unlocks. Until then it stays safe in your balance, and nothing is sent.',
  'Withdraw on the device where your wallet is: sign in to Quilltip there and open your balance. Your balance is safe until then.',
  'Withdrawing did not load. Check your connection, then try again. Your balance is safe.',
  'Withdrawing is paused on Quilltip right now. Your balance is safe and stays where it is. Try again later.',
  'right now. Your balance is safe.',
]

describe('no sentence promises more than the page has read', () => {
  it('says that money is safe only in the listed sentences about the balance', () => {
    const found = pocketTexts().filter((text) => PROMISES.test(text))
    expect([...new Set(found)].sort()).toEqual([...ALLOWED].sort())
  })

  it('finds a promise in a string and in an element’s text', () => {
    const texts = textsOf(
      'sample.tsx',
      `const a = 'Still checking. Your earnings are safe either way.'
       const b = <p>It cannot be shown. Nothing you sent is lost.</p>
       const c = 'Your activity cannot be shown right now.'`
    )
    expect(texts.filter((text) => PROMISES.test(text))).toHaveLength(2)
  })
})
