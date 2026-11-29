/// <reference types="vite/client" />
/**
 * `tabs.checkTipRequests`: what the server knows about a reader's tip by its
 * request id, for a device that lost the answer to a submit. Accepted (with
 * the receipt's own facts), open, closed only past the window and its
 * margin, none, and nothing about another reader's tip.
 */
import { convexTest } from 'convex-test'
import { describe, expect, it, vi } from 'vitest'
import schema from '../../convex/schema'
import { api } from '../../convex/_generated/api'
import { TAB_PREPARE_TTL_MS } from '../../convex/lib/chain/tabLedger'
import { TIP_CLOSED_MARGIN_MS } from '../../convex/lib/chain/tipRequestState'
import {
  HIGHLIGHT,
  T0,
  as,
  modules,
  prepare,
  seed,
  submit,
  withTabEnv,
} from './tab-kit'

withTabEnv()

describe('checkTipRequests', () => {
  it('answers accepted with the receipt’s facts after a submit whose reply was lost', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, {
      requestId: 'lost-1',
      cents: 25,
      highlight: HIGHLIGHT,
    })
    // Accepted on the server; the device never saw the answer.
    await submit(t, s, p)
    const [answer] = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['lost-1'] }
    )
    expect(answer).toMatchObject({
      requestId: 'lost-1',
      state: 'accepted',
      receipt: {
        articleId: s.articleId,
        amountCents: 25,
        passage: {
          startOffset: HIGHLIGHT.startOffset,
          endOffset: HIGHLIGHT.endOffset,
        },
        writerName: expect.any(String),
        articleTitle: expect.any(String),
      },
    })
  })

  it('answers open inside the window, closed only after the window and its margin', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const at = Date.now()
    await prepare(t, s, { requestId: 'kept-1' })
    const check = async () =>
      (
        await as(t, s.readerId).mutation(api.tabs.checkTipRequests, {
          requestIds: ['kept-1'],
        })
      )[0]!.state
    expect(await check()).toBe('open')
    vi.setSystemTime(at + TAB_PREPARE_TTL_MS + 1)
    // The window ended, but a submit already running may still finish.
    expect(await check()).toBe('open')
    vi.setSystemTime(at + TAB_PREPARE_TTL_MS + TIP_CLOSED_MARGIN_MS + 1_000)
    expect(await check()).toBe('closed')
    vi.setSystemTime(T0)
  })

  it('answers none for an id nothing was prepared under', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const answers = await as(t, s.readerId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['never-prepared'] }
    )
    expect(answers).toEqual([{ requestId: 'never-prepared', state: 'none' }])
  })

  it('tells another account nothing about a reader’s tip', async () => {
    const t = convexTest(schema, modules)
    const s = await seed(t)
    const p = await prepare(t, s, { requestId: 'theirs-1' })
    await submit(t, s, p)
    const answers = await as(t, s.authorId).mutation(
      api.tabs.checkTipRequests,
      { requestIds: ['theirs-1'] }
    )
    expect(answers).toEqual([{ requestId: 'theirs-1', state: 'unknown' }])
  })

  it('refuses a caller who is not signed in', async () => {
    const t = convexTest(schema, modules)
    await seed(t)
    await expect(
      t.mutation(api.tabs.checkTipRequests, { requestIds: ['x'] })
    ).rejects.toThrow()
  })
})
