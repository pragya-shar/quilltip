/**
 * The wallet page's tip history notices (#830). A read that failed and a read
 * that has not answered yet are different events, so each says what is true;
 * both keep the wallet settings in view and offer the same control.
 */
export const TIP_HISTORY = {
  loading: 'Loading your tips…',
  failed:
    'Tip history couldn’t load. Your wallet settings are still available.',
  slow: 'Tip history is taking longer than usual. Your wallet settings are still available.',
  retry: 'Try again',
} as const
