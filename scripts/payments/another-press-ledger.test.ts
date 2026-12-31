// @vitest-environment happy-dom
/**
 * Two presses of one tip hold the same prepare, so they sign the same receipt.
 * The older one hears that a newer press has the tip while nobody knows yet
 * how the newer one ends. The real signer, key store and ledger, with a
 * stand-in tab server: the newer press is exactly one tip, and the key goes on.
 */
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  FakeTabServer,
  PASSPHRASE,
  READER,
  SCOPE,
  TAB,
  WRITER_G,
} from '../tab/helpers'
import { createLocalLedger, createSessionKeyStore } from '@/lib/stellar/v2/tab'
import { bytesToHex } from '@/lib/stellar/v2/tab/bytes'
import { articleId, articleRef } from '@/lib/stellar/v2/ids'
import type { SubmitTipArgs, SubmittedTabTip } from '@/lib/stellar/v2/tab'
import { createSigner } from '@/lib/payments/live/signer'
import { maxAmountFor } from '@/lib/payments/signBounds'
import type { OutboxEntry } from '@/lib/payments/outbox'

const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const PRICE = 0.127328
const KEY = 0
const AMOUNT = (maxAmountFor(100, PRICE) * BigInt(10)) / BigInt(11)
const ARTICLE = bytesToHex(articleId(WRITER_G, articleRef('article-1')))
const refusal = (code: string) =>
  Object.assign(new Error(code), { data: { code, message: null } })

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory()
  vi.stubEnv('NEXT_PUBLIC_TAB_CONTRACT_ID', TAB)
  vi.stubEnv('NEXT_PUBLIC_NETWORK_PASSPHRASE', PASSPHRASE)
  vi.stubEnv('NEXT_PUBLIC_TOKEN_CONTRACT_ID', '')
  localStorage.clear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  localStorage.clear()
})

const entryOf = (requestId: string): OutboxEntry => ({
  requestId,
  userId: 'reader-user',
  articleId: 'article-1',
  passage: null,
  amountCents: 100,
  estimate: '0',
  priceUsd: PRICE,
  priceToken: TOKEN,
  payTo: WRITER_G,
  createdAt: Date.now(),
  meta: { articleTitle: 'A', writerName: 'W', href: null },
})

async function world() {
  const keys = createSessionKeyStore()
  const key = await keys.generate(SCOPE)
  await keys.bindKeyIds(SCOPE, [{ keyId: KEY, publicKey: key.info.publicKey }])
  const server = new FakeTabServer(new Map([[KEY, key.info.publicKey]]))
  const closed: string[] = []
  const prepare = () =>
    server.prepare({
      keyId: KEY,
      amount: AMOUNT,
      writer: WRITER_G,
      articleId: ARTICLE,
    })
  const press = (
    requestId: string,
    prepareTip: () => ReturnType<typeof prepare>,
    submitTip: (args: SubmitTipArgs) => Promise<SubmittedTabTip>,
    closes: true | 'another-press' = true
  ) =>
    // Each tab has a signer of its own over the same browser storage.
    createSigner(READER).send(entryOf(requestId), KEY, {
      prepareTip: async () => prepareTip(),
      submitTip,
      newRequestId: () => `${requestId}-next`,
      saveSubmit: () => true,
      noteSignBase: () => true,
      renameRequest: () => {},
      releasePrepare: async () => {
        if (closes === true) closed.push(requestId)
        return closes
      },
      sleep: async () => {},
    })
  const pair = () => [...server.pairs.values()][0]
  return { server, prepare, press, pair, closed }
}

it.each([
  ['by the answer to its tip', 'its answer comes', 'TAB_ANOTHER_PRESS', false],
  ['by that answer', 'its answer never comes', 'TAB_ANOTHER_PRESS', true],
  [
    'as it closes a refused tip',
    'its answer comes',
    'TAB_PREPARE_EXPIRED',
    false,
  ],
  ['at that closing', 'its answer never comes', 'TAB_PREPARE_EXPIRED', true],
])(
  'the older press is told of the newer one %s, before that is accepted, and %s: one tip, and the key goes on',
  async (_way, _answer, code, lost) => {
    const { server, prepare, press, pair, closed } = await world()
    const row = prepare()
    // The older press has signed, and its submit is on its way.
    let tellOlder!: () => void
    let olderLeft!: () => void
    const left = new Promise<void>((resolve) => (olderLeft = resolve))
    const older = press(
      'req-1',
      () => row,
      () =>
        new Promise((_resolve, reject) => {
          tellOlder = () => reject(refusal(code))
          olderLeft()
        }),
      'another-press'
    )
    await left
    // The newer one has the same prepare, and signs it.
    let olderEnd: unknown
    const newer = await press(
      'req-1',
      () => server.prepareAgain(row.prepareId),
      async (args) => {
        const accepted = server.submit(args)
        // Before its answer is here, the older one hears of it.
        if (olderEnd === undefined) {
          tellOlder()
          olderEnd = await older
        }
        if (lost) throw new Error('no answer')
        return accepted
      }
    )
    expect(olderEnd).toMatchObject({
      kind: 'refused',
      code: 'TAB_ANOTHER_PRESS',
    })
    expect(newer.kind).toBe(lost ? 'unconfirmed' : 'accepted')
    // The older one closed nothing: the prepare is the newer one's.
    expect(closed).toEqual([])
    expect(pair()).toMatchObject({ seq: 1, cumulative: AMOUNT })

    // The next tip to the same writer, with the same key.
    const next = await press('req-2', prepare, async (args) =>
      server.submit(args)
    )
    expect(next.kind).toBe('accepted')
    expect(pair()).toMatchObject({ seq: 2, cumulative: AMOUNT * BigInt(2) })
    const [record] = await createLocalLedger().list(SCOPE, KEY)
    expect(record).toMatchObject({ mismatchAt: null, committed: { seq: 2 } })
    expect((await createSessionKeyStore().list(SCOPE))[0]!.info).toMatchObject({
      unusable: null,
    })
  }
)
