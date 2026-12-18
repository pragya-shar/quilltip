/**
 * A first tip's request from its gift ask (lib/payments/firstTipRequest.ts):
 * a send uses its id and prepare only for exactly the ask's tip, and the
 * prepare goes to one prepare of that id with the granted key.
 */
import { describe, expect, it } from 'vitest'
import { firstPrepares, sameFirstTip } from '../../lib/payments/firstTipRequest'
import type { FirstTipRequest, TipTarget } from '../../lib/payments/types'
import type { PreparedTabTip } from '../../lib/stellar/v2/tab/voucher'

const ARTICLE = 'a1' as TipTarget['articleId']
const LINE = { text: 'A line', startOffset: 4, endOffset: 10 }
const request = (over: Partial<FirstTipRequest> = {}): FirstTipRequest => ({
  requestId: 'r1',
  articleId: ARTICLE,
  amountCents: 100,
  highlight: null,
  ...over,
})
const prepared = (keyId = 0) => ({ prepareId: 'p1', keyId }) as PreparedTabTip

describe('a send is the first tip only when it is the same tip', () => {
  it('the same article and amount, with no line', () => {
    expect(
      sameFirstTip(request(), { kind: 'article', articleId: ARTICLE }, 100)
    ).toBe(true)
  })

  it('another amount, another article, or a line where the ask had none: not the same', () => {
    expect(
      sameFirstTip(request(), { kind: 'article', articleId: ARTICLE }, 200)
    ).toBe(false)
    expect(
      sameFirstTip(
        request(),
        { kind: 'article', articleId: 'a2' as TipTarget['articleId'] },
        100
      )
    ).toBe(false)
    expect(
      sameFirstTip(
        request(),
        { kind: 'passage', articleId: ARTICLE, passage: LINE },
        100
      )
    ).toBe(false)
  })

  it('a line: the same only with the same text, offsets and container paths', () => {
    const ask = request({ highlight: LINE })
    const at = (passage: typeof LINE & { startContainerPath?: string }) =>
      sameFirstTip(ask, { kind: 'passage', articleId: ARTICLE, passage }, 100)
    expect(at(LINE)).toBe(true)
    expect(at({ ...LINE, endOffset: 11 })).toBe(false)
    expect(at({ ...LINE, text: 'A lime' })).toBe(false)
    expect(at({ ...LINE, startContainerPath: '0/1' })).toBe(false)
    expect(
      sameFirstTip(ask, { kind: 'article', articleId: ARTICLE }, 100)
    ).toBe(false)
  })
})

describe('the prepare goes to one prepare of its id, with its key', () => {
  it('given once: a second prepare of the same id asks the server', () => {
    const held = firstPrepares()
    held.offer('r1', prepared())
    expect(held.take({ requestId: 'r1', keyId: 0 })).toEqual(prepared())
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
  })

  it('another id gets nothing, and the prepare stays for its own id', () => {
    const held = firstPrepares()
    held.offer('r1', prepared())
    expect(held.take({ requestId: 'r2', keyId: 0 })).toBeNull()
    expect(held.take({ requestId: 'r1', keyId: 0 })).toEqual(prepared())
  })

  it('another key gets nothing, and the prepare is dropped', () => {
    const held = firstPrepares()
    held.offer('r1', prepared(0))
    expect(held.take({ requestId: 'r1', keyId: 1 })).toBeNull()
    expect(held.take({ requestId: 'r1', keyId: 0 })).toBeNull()
  })
})
