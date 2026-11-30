// next/navigation for the resources fixture: the pathname from the address
// in the browser, and the requested path while rendering on the server.
const g = globalThis as { __fixturePath?: string }
const here = () =>
  typeof location === 'undefined'
    ? (g.__fixturePath ?? '/support')
    : location.pathname
export const usePathname = () => here()
export const useSearchParams = () =>
  new URLSearchParams(typeof location === 'undefined' ? '' : location.search)
export const useRouter = () => ({
  push: (href: string) => location.assign(href),
  replace: (href: string) => location.replace(href),
  refresh: () => {},
  back: () => history.back(),
  prefetch: () => {},
})
