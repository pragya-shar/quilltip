import { createRoot } from 'react-dom/client'
import '../../../system/system.css'
import '../system/fixture.css'
import './picker.css'
import './tipMoment.css'
import { Harness } from './Harness'

createRoot(document.getElementById('root')!).render(<Harness />)
