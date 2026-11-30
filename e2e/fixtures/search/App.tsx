import { AppShell } from '../../../shell/AppShell'
import { SheetHost } from '../../../shell/SheetHost'
import { ToastRegion } from '../../../system/components/ToastRegion'
import { SearchView } from '../../../components/search/SearchView'
import { searchData } from './state'

/** Search in the real application shell, server-rendered and hydrated. */
export function FixtureApp({ search }: { search: string }) {
  return (
    <AppShell
      beside={
        <>
          <SheetHost />
          <ToastRegion />
        </>
      }
    >
      <SearchView data={searchData(search)} />
    </AppShell>
  )
}
