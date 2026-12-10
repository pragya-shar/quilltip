/** The set-up button's words and its sheet's verb, by this device's key:
 * an approval that ended is renewed. Passed by `LiveTip` (the only source
 * of a device's state), so the page's first load carries none of it. */
export const setUpOf = (deviceKind?: string | null) =>
  deviceKind === 'expired'
    ? { words: 'Renew to tip', verb: 'renew' as const }
    : { words: 'Set up to tip', verb: 'set-up' as const }
