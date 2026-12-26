import { Tooltip } from '@base-ui/react/tooltip'
import { useEffect, useMemo } from 'react'
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels'
import { loadLibrary } from '../library/actions.ts'
import { InspectorPane } from './InspectorPane.tsx'
import { ReaderPane } from './ReaderPane.tsx'
import { SidebarPane } from './SidebarPane.tsx'
import { useShell, watchTheme } from './store.ts'
import { ModelSettingsDialog } from '../agents/ModelSettingsDialog.tsx'
import { ContextPane } from '../workspace/ContextPane.tsx'
import { EntryEditor } from '../workspace/EntryEditor.tsx'
import { Workspace } from '../workspace/Workspace.tsx'
import { ActivityRail, WorkspaceHeader } from '../workspace/WorkspaceNav.tsx'
import { useEntries } from '../workspace/useEntries.ts'

export function WorkbenchShell() {
  const left = usePanelRef()
  const right = usePanelRef()
  const sidebarCollapsed = useShell((s) => s.sidebarCollapsed)
  const inspectorCollapsed = useShell((s) => s.inspectorCollapsed)
  const view = useShell((s) => s.view)
  const area = useShell((s) => s.area)
  const day = useShell((s) => s.day)
  const editor = useShell((s) => s.editor)
  const assistant = useShell((s) => s.assistantOpen)
  const reading = view === 'reader'
  const data = useEntries()
  const entries = useMemo(() => area ? data.entries.filter((item) => item.area === area) : data.entries,
    [area, data.entries])

  useEffect(() => {
    if (!inspectorCollapsed && right.current?.isCollapsed()) right.current.expand()
  }, [inspectorCollapsed, right])

  function toggle(side: typeof left) {
    const panel = side.current
    if (panel?.isCollapsed()) panel.expand()
    else panel?.collapse()
  }

  useEffect(() => {
    void loadLibrary()
    const stop = watchTheme()
    function onKey(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || event.keyCode === 229) return
      const state = useShell.getState()
      if (state.editor || state.settingsOpen) return
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault()
        state.navigate('search')
        return
      }
      if (event.key.toLowerCase() !== 'b') return
      event.preventDefault()
      if (!event.repeat) toggle(event.shiftKey ? right : left)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      stop()
    }
  }, [left, right])

  return (
    <Tooltip.Provider delay={350}>
      <div className="desktop">
        <ActivityRail />
        <Group
          className="workbench"
          orientation="horizontal"
          resizeTargetMinimumSize={{ fine: 10, coarse: 24 }}
          onLayoutChange={({ sidebar, inspector }) => {
            const state = useShell.getState()
            if (
              state.sidebarCollapsed !== (sidebar === 0) ||
              state.inspectorCollapsed !== (inspector === 0)
            ) {
              useShell.setState({
                sidebarCollapsed: sidebar === 0,
                inspectorCollapsed: inspector === 0,
              })
            }
          }}
        >
          <Panel
            id="sidebar"
            panelRef={left}
            defaultSize="18%"
            minSize="180px"
            maxSize="32%"
            collapsible
            collapsedSize="0%"
          >
            <aside aria-label="空间导航" inert={sidebarCollapsed} className="pane sidebar">
              <SidebarPane />
            </aside>
          </Panel>
          <Separator className="divider" aria-label="调整左栏宽度" />
          <Panel id="reader" minSize="35%" defaultSize="57%">
            <main className="pane reader">
              <WorkspaceHeader toggleLeft={() => toggle(left)} toggleRight={() => toggle(right)} />
              {reading ? (
                <ReaderPane toggleLeft={() => toggle(left)} />
              ) : (
                <Workspace key={[view, area, day].join('/')} data={{ ...data, entries }} />
              )}
            </main>
          </Panel>
          <Separator className="divider" aria-label="调整右栏宽度" />
          <Panel
            id="inspector"
            panelRef={right}
            defaultSize="25%"
            minSize="228px"
            maxSize="42%"
            collapsible
            collapsedSize="0%"
          >
            <aside aria-label={reading ? '伴读面板' : '工作台工具'} inert={inspectorCollapsed} className="pane inspector">
              {!reading && !assistant && (
                <ContextPane entries={entries} newSpace={() => {
                  if (sidebarCollapsed) toggle(left)
                  useShell.setState({ spaceFormOpen: true })
                }} />
              )}
              <div hidden={!reading && !assistant} className="h-full min-h-0">
                <InspectorPane />
              </div>
            </aside>
          </Panel>
        </Group>
      </div>
      <ModelSettingsDialog />
      {editor && <EntryEditor editor={editor} />}
    </Tooltip.Provider>
  )
}
