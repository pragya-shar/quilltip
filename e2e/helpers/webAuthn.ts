/**
 * The passkey library accepts a browser only where PublicKeyCredential is a
 * function (lib/passkey/support.ts). WebKit on Linux, where CI runs it, has
 * an object there, and its virtual authenticator makes passkeys all the
 * same: the fixture gives the page a function with the same methods, as
 * e2e/signin.spec.ts does, so the suite runs the same path on every
 * platform. A browser with no PublicKeyCredential at all is left as it is.
 * Used by e2e/newcomer.spec.ts and e2e/write.spec.ts.
 * A real reader in WebKit on Linux gets no passkey offer: the sheet says
 * "This browser cannot make a passkey." with Use a Stellar wallet and Keep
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
