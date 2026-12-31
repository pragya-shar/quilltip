/**
 * `parseTipFields`, the first tip's fields a gift ask carries: only the
 * object's own fields count, whatever its JSON held.
 */
import { jsonToConvex } from 'convex/values'
import { describe, expect, it } from 'vitest'
import { parseTipFields } from '../../convex/lib/chain/tipArgs'

const TIP = { requestId: 'req-1', articleId: 'article-1', amountCents: 100 }
const PASSAGE = { text: 'a line', startOffset: 0, endOffset: 6 }

/** The arguments as the server decodes them from the wire. */
const decoded = (json: string) => jsonToConvex(JSON.parse(json))

describe('parseTipFields', () => {
  it('takes a tip, with or without a passage', () => {
    expect(parseTipFields(TIP)).toEqual(TIP)
    expect(parseTipFields({ ...TIP, highlight: PASSAGE })).toEqual({
      ...TIP,
      highlight: PASSAGE,
    })
    expect(parseTipFields({ ...TIP, highlight: null })).toEqual({
      ...TIP,
      highlight: null,
    })
    expect(parseTipFields(decoded(JSON.stringify(TIP)))).toEqual(TIP)
  })

  it('takes the press with the first press of its tip and its other id', () => {
    const press = {
      pressId: 'a',
      firstPressId: 'b',
      replacesRequestId: 'c',
      seenRevision: null,
    }
    expect(parseTipFields({ ...TIP, ...press })).toEqual({ ...TIP, ...press })
    for (const name of ['pressId', 'firstPressId', 'replacesRequestId'])
      expect(parseTipFields({ ...TIP, ...press, [name]: 1 })).toBeNull()
  })

  it('refuses a field the tip does not have', () => {
    expect(parseTipFields({ ...TIP, extra: 1 })).toBeNull()
    expect(
      parseTipFields({ ...TIP, highlight: { ...PASSAGE, extra: 1 } })
    ).toBeNull()
  })

  it('reads no field through a __proto__ key', () => {
    const viaProto = decoded(`{"__proto__":${JSON.stringify(TIP)}}`)
    // The decoder set the prototype: the fields are there, but not own.
    expect((viaProto as { requestId?: unknown }).requestId).toBe('req-1')
    expect(Object.keys(viaProto as object)).toEqual([])
    expect(parseTipFields(viaProto)).toBeNull()
    const passageViaProto = decoded(
      `{"requestId":"req-1","articleId":"article-1","amountCents":100,` +
        `"highlight":{"__proto__":${JSON.stringify(PASSAGE)}}}`
    )
    expect(parseTipFields(passageViaProto)).toBeNull()
    const partly = decoded(
      `{"requestId":"req-1","articleId":"article-1",` +
        `"__proto__":{"amountCents":100}}`
    )
    expect(parseTipFields(partly)).toBeNull()
  })

  it('reads no field set on every object', () => {
    const shared = Object.prototype as Record<string, unknown>
    shared.amountCents = 100
    try {
      expect(
        parseTipFields({ requestId: 'req-1', articleId: 'article-1' })
      ).toBeNull()
    } finally {
      delete shared.amountCents
    }
  })
})
