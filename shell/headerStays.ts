/** On the pushed header: what kept it drawn is over, and it stays. */
export const HEADER_STAYS = 'qt:header-stays'

/**
 * Keeps the pushed header on the screen as the on-screen keyboard goes: its
 * controls are where a writer looks next. The page's own scroll then does
 * not hide it; the writer's own scroll down does, one under way included.
 */
export function keepHeader(within: ParentNode): void {
  within
    .querySelector('.qt-pushed__header')
    ?.dispatchEvent(new Event(HEADER_STAYS))
}
