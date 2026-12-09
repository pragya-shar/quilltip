/**
 * The passkey library accepts a browser only where PublicKeyCredential is a
 * function (lib/passkey/support.ts). WebKit on Linux, where CI runs it, has
 * an object there, and its virtual authenticator makes passkeys all the
 * same: the fixture gives the page a function with the same methods, as
 * e2e/signin.spec.ts does, so the suite runs the same path on every
 * platform. A browser with no PublicKeyCredential at all is left as it is.
 * Used by e2e/newcomer.spec.ts.
 * A real reader in WebKit on Linux gets no passkey offer: the sheet says
 * "This browser cannot make a passkey." with "Create account, then wallet" and Keep
 * reading, and sign-in shows the email form alone.
 */
export function webAuthnAsFunction() {
  const original = (window as unknown as { PublicKeyCredential?: unknown })
    .PublicKeyCredential
  if (typeof original !== 'object' || original === null) return
  const stand = function PublicKeyCredential() {} as unknown as Record<
    string,
    unknown
  >
  for (let at: object | null = original; at; at = Object.getPrototypeOf(at))
    for (const key of Object.getOwnPropertyNames(at)) {
      if (key === 'constructor' || key in stand) continue
      const value = (original as Record<string, unknown>)[key]
      if (typeof value === 'function')
        stand[key] = (value as (...a: unknown[]) => unknown).bind(original)
    }
  Object.defineProperty(window, 'PublicKeyCredential', {
    configurable: true,
    writable: true,
    value: stand,
  })
}

/**
 * For cases that need the page to offer a passkey and never run a ceremony:
 * the page sees WebAuthn whatever the engine and host give it.
 * PublicKeyCredential becomes a function when it is absent or an object (an
 * object's methods are kept, bound), and navigator.credentials gets a
 * create and get that refuse when it is absent or has no create. Any
 * ceremony would end as "not allowed".
 */
export function passkeysOffered() {
  const w = window as unknown as { PublicKeyCredential?: unknown }
  const original = w.PublicKeyCredential
  if (typeof original !== 'function') {
    const stand = function PublicKeyCredential() {} as unknown as Record<
      string,
      unknown
    >
    if (typeof original === 'object' && original !== null)
      for (let at: object | null = original; at; at = Object.getPrototypeOf(at))
        for (const key of Object.getOwnPropertyNames(at)) {
          if (key === 'constructor' || key in stand) continue
          const value = (original as Record<string, unknown>)[key]
          if (typeof value === 'function')
            stand[key] = (value as (...a: unknown[]) => unknown).bind(original)
        }
    Object.defineProperty(window, 'PublicKeyCredential', {
      configurable: true,
      writable: true,
      value: stand,
    })
  }
  const credentials = (
    navigator as unknown as { credentials?: { create?: unknown } | null }
  ).credentials
  if (typeof credentials?.create !== 'function') {
    const refuse = () =>
      Promise.reject(new DOMException('Not in this case.', 'NotAllowedError'))
    Object.defineProperty(navigator, 'credentials', {
      configurable: true,
      value: { create: refuse, get: refuse },
    })
  }
}
