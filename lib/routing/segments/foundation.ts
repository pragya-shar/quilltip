/**
 * The shell's own segments, and the structure's paths, reserved before their
 * pages ship so no writer can take them as a handle.
 */
export const segments: readonly string[] = [
  // A shared line's address, /p/<code> (the sharing loop).
  'p',
  'pocket',
  'shelf',
  'system',
  // Reserved before they ship.
  'lines',
  'search',
  'signin',
  'today',
  'you',
]
