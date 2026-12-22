/**
 * Whose key a row on the older Tab page names, in the words after turning
 * it off at a fee far above normal: this device only when this browser's
 * keys are read and hold it.
 */
import { describe, expect, it } from 'vitest'
import { keyDevice } from '@/lib/tab-ui/keyDevice'

describe('the device of a key turned off', () => {
  it('is this device when this browser holds the key', () => {
    expect(keyDevice([2, 3], 3)).toBe('this')
  })
  it('is that device when this browser’s keys are read and do not hold it', () => {
    expect(keyDevice([2], 3)).toBe('that')
  })
  it('is that device while this browser’s keys are not read yet', () => {
    expect(keyDevice(undefined, 3)).toBe('that')
  })
})
