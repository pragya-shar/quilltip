/**
 * The account as the saving model needs it, and its refusals as errors:
 * shapes and classes only, with nothing that touches the device, so the
 * desk and the editor's first paint can name them without loading the
 * device store.
 */
import type { JSONContent } from '@tiptap/core'
import type { LimitName } from './limits'
import type { KeptFields } from './record'

export type SaveRequest = {
  localId: string
  /** null: create a draft. */
  id: string | null
  /** For an update, the account's `updatedAt` this text started from: the
   * account refuses the update when its copy has moved on. Never null for
   * an update. */
  baseUpdatedAt: number | null
  /** For a create, this device's id for the draft: a create sent again
   * returns the draft the first one made. */
  clientId: string | null
  title: string
  content: JSONContent
  /** When set, the account refuses the save unless this account is signed in. */
  forAccount?: string
}

/** The draft's id and the account's `updatedAt` after the save (the base
 * for the next update), and whether this call made the draft: false for an
 * update, and for a create whose client id the account already knew, when
 * the draft may hold an earlier create's words or a change made since. */
export type SaveResult = { id: string; updatedAt: number; created: boolean }

export type AccountPort = {
  save(request: SaveRequest): Promise<SaveResult>
  /** The account's copy now (null: not this writer's draft), read when the
   * base for an update is not known. Throws when it cannot be read. */
  readRow?(serverId: string): Promise<AccountRow | null>
}

/** The account refused: the draft changed since this text's base. */
export class DraftChangedError extends Error {
  constructor(readonly updatedAt: number | null = null) {
    super('The draft changed somewhere else')
  }
}
/** The account has no such draft for this writer. */
export class DraftGoneError extends Error {
  constructor() {
    super('The draft is not in this account')
  }
}
/** The article is published and cannot be saved as a draft. */
export class DraftLockedError extends Error {
  constructor() {
    super('The article is published')
  }
}
/** The account refused these words as they are (too large, a title too
 * long): sending them again cannot work until they change. */
export class DraftRefusedError extends Error {
  constructor(readonly limit: LimitName) {
    super(`The account refused the draft (${limit})`)
  }
}

/** The account says no one is signed in: the session ended (it expired,
 * or the writer signed out elsewhere). Sending again cannot work until
 * they sign in. */
export class SignedOutError extends Error {
  constructor() {
    super('The account says no one is signed in')
  }
}
/** The account says another account is signed in now: nothing was saved,
 * and sending again cannot work until the right account is back. */
export class WrongAccountError extends Error {
  constructor() {
    super('The browser is signed in to another account')
  }
}
/** The account refused the request itself (`base-required`,
 * `invalid-client-id`): a fault in this code, not in the words. Sending it
 * again cannot work. */
export class SaveFaultError extends Error {
  constructor(readonly code: string) {
    super(`The account refused the save (${code})`)
  }
}

/** The account's copy of a draft, as a subscription delivers it. */
export type AccountRow = {
  id: string
  authorId: string
  title: string
  content: JSONContent | null
  updatedAt: number
  published: boolean
  /** Compared with the earlier editor's backup only. */
  kept: KeptFields
}
