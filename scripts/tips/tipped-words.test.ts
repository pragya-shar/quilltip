/// <reference types="vite/client" />
/**
 * The words a line tip was for (`activity.mine`): a list row gets a short
 * form, and a receipt gets all of them, whoever opens it.
 */
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { api } from '../../convex/_generated/api'
import { PASSAGE_PREVIEW_CHARS } from '../../convex/lib/moneyViews'
import { activityItemOf } from '../../lib/payments/views'
import { TIPPER } from '../chain/fixtures'
import { TAB } from '../chain/tab-kit'
import { SENTENCES } from '../counts/fixtures'
import {
  EPOCH,
  as,
  loopWorld as emptyWorld,
  tip,
  type LoopWorld,
} from './loop-kit'

beforeEach(() => {
  vi.stubEnv('CHAIN_EPOCH', EPOCH)
  vi.stubEnv('TAB_CONTRACT_ID', TAB)
  return () => vi.unstubAllEnvs()
})

/** One reader whose own list the server gives, as with a proved wallet. */
async function world() {
  const w = await emptyWorld(1)
  await w.t.run(async (ctx) => {
    await ctx.db.patch(w.readers[0]!, {
      stellarAddress: TIPPER,
      stellarAddressVerifiedAt: 1,
      stellarAddressVerifiedNetwork: 'Test SDF Network ; September 2015',
    })
    await ctx.db.patch(w.accounts[0]!, {
      readerAddress: TIPPER,
      tabContractId: TAB,
    })
  })
  return w
}

/** The newest tip as its writer and its reader get it. */
async function newest(w: LoopWorld) {
  const page = { numItems: 1, cursor: null }
  const of = async (role: 'reader' | 'writer') =>
    (
      await as(w.t, role === 'writer' ? w.writer : w.readers[0]!).query(
        api.activity.mine,
        { role, paginationOpts: page }
      )
    ).page[0]!
  return [await of('writer'), await of('reader')]
}

/** A tip for `words`, exactly as they were stored. */
async function tipFor(w: LoopWorld, words: string) {
  const { rowId } = await tip(w, { reader: 0, sentence: 0 })
  await w.t.run((ctx) => ctx.db.patch(rowId, { highlightText: words } as never))
}

describe('the words a tip was for', () => {
  test('a common sentence is sent once, whole', async () => {
    const w = await world()
    await tip(w, { reader: 0, sentence: 0 })
    for (const entry of await newest(w)) {
      expect(entry.passage).toBe(SENTENCES[0]!.text)
      expect(entry).not.toHaveProperty('passageWhole')
      expect(activityItemOf(entry, 0)).not.toHaveProperty('passageWhole')
    }
  })

  test('a tip for the article has no words', async () => {
    const w = await world()
    await tip(w, { reader: 0 })
    for (const entry of await newest(w)) {
      expect(entry.passage).toBeNull()
      expect(entry).not.toHaveProperty('passageWhole')
    }
  })

  test('a long passage is short in its row, and all of it goes to its receipt', async () => {
    const w = await world()
    const line = 'He counted the coins twice before he let us go across. '
    // The longest passage a tip can name.
    const words = line.repeat(100).slice(0, 5_000)
    await tipFor(w, words)
    for (const entry of await newest(w)) {
      expect(entry.passage).toHaveLength(PASSAGE_PREVIEW_CHARS)
      expect(entry.passage!.endsWith('…')).toBe(true)
      expect(entry.passageWhole).toBe(words.trim())
      expect(activityItemOf(entry, 0).passageWhole).toBe(words.trim())
    }
  })

  test('the whole goes along from the first character the row leaves out', async () => {
    const w = await world()
    await tipFor(w, 'a'.repeat(PASSAGE_PREVIEW_CHARS))
    for (const entry of await newest(w))
      expect(entry).not.toHaveProperty('passageWhole')
    await tipFor(w, 'a'.repeat(PASSAGE_PREVIEW_CHARS + 1))
    for (const entry of await newest(w))
      expect(entry.passageWhole).toHaveLength(PASSAGE_PREVIEW_CHARS + 1)
  })
})
