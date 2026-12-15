/**
 * A stored name inside a plain string (a toast), so its direction never
 * reorders the words around it: what `<bdi>` does in markup. The two marks
 * draw nothing.
 */
export const isolated = (name: string): string => `\u2068${name}\u2069`
