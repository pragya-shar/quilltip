/**
 * A tab that another account opened first: when the draft's writer then
 * signs in there, their account's first copy is heard as a first copy, and
 * what they type reaches their account.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DraftSession, type SessionOptions } from '../../lib/drafts/session'
import { documentWords } from '../../lib/drafts/documentText'
import type { DeviceStore } from '../../lib/drafts/deviceStore'
import { newLocalId } from '../../lib/drafts/record'
import { clearSyncedRecords } from '../../lib/drafts/maintenance'
import { toAccountRow } from '../../hooks/write/accountPort'
import { FakeAccount, MemoryStorage, doc, freshStore } from './helpers'

async function settle() {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r))
}
async function tick(ms: number) {
  await settle()
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

type Device = { store: DeviceStore; storage: MemoryStorage }
async function device(): Promise<Device> {
  const storage = new MemoryStorage()
  const { store } = await freshStore(storage)
  return { store, storage }
}
const opts = (
  d: Device,
  userId: string | null,
  account: FakeAccount | null,
  over: Partial<SessionOptions> = {}
): SessionOptions => ({
  store: d.store,
  storage: d.storage,
  userId,
  account,
  ...over,
})

async function savedDraft(
  d: Device,
  a: FakeAccount,
  user: string,
  text: string
) {
  const s = await DraftSession.open(opts(d, user, a), {
    kind: 'local',
    localId: newLocalId(),
  })
  s.change({ title: 'River', doc: doc(text) })
  await tick(2_500)
  expect(s.status.kind).toBe('saved')
  return s
}

describe('another account first, then the writer, in one tab', () => {
  async function leftByA2() {
    const d = await device()
    const accountA = new FakeAccount('uA')
    const s = await savedDraft(d, accountA, 'uA', 'A wrote this.')
    accountA.mode = 'hang'
    s.change({ doc: doc('A wrote this. Not yet saved.') })
    await tick(2_500)
    await s.close()
    await clearSyncedRecords(d.store, d.storage)
    const [record] = await d.store.list()
    return { d, accountA, record: record!, serverId: s.serverId! }
  }

  for (const bFirst of [true, false])
    it(`${bFirst ? 'B opened A’s address in this tab first' : 'A opens the address'}, A signed in: A’s words reach A’s account`, async () => {
      const { d, accountA, serverId } = await leftByA2()
      accountA.mode = 'ok'
      const accountB = new FakeAccount('uB')
      const tab = await DraftSession.open(
        bFirst ? opts(d, 'uB', accountB) : opts(d, 'uA', accountA),
        { kind: 'account', serverId }
      )
      if (bFirst) {
        await tab.applyAccountRow(toAccountRow(null, 'uB'))
        await settle()
        // B's sign-in ends; A signs in in the same tab.
        tab.setAccount(null, null)
        tab.setAccount('uA', accountA)
      }
      expect(tab.foreign).toBe(false)
      await tab.applyAccountRow(accountA.row(serverId))
      await tick(5_000)
      tab.change({ doc: doc('A wrote this. Not yet saved. And more.') })
      await tick(5_000)
      const texts = [...accountA.rows.values()].map((r) =>
        documentWords(r.content)
      )
      expect(texts).toEqual(['A wrote this. Not yet saved. And more.'])
    })
})
