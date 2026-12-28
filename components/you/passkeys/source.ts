'use client'

import { createContext } from 'react'
import type { Look, PressEnd, PromptStep, Ready } from './flow'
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
   * opens inside the press. Changes nothing on the account. Never rejects. */
  ready(step: PromptStep): Promise<Ready>
  /** Called inside the press. `signal` ends an open prompt; it never takes
   * back what was approved. Never rejects. */
  press(step: PromptStep, signal: AbortSignal): Promise<PressEnd>
  /** Reads the account on the network. `answer`: null, no clear answer;
   * `none`, nothing is open. `until`: the step it names can be approved until
   * then. Never rejects. */
  look(at: Look): Promise<{
    answer: BackupAnswer | 'none' | null
    until?: number
  }>
  /** The sheet went away: what was prepared and not approved is let go. */
  leave(): void
  signIn(): void
}

/** Null: the signed-in person's own (`useLivePasskeys`). A fixture gives its
 * own. */
export const PasskeysSourceContext = createContext<PasskeysSource | null>(null)
