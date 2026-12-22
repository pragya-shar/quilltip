/**
 * Whose quick-tip key a row on the older Tab page names, for the words
 * after turning it off. `this` only when this browser's keys are read and
 * hold it; otherwise `that`, the device whose row was pressed, which is
 * true for any row.
 */
export function keyDevice(
  localKeyIds: readonly number[] | undefined,
  keyId: number
): 'this' | 'that' {
  return localKeyIds?.includes(keyId) ? 'this' : 'that'
}
