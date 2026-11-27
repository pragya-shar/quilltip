import { hydrateRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../../../shell/shell.css'
import '../../../components/shelf/shelf.css'
import { registerSheet } from '../../../shell/sheetRegistry'
import { FixtureApp } from './App'
import { ReceiptStandIn } from './ReceiptStandIn'
import { shelfState } from './state'

// The Pocket declares 'pocket-receipt'; here a stand-in shows what it got.
registerSheet('pocket-receipt', ReceiptStandIn)

hydrateRoot(
  document.getElementById('root')!,
  <FixtureApp state={shelfState(location.search)} />
)
