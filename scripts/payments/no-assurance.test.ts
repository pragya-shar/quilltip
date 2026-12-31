import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sharedTexts, textsOf } from '../pocket/sentences'

/**
 * Where a figure or a tip cannot be read, the page says that, and adds no
 * promise about the money: it has not seen it. The sentences below are the
 * only ones of that kind on the tab and earnings pages and in the shared
 * copy. A new one needs a reason to be here.
 */
const PROMISES =
  /\b(?:is|are|stays?) safe\b|\b(?:is|are|gets?) lost\b|\bstill settles?\b/i

const ALLOWED: Record<string, string[]> = {
  // Money can still leave: a warning, and no comfort.
  'after a person turned something off, or while payments are paused': [
    'This browser can no longer tip from your tab. Tips you already sent still settle.',
    'You revoked its key. Tips you already sent still settle. Set up quick tips again to keep tipping from your tab.',
    'Quilltip has paused new payments on Stellar testnet. Tips you already sent still settle, and you can still withdraw your tab.',
    'Quilltip has paused new payments on Stellar testnet. Tips already sent still settle, and you can still collect.',
  ],
  // The contract holds the balance, whatever happens to a key here.
  'about the balance, beside a key that this browser cannot use': [
    'Your browser cleared it. Your balance is safe. Set up quick tips again to keep tipping from your tab.',
    'Your balance is safe. Renewing takes one wallet approval.',
    'This device’s tab history did not match Quilltip’s, so it stopped using its key. Your balance is safe. Set up quick tips again to keep tipping.',
  ],
}

const PAGES = ['components/payments', 'components/tab']

const pageTexts = (): string[] =>
  PAGES.flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: 'utf8' })
      .filter((name) => /\.tsx?$/.test(name))
      .flatMap((name) =>
        textsOf(name, readFileSync(join(folder, name), 'utf8'))
      )
  )

describe('no sentence promises more than the page has read', () => {
  it('says that money is safe, or that tips still settle, only in the listed sentences', () => {
    const texts = [...pageTexts(), ...sharedTexts()]
    // The sentence for earnings that did not load is among what is read.
    expect(texts).toContain(
      'Your earnings are unavailable right now. They come back on their own.'
    )
    expect(
      [...new Set(texts.filter((text) => PROMISES.test(text)))].sort()
    ).toEqual(Object.values(ALLOWED).flat().sort())
  })

  it('finds a promise in a string and in an element’s text', () => {
    const texts = textsOf(
      'sample.tsx',
      `const a = 'Your balance is safe, and tips you already sent still settle.'
       const b = <p>It is unavailable right now; nothing is lost.</p>
       const c = 'Your earnings are unavailable right now.'`
    )
    expect(texts.filter((text) => PROMISES.test(text))).toHaveLength(2)
  })
})
