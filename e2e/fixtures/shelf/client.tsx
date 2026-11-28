import { hydrateRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../../../components/shelf/shelf.css'
import { FixtureApp } from './App'
import { shelfState } from './state'

hydrateRoot(
  document.getElementById('root')!,
  <FixtureApp state={shelfState(location.search)} />
)
