'use client'

import { createContext, useContext } from 'react'
import type { PressEnd, PromptStep } from './flow'
import type { MyPasskeys, BackupAnswer } from '@/lib/passkey/backupAnswers'

/** The signed-in person's passkeys, with whose they are: an answer is only
 * ever its own reader's. */
export type PasskeysRead =
  | { status: 'loading' }
  | { status: 'unread' }
  | { status: 'ready'; reader: string; mine: MyPasskeys }

export type PasskeysSource = {
  usePasskeys(): PasskeysRead
  /** Gets what a prompt needs before its button is pressed, so the prompt
   * opens inside the press. Changes nothing on the account. */
  ready(step: PromptStep): void
  /** Called inside the press. `signal` ends an open prompt; it never takes
   * back what was approved. Never rejects. */
  press(step: PromptStep, signal: AbortSignal): Promise<PressEnd>
  /** Reads the account now: the plan for removing the other passkey, or how
   * an open change stands. Null: no clear answer. Never rejects. */
  look(): Promise<BackupAnswer | null>
  signIn(): void
}

/** Until the server's own functions exist: nothing is read and nothing can be
 * asked for. No row leads to the sheet then. */
export const unwiredPasskeys: PasskeysSource = {
  usePasskeys: () => ({ status: 'unread' }),
  ready: () => {},
  press: async () => ({ end: 'silent' }),
  look: async () => null,
  signIn: () => {},
}

export const PasskeysSourceContext =
  createContext<PasskeysSource>(unwiredPasskeys)

export const usePasskeysSource = () => useContext(PasskeysSourceContext)
