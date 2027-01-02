import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/globals.css'
import './styles/library.css'
import './styles/agents.css'
import './styles/workspace.css'
import './styles/today.css'
import './styles/spaces.css'
import './styles/capture.css'
import './styles/timeline.css'
import './styles/portfolio.css'
import './styles/settings.css'
import { restoreSize } from './features/shell/Preferences.tsx'
import { WorkbenchShell } from './features/shell/WorkbenchShell.tsx'

restoreSize()
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WorkbenchShell />
  </StrictMode>,
)
