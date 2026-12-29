/**
 * The links a writer adds to their page: a website and up to three social
 * pages. One rule for the form, for the server that stores them and for the
 * page that draws them. Quilltip opens no address and says nothing about who
 * owns it: the page shows the address itself.
 */
export const WRITER_LINKS_MAX = 4
export const WRITER_LINK_MAX_LENGTH = 200

/** Spaces, controls, hidden characters and marks that turn the text after
 * them round; and `\`, which an address reads as `/`. */
const NOT_IN_A_LINK =
  /[\s\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\\]/

/** A public host name: labels, a dot, and letters at the end. No number
 * address and no single word. */
const PUBLIC_HOST =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

/** Names that only mean something inside the reader's own network. */
const OWN_NETWORK = /\.(?:local|localhost|internal|lan|home|arpa)$/

/** The address as it is stored and drawn; null when it is not allowed. */
export function writerLink(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const typed = value.trim()
  if (typed.length > WRITER_LINK_MAX_LENGTH) return null
  if (NOT_IN_A_LINK.test(typed) || !/^https:\/\/[^/]/i.test(typed)) return null
  let url: URL
  try {
    url = new URL(typed)
  } catch {
    return null
  }
  const { href, hostname } = url
  // The host straight after `https://` and before `/`: so no user name, no
  // password and no port.
  return PUBLIC_HOST.test(hostname) &&
    !OWN_NETWORK.test(hostname) &&
    href.startsWith(`https://${hostname}/`) &&
    href.length <= WRITER_LINK_MAX_LENGTH
    ? href
    : null
}

/** Every allowed address once, in the writer's order, up to the limit. */
export function writerLinks(values: unknown): string[] {
  if (!Array.isArray(values)) return []
  const links = values.map(writerLink).filter((link) => link !== null)
  return [...new Set(links)].slice(0, WRITER_LINKS_MAX)
}

/** What is wrong with a link; null for a good one and for an empty field. */
export function writerLinkError(value: string): string | null {
  const typed = value.trim()
  if (!typed || writerLink(typed) !== null) return null
  return typed.length > WRITER_LINK_MAX_LENGTH
    ? `A link can be up to ${WRITER_LINK_MAX_LENGTH} characters.`
    : 'Enter a full link starting with https://'
}

/** What is wrong with the list the form sends; null when it can be stored. */
export function writerLinksError(values: readonly string[]): string | null {
  if (values.length > WRITER_LINKS_MAX)
    return `You can add up to ${WRITER_LINKS_MAX} links.`
  for (const value of values) {
    const error = writerLinkError(value)
    if (error) return error
  }
  return null
}

/** A typed address with `https://` where the writer left it out
 * (`example.com/me`); anything that names another scheme is kept as typed. */
export function completeLink(value: string): string {
  const typed = value.trim()
  return /^[^\s:/@]+\.[^\s:/@]+(?:[/?#].*)?$/.test(typed)
    ? `https://${typed}`
    : typed
}

/** An address as the page shows it: the whole host, then the rest, without
 * `https://` and without a last `/` that says nothing. */
export function shownLink(link: string): { host: string; rest: string } {
  const url = new URL(link)
  const after = `${url.search}${url.hash}`
  const path = after ? url.pathname : url.pathname.replace(/\/$/, '')
  return { host: url.hostname, rest: `${path}${after}` }
}
