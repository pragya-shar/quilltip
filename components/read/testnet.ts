/** The one testnet sentence, the same words wherever money is shown. */
export const TESTNET_SENTENCE =
  'Quilltip runs on Stellar testnet. Tips are practice money.'

/**
 * Set on this device once a tip was accepted here. The shell's pre-paint
 * script reads it (as `data-tip-accepted-here` on <html>), so the dock's
 * first-tip testnet line is gone from the next page load, never mid-page.
 */
export const TIP_ACCEPTED_HERE_KEY = 'quilltip:tip-accepted-here'

export function markTipAcceptedHere() {
  try {
    window.localStorage.setItem(TIP_ACCEPTED_HERE_KEY, '1')
  } catch {
    // Storage blocked: the line shows again on this device, which is safe.
  }
}
