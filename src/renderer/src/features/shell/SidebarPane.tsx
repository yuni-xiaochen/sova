import { ArrowLeft } from 'lucide-react'
import { Button } from '../../components/ui/Button.tsx'
import { SidebarLibrary } from '../library/SidebarLibrary.tsx'
import { WorkspaceNav } from '../workspace/WorkspaceNav.tsx'
import { useShell } from './store.ts'

export function SidebarPane() {
  const reading = useShell((s) => s.view === 'reader')
  const browsing = useShell((s) => s.view === 'spaces' || s.view === 'space')
  return (
    <nav data-library-scroll className="min-h-0 flex-1 overflow-auto" aria-label="工作区导航">
      {reading || browsing ? (
        <div className="workspace-nav">
          <Button onClick={() => useShell.getState().navigate('today')}><ArrowLeft />返回工作台</Button>
        </div>
      ) : <WorkspaceNav />}
      <SidebarLibrary showDocuments={reading} />
    </nav>
  )
}
