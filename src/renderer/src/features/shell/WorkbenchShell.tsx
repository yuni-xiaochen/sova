import { Tooltip } from '@base-ui/react/tooltip'
import { useEffect } from 'react'
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels'
import { loadLibrary } from '../library/actions.ts'
import { InspectorPane } from './InspectorPane.tsx'
import { ReaderPane } from './ReaderPane.tsx'
import { SidebarPane } from './SidebarPane.tsx'
import { useShell, watchTheme } from './store.ts'

export function WorkbenchShell() {
  const left = usePanelRef()
  const right = usePanelRef()
  const sidebarCollapsed = useShell((s) => s.sidebarCollapsed)
  const inspectorCollapsed = useShell((s) => s.inspectorCollapsed)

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
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 'b')
        return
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
      <Group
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
          defaultSize="20%"
          minSize="15%"
          maxSize="32%"
          collapsible
          collapsedSize="0%"
        >
          <aside aria-label="课程资料" inert={sidebarCollapsed} className="pane sidebar">
            <SidebarPane />
          </aside>
        </Panel>
        <Separator className="divider" aria-label="调整左栏宽度" />
        <Panel id="reader" minSize="35%" defaultSize="54%">
          <main className="pane reader">
            <ReaderPane toggleLeft={() => toggle(left)} toggleRight={() => toggle(right)} />
          </main>
        </Panel>
        <Separator className="divider" aria-label="调整右栏宽度" />
        <Panel
          id="inspector"
          panelRef={right}
          defaultSize="26%"
          minSize="18%"
          maxSize="42%"
          collapsible
          collapsedSize="0%"
        >
          <aside aria-label="伴读面板" inert={inspectorCollapsed} className="pane inspector">
            <InspectorPane />
          </aside>
        </Panel>
      </Group>
    </Tooltip.Provider>
  )
}
