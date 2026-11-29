import { Suspense, lazy, type ComponentType } from 'react'

// next/dynamic for the Write fixture: the component loads on demand; with
// no server here there is nothing to name in a page.
export default function dynamic<P extends object>(
  loader: () => Promise<{ default: ComponentType<P> }>,
  options: { loading?: () => null } = {}
) {
  const Lazy = lazy(loader)
  return function Dynamic(props: P) {
    return (
      <Suspense fallback={options.loading?.() ?? null}>
        <Lazy {...props} />
      </Suspense>
    )
  }
}
