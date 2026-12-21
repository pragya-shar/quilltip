import { describe, expect, it } from 'vitest'
import {
  checkEarlierTip,
  prepareTip,
  releasePrepare,
  serverKey,
  submitTip,
} from '../../e2e/fixtures/tab-ui/backend'
import { seedScenario } from '../../e2e/fixtures/tab-ui/scenarios'

function start() {
  const state = seedScenario('tip-two-tabs')
  const keyId = 0
  state.tab = { ...state.tab!, keys: [serverKey(keyId, '00'.repeat(32))] }
  const args = {
    articleId: 'article',
    amountCents: 25,
    keyId,
    requestId: 'one',
  }
  const first = prepareTip(state, args)
  const next = { ...args, requestId: 'two' }
  return { state, args, first, next }
}

describe('the quick tip fixture follows prepare and release on the server', () => {
  it('rejects a released prepare and a late submit by their own codes', () => {
    const { state, args, first } = start()
    releasePrepare(state, {
      requestId: args.requestId,
      prepareId: first.prepareId,
    })
    expect(checkEarlierTip(state, args.requestId)).toBe('closed')
    expect(() => prepareTip(state, args)).toThrow('TAB_PREPARE_EXPIRED')
    expect(() =>
      submitTip(
        state,
        { prepareId: first.prepareId, receipt: first.receipt, signature: '' },
        () => {}
      )
    ).toThrow('TAB_PREPARE_NOT_FOUND')
  })
  it('covers the reconciliation margin and retires a sequence already used by another amount', () => {
    const { state, first, next } = start()
    state.prepared[first.prepareId]!.expiresAt = Date.now() - 10_000
    expect(() => prepareTip(state, next)).toThrow(
      expect.objectContaining({
        code: 'TAB_TIP_PENDING',
        earlierRequestId: 'one',
      })
    )
    state.pairs[first.keyId + '|' + first.writer] = {
      seq: first.seq,
      cumulative: first.amount,
      leaves: ['00'.repeat(32)],
    }
    expect(checkEarlierTip(state, 'one')).toBe('open')
    expect(prepareTip(state, next).seq).toBe(2)
    expect(state.prepared[first.prepareId]?.released).toBe(true)
    expect(checkEarlierTip(state, 'one')).toBe('closed')
  })
  it('ends the observation when an abandoned prepare ages out', () => {
    const { state, first } = start()
    state.prepared[first.prepareId]!.expiresAt = Date.now() - 61_000
    expect(checkEarlierTip(state, 'one')).toBe('closed')
  })
  it('holds only this choice while receipt evidence is missing and the deadline is live', () => {
    const { state, first, next } = start()
    state.accepted[first.prepareId] = {
      receiptId: 'missing',
    } as (typeof state.accepted)[string]
    expect(() => prepareTip(state, next)).toThrow('TAB_TIP_PENDING')
    expect(
      prepareTip(state, { ...next, requestId: 'other', amountCents: 10 })
    ).toBeTruthy()
    state.prepared[first.prepareId]!.expiresAt = Date.now() - 61_000
    expect(prepareTip(state, next)).toBeTruthy()
  })
  it('links a refresh only while its successor belongs to this reader', () => {
    const { state, first, next } = start()
    const fresh = prepareTip(state, { ...next, replacesRequestId: 'one' })
    expect(checkEarlierTip(state, 'one')).toEqual({
      replacedByRequestId: 'two',
    })
    expect(checkEarlierTip(state, 'two')).toBe('open')
    state.prepared[fresh.prepareId]!.readerAddress = 'another'
    expect(checkEarlierTip(state, 'one')).toBe('unknown')
    delete state.prepared[fresh.prepareId]
    expect(checkEarlierTip(state, 'one')).toBe('unknown')
    expect(state.prepared[first.prepareId]?.released).toBe(true)
  })

  it('allows another line without displacing the original prepare', () => {
    const { state, first, next } = start()
    expect(
      prepareTip(state, {
        ...next,
        highlight: { text: 'Line', startOffset: 0, endOffset: 4 },
      })
    ).toBeTruthy()
    expect(state.prepared[first.prepareId]?.released).toBeFalsy()
  })
  it('resumes the same saved replacement but never a second one', () => {
    const { state, args, first, next } = start()
    releasePrepare(state, {
      requestId: args.requestId,
      prepareId: first.prepareId,
    })
    const resume = { ...next, replacesRequestId: args.requestId }
    const fresh = prepareTip(state, resume)
    expect(prepareTip(state, resume).prepareId).toBe(fresh.prepareId)
    releasePrepare(state, {
      requestId: next.requestId,
      prepareId: fresh.prepareId,
    })
    expect(() => prepareTip(state, { ...resume, requestId: 'three' })).toThrow(
      expect.objectContaining({
        code: 'TAB_TIP_PENDING',
        earlierRequestId: 'two',
      })
    )
  })
})
