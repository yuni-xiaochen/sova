import { ArrowLeft } from 'lucide-react'
import { Button } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { SidebarLibrary } from '../library/SidebarLibrary.tsx'
import { WorkspaceNav } from '../workspace/WorkspaceNav.tsx'
import { useShell } from './store.ts'

export function SidebarPane() {
  const reading = useShell((s) => s.view === 'reader')
  return (
    <>
      <header className="toolbar brand-header">
        <Owl />
        <strong className="brand">sova</strong>
      </header>
      <nav data-library-scroll className="min-h-0 flex-1 overflow-auto" aria-label="工作区导航">
        {reading ? (
          <div className="workspace-nav">
            <Button onClick={() => useShell.getState().navigate('overview')}><ArrowLeft />返回工作台</Button>
          </div>
        ) : <WorkspaceNav />}
        <SidebarLibrary showDocuments={reading} />
      </nav>
    </>
  )
}
