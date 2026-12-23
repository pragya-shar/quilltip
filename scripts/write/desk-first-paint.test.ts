import { describe, expect, it } from 'vitest'
import { DESK_EMPTY_SCRIPT } from '@/components/write/DeskFirstPaint'
import {
  DESK_EMPTY_ATTR,
  DRAFTS_HERE_KEY,
  markDraftsHere,
} from '@/lib/drafts/draftsHere'
import {
  DRAFTS_DB,
  DRAFTS_STORE,
  EMERGENCY_KEY,
  LEGACY_BACKUP_KEY,
  OWN_EMERGENCY_KEY,
  forkTitle,
  newLocalId,
  type DraftRecord,
} from '@/lib/drafts/record'
import {
  AUTH_TOKEN_PREFIX,
  PRE_PAINT_SCRIPT,
  SESSION_ATTR,
} from '@/shell/prePaint'
import { openDeviceStore } from '@/lib/drafts/deviceStore'
import { doc, freshStore } from './helpers'

/** A browser's storage over a record. */
function storage(items: Record<string, string>) {
  return {
    get length() {
      return Object.keys(items).length
    },
    key: (i: number) => Object.keys(items)[i] ?? null,
    getItem: (key: string) => items[key] ?? null,
    setItem: (key: string, value: string) => void (items[key] = value),
    removeItem: (key: string) => void delete items[key],
  } as unknown as Storage
}

/** Runs the shell's pre-paint script, then the desk's, as the page does, and
 * says whether the desk may show itself empty at once. */
function drawnEmpty(items: Record<string, string>, search = '') {
  const attrs = new Map<string, string>()
  const document = {
    documentElement: {
      dataset: {} as Record<string, string>,
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      getAttribute: (name: string) => attrs.get(name) ?? null,
    },
  }
  for (const script of [PRE_PAINT_SCRIPT, DESK_EMPTY_SCRIPT])
    new Function('localStorage', 'document', 'location', script)(
      storage(items),
      document,
      { search }
    )
  expect(attrs.get(SESSION_ATTR)).toBe(
    Object.keys(items).some((key) => key.startsWith(AUTH_TOKEN_PREFIX))
      ? 'held'
      : undefined
  )
  return attrs.has(DESK_EMPTY_ATTR)
}

describe('the desk before its first paint', () => {
  it('is empty at once for a browser that keeps nothing', () => {
    expect(drawnEmpty({})).toBe(true)
    expect(drawnEmpty({ theme: 'dark', 'quilltip:other': '1' })).toBe(true)
  })

  it.each([
    ['a session', { [`${AUTH_TOKEN_PREFIX}_x`]: 'token' }],
    ['a draft', { [DRAFTS_HERE_KEY]: '1' }],
    ['the emergency copy of a draft', { [EMERGENCY_KEY]: '{}' }],
    [
      'only a second draft’s own emergency copy',
      { theme: 'dark', [`${OWN_EMERGENCY_KEY}l-1`]: '{}' },
    ],
    ['the earlier editor’s backup', { [LEGACY_BACKUP_KEY]: '{}' }],
  ])('says it is loading in a browser that holds %s', (_, items) => {
    expect(drawnEmpty(items as Record<string, string>)).toBe(false)
  })

  it('says it is loading where a sign-in may be coming back', () => {
    expect(drawnEmpty({}, '?code=123')).toBe(false)
  })

  it('never throws, and marks nothing, with storage blocked', () => {
    const attrs: string[] = []
    const document = {
      documentElement: {
        getAttribute: () => null,
        setAttribute: (name: string) => attrs.push(name),
      },
    }
    const blocked = {
      getItem() {
        throw new Error('blocked')
      },
    }
    new Function('localStorage', 'document', 'location', DESK_EMPTY_SCRIPT)(
      blocked,
      document,
      { search: '' }
    )
    expect(attrs).toEqual([])
  })
})

describe('the mark of drafts in this browser', () => {
  it('is set, is taken away, and holds no words', () => {
    const items: Record<string, string> = {}
    markDraftsHere(storage(items), true)
    expect(items).toEqual({ [DRAFTS_HERE_KEY]: '1' })
    expect(drawnEmpty(items)).toBe(false)
    markDraftsHere(storage(items), false)
    expect(items).toEqual({})
  })

  const id = newLocalId()
  const draft = (over: Partial<DraftRecord> = {}): DraftRecord => ({
    localId: id,
    serverId: null,
    ownerId: null,
    title: 'A small thing',
    doc: doc('The kettle knows before I do.'),
    rev: 1,
    baseUpdatedAt: null,
    baseFingerprint: null,
    shareLine: null,
    savedAt: 1,
    syncedRev: null,
    ...over,
  })

  it('is set by each draft the store writes, also after a desk elsewhere read none', async () => {
    const { store, storage: local } = await freshStore()
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBeNull()
    expect((await store.write(draft(), null)).ok).toBe(true)
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBe('1')
    // The desk in another tab read the store before these words were in it.
    markDraftsHere(local, false)
    expect((await store.write(draft({ rev: 2 }), 1)).ok).toBe(true)
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBe('1')
  })

  it('is set by a draft put with others and by a copy kept beside one, not by a removal', async () => {
    const { store, storage: local } = await freshStore()
    expect(await store.commit({ put: [draft()] })).toBe(true)
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBe('1')
    markDraftsHere(local, false)
    expect(
      await store.keep(
        draft({ localId: newLocalId(), title: 'Beside it' }),
        undefined
      )
    ).not.toBeNull()
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBe('1')
    markDraftsHere(local, false)
    expect(await store.commit({ remove: [{ localId: id }] })).toBe(true)
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBeNull()
  })

  it('is set before the emergency copy goes, when its words are kept as a copy', async () => {
    const { store, storage: local, idb } = await freshStore()
    // The store holds one version; the slot holds another tab's.
    await store.write(draft({ rev: 5, title: 'Stored' }), null)
    markDraftsHere(local, false)
    local!.setItem(
      EMERGENCY_KEY,
      JSON.stringify(draft({ rev: 2, title: 'Kept beside it' }))
    )
    const gone: (string | null)[] = []
    const removeItem = local!.removeItem.bind(local)
    local!.removeItem = (key) => {
      if (key === EMERGENCY_KEY) gone.push(local!.getItem(DRAFTS_HERE_KEY))
      removeItem(key)
    }
    const again = await openDeviceStore({ indexedDB: idb, storage: local })
    expect((await again.list()).map((r) => r.title).sort()).toEqual([
      forkTitle('Kept beside it'),
      'Stored',
    ])
    expect(gone).toEqual(['1'])
  })

  it('is set when an account copy without its owner becomes a draft of this device', async () => {
    const { storage: local, idb } = await freshStore()
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = idb.open(DRAFTS_DB)
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    await new Promise<void>((resolve, reject) => {
      const put = db.transaction(DRAFTS_STORE, 'readwrite')
      put.objectStore(DRAFTS_STORE).put(draft({ serverId: 'a00001' }))
      put.oncomplete = () => resolve()
      put.onerror = () => reject(put.error)
    })
    db.close()
    const again = await openDeviceStore({ indexedDB: idb, storage: local })
    expect(await again.list()).toHaveLength(1)
    expect(local?.getItem(DRAFTS_HERE_KEY)).toBe('1')
  })

  it('never throws without storage', () => {
    markDraftsHere(null, true)
    markDraftsHere(
      {
        setItem() {
          throw new Error('full')
        },
      } as unknown as Storage,
      true
    )
  })
})
