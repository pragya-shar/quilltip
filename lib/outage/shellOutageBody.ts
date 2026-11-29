import {
  escapeHtml,
  sameSiteRetryHref,
  type OutageBody,
} from '@/lib/outage/outageHtml'
import {
  UNAVAILABLE_DETAIL,
  UNAVAILABLE_RETRY,
  unavailableHeading,
} from '@/lib/outage/unavailableCopy'

/**
 * Colours of the application shell's unavailable state, as literals: the
 * outage document loads no stylesheet. scripts/perf/outage-body.test.ts
 * holds them equal to the tokens in system/tokens.css (light and the
 * system's dark setting).
 */
export const SHELL_OUTAGE_TOKENS = {
  light: {
    paper: 'oklch(0.976 0.008 85)',
    ink: 'oklch(0.21 0.02 262)',
    ink2: 'oklch(0.43 0.018 262)',
    line: 'oklch(0.885 0.012 85)',
  },
  dark: {
    paper: 'oklch(0.165 0.012 262)',
    ink: 'oklch(0.95 0.008 85)',
    ink2: 'oklch(0.79 0.01 85)',
    line: 'oklch(0.31 0.013 262)',
  },
} as const

function style(): string {
  const { light, dark } = SHELL_OUTAGE_TOKENS
  const colours = (t: typeof light | typeof dark) =>
    `--paper:${t.paper};--ink:${t.ink};--ink-2:${t.ink2};--line:${t.line}`
  return [
    `:root{${colours(light)};color-scheme:light dark}`,
    `@media (prefers-color-scheme: dark){:root{${colours(dark)}}}`,
    'body{margin:0;background:var(--paper);color:var(--ink);font:1.0625rem/1.6 ui-serif,Georgia,serif;-webkit-font-smoothing:antialiased}',
    'main{max-width:36rem;margin:0 auto;padding:1rem 1rem 4rem}',
    'a{color:var(--ink);text-decoration:underline;text-underline-offset:4px}',
    '.back{display:inline-block;padding:0.75rem 0;font:0.9375rem/1.4 system-ui,-apple-system,"Segoe UI",sans-serif}',
    'h1{font-size:1.5rem;line-height:1.3;margin:2.5rem 0 0;text-wrap:balance}',
    '.detail{margin:1rem 0 0;color:var(--ink-2)}',
    '.retry{margin:1.5rem 0 0;padding-top:1.5rem;border-top:1px solid var(--line)}',
    '.retry a{display:inline-block;padding:0.75rem 0}',
  ].join('')
}

/**
 * The application shell's outage document (#609), for the paths its pages
 * serve: the pushed screen's way home ("Back to Today"), one `h1` with the
 * same words as the in-page unavailable state, and a plain "Try again" link
 * to the same URL. No scripts. Nothing from the request appears but the
 * escaped same-site path and query of that link.
 */
export const shellOutageBody: OutageBody = (kind, url, nonce) => {
  const heading = unavailableHeading(kind)
  const retry = escapeHtml(sameSiteRetryHref(url))
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    `<title>${escapeHtml(heading)} · Quilltip</title>`,
    `<style nonce="${escapeHtml(nonce)}">${style()}</style>`,
    '</head>',
    '<body>',
    '<main>',
    '<a class="back" href="/">Back to Today</a>',
    `<h1>${escapeHtml(heading)}</h1>`,
    `<p class="detail">${escapeHtml(UNAVAILABLE_DETAIL)}</p>`,
    `<p class="retry"><a href="${retry}">${escapeHtml(UNAVAILABLE_RETRY)}</a></p>`,
    '</main>',
    '</body>',
    '</html>',
  ].join('')
}
