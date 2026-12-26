import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/globals.css'
import './styles/agents.css'
import { WorkbenchShell } from './features/shell/WorkbenchShell.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WorkbenchShell />
  </StrictMode>,
)
