import { markTipAcceptedHere as markOn } from '@/shell/prePaint'

/** The one testnet sentence, the same words wherever money is shown. */
export const TESTNET_SENTENCE =
  'Quilltip runs on Stellar testnet. Tips are practice money.'

/**
 * Marks this device once a tip was accepted here, with the shell's own mark
 * (`shell/prePaint.ts`): its pre-paint script sets `data-tip-accepted-here`
 * on <html>, so the dock's first-tip testnet line is gone from the next page
 * load, never mid-page. Sign-out clears it.
 */
export function markTipAcceptedHere() {
  try {
    markOn(window.localStorage)
  } catch {
    // Storage blocked: the line shows again on this device, which is safe.
  }
}
