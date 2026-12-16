import { hydrateRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../../../components/search/search.css'
import { FixtureApp } from './App'

hydrateRoot(
  document.getElementById('root')!,
  <FixtureApp search={location.search} />
)
