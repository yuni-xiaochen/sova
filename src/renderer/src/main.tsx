import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { WorkbenchShell } from './features/shell/WorkbenchShell.tsx'
import './styles/globals.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WorkbenchShell />
  </StrictMode>,
)
