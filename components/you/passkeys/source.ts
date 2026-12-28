'use client'

import { createContext } from 'react'
import type { Look, Looked, PressEnd, Ready } from './flow'
import type { Ask, Prepared, Standing } from './prepared'
import type { MyPasskeys } from '@/lib/passkey/backupAnswers'

/** The signed-in person's passkeys, with whose they are: an answer is only
 * ever its own reader's. */
export type PasskeysRead =
  | { status: 'loading' }
  /** The read failed, or gave nothing to show. */
  | { status: 'unread' }
  /** This session was not made with a passkey of the account, so it neither
   * shows nor changes them. */
  | { status: 'no-passkey-used' }
  | { status: 'ready'; reader: string; mine: MyPasskeys }

/** The account at the server and in this browser. It keeps nothing that was
 * prepared: each answer carries all of it, and the sheet hands it back. Where
 * `signal` has ended, nobody waits for the answer any more, and nothing that
 * was not sent yet is sent. */
export type PasskeysSource = {
  usePasskeys(): PasskeysRead
  /** Gets what a prompt needs before its button is pressed, so the prompt
   * opens inside the press. Changes nothing on the account. `held` is what
   * answered the same ask before: it is given back while it holds. Never
   * rejects. */
  ready(ask: Ask, held: Prepared | null, signal: AbortSignal): Promise<Ready>
  /** Called inside the press. `signal` ends an open prompt; it never takes
   * back what was approved. Never rejects. */
  press(held: Prepared, signal: AbortSignal): Promise<PressEnd>
  /** Reads the account on the network. Never rejects. */
  look(at: Look, signal: AbortSignal): Promise<Looked>
  /** Nobody will approve this any more. What was approved stays. */
  letGo(it: Standing): void
  /** Ends this session. Only one made with a passkey goes on here. */
  useSignOut(): () => Promise<void>
}

/** Null: the signed-in person's own (`useLivePasskeys`). A fixture gives its
 * own. */
export const PasskeysSourceContext = createContext<PasskeysSource | null>(null)
