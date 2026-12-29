/**
 * A message to the server that the page answers itself: it does not leave
 * the device, and the page's Convex client gets this answer in the server's
 * place (components/providers/heardSocket.ts asks, for every message).
 *
 * Convex's client sends each mutation with no answer again on every new
 * connection, also on a page that was put away and came back, and has no
 * way to take one back. The payments code, which loads later, sets the one
 * rule there is (lib/payments/sentOnce.ts).
 */
export const onDevice: {
  answer?: (message: string) => string | null
} = {}
