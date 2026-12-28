/**
 * How far below its very top a page still counts as at its top. A key that
 * goes there can stop a pixel or two short (Home in Safari's engine on a
 * Mac). Far less than one row of the text (31 px on a phone), so nobody who
 * is this near has left the title.
 */
export const AT_TOP_PX = 4

/** Whether the page is at its top. Above it (iOS stretches it) is its top. */
export const atTop = (): boolean => window.scrollY <= AT_TOP_PX
