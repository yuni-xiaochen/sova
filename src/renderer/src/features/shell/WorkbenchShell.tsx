import { Tooltip } from '@base-ui/react/tooltip'
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { Group, Panel, Separator, usePanelRef } from 'react-resizable-panels'
import { loadLibrary } from '../library/actions.ts'
import { organize, useOrganizer } from '../spaces/organizer.ts'
import { SemesterDialog } from '../spaces/SemesterDialog.tsx'
import { SpaceContext } from '../spaces/SpaceContext.tsx'
import { ReaderPane } from './ReaderPane.tsx'
import { SidebarPane } from './SidebarPane.tsx'
import { useShell, watchTheme } from './store.ts'
import { PortfolioPage, PortfolioAside } from '../portfolio/PortfolioPage.tsx'
import { PortfolioEditor } from '../portfolio/PortfolioEditor.tsx'
import { useCurrentAchievement } from '../portfolio/actions.ts'
import { TimelineDetail } from '../timeline/TimelineDetail.tsx'
import { ContextPane } from '../workspace/ContextPane.tsx'
import { EntryEditor } from '../workspace/EntryEditor.tsx'
import { RecordFeedback } from '../workspace/RecordFeedback.tsx'
import { Workspace } from '../workspace/Workspace.tsx'
import { ActivityRail, WorkspaceHeader } from '../workspace/WorkspaceNav.tsx'
import { useEntries } from '../workspace/useEntries.ts'
import { PreviewDialog } from '../preview/PreviewDialog.tsx'

const InspectorPane = lazy(async () => ({ default: (await import('./InspectorPane.tsx')).InspectorPane }))
const ModelSettingsDialog = lazy(async () => ({
  default: (await import('../agents/ModelSettingsDialog.tsx')).ModelSettingsDialog,
}))

export function WorkbenchShell() {
  const left = usePanelRef()
  const right = usePanelRef()
  const [initiallyNarrow] = useState(() => window.innerWidth < 1000)
  const sidebarCollapsed = useShell((s) => s.sidebarCollapsed)
  const creatingSpace = useShell((s) => s.spaceFormOpen)
  useEffect(() => {
    if (creatingSpace && left.current?.isCollapsed()) left.current.expand()
  }, [creatingSpace, left])
  const inspectorCollapsed = useShell((s) => s.inspectorCollapsed)
  const view = useShell((s) => s.view)
  const projectId = useShell((s) => s.projectId)
  const area = useShell((s) => s.area)
  const day = useShell((s) => s.day)
  const detailId = useShell((s) => s.view === 'journal' && !s.day ? s.focusedId : undefined)
  const editor = useShell((s) => s.editor)
  const settingsOpen = useShell((s) => s.settingsOpen)
  const previewOpen = useShell((s) => s.previewOpen)
  const assistant = useShell((s) => s.assistantOpen)
  const reading = view === 'reader'
  // Keep the subscription and drafts alive after the first explicit use.
  const [inspectorStarted, setInspectorStarted] = useState(false)
  useEffect(() => {
    if (reading || assistant) setInspectorStarted(true)
  }, [reading, assistant])
  const portfolioDialog = useShell((s) => s.portfolioDialog)
  const current = useCurrentAchievement()
  const data = useEntries()
  const entries = useMemo(() => projectId ? data.entries.filter((item) => item.projectId === projectId)
    : area ? data.entries.filter((item) => item.area === area) : data.entries,
    [area, projectId, data.entries])

  useEffect(() => {
    if (!inspectorCollapsed && !useShell.getState().inspectorCollapsed && right.current?.isCollapsed()) {
      right.current.expand()
    }
  }, [inspectorCollapsed, right])

  useLayoutEffect(() => {
    let narrow = initiallyNarrow
    let reopen = initiallyNarrow
    function resize() {
      const next = window.innerWidth < 1000
      if (narrow === next) return
      narrow = next
      const pane = right.current
      if (!pane) return
      if (next) {
        reopen = !pane.isCollapsed()
        if (reopen) pane.collapse()
      } else if (reopen && pane.isCollapsed()) pane.expand()
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [right, initiallyNarrow])

  function toggle(side: typeof left) {
    const panel = side.current
    if (panel?.isCollapsed()) panel.expand()
    else panel?.collapse()
  }

  useEffect(() => {
    void loadLibrary()
    void organize()
    const stop = watchTheme()
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return
      const state = useShell.getState()
      if (state.editor || state.portfolioDialog || state.settingsOpen || state.previewOpen || useOrganizer.getState().dialog) return
      if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        event.preventDefault()
        if (!event.repeat) state.move(event.key === 'ArrowLeft' ? 'back' : 'forward')
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        state.quickRecord()
        return
      }
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault()
        if (state.view === 'search') document.querySelector<HTMLInputElement>('.workspace-search input')?.focus()
        else state.navigate('search')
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
        <div className="window-toolbar">
          <WorkspaceHeader toggleLeft={() => toggle(left)} toggleRight={() => toggle(right)} />
        </div>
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
          <Panel id="reader" minSize="35%" defaultSize={initiallyNarrow ? '82%' : '57%'}>
            <main className="pane reader">
              {reading ? (
                <ReaderPane toggleLeft={() => toggle(left)} />
              ) : view === 'portfolio' ? <PortfolioPage current={current} /> : (
                <Workspace key={[view, view === 'journal' ? undefined : area, day, projectId].join('/')} data={{ ...data, entries }} />
              )}
            </main>
          </Panel>
          <Separator className="divider" aria-label="调整右栏宽度" />
          <Panel
            id="inspector"
            panelRef={right}
            defaultSize={initiallyNarrow ? '0%' : '25%'}
            minSize="228px"
            maxSize="42%"
            collapsible
            collapsedSize="0%"
          >
            <aside aria-label={reading ? '伴读面板' : '工作台工具'} inert={inspectorCollapsed} className="pane inspector">
              {!reading && !assistant && (view === 'portfolio' ? !inspectorCollapsed && <PortfolioAside current={current} />
                : detailId ? <TimelineDetail key={detailId} id={detailId} />
                : view === 'spaces' || view === 'space' ? <SpaceContext entries={entries} /> : (
                <ContextPane entries={entries} newSpace={() => {
                  if (sidebarCollapsed) toggle(left)
                  useShell.setState({ spaceFormOpen: true })
                }} />
              ))}
              <div hidden={!reading && !assistant} className="h-full min-h-0">
                {(inspectorStarted || reading || assistant) && (
                  <Suspense fallback={<div className="skeleton" aria-label="正在加载助手" />}>
                    <InspectorPane />
                  </Suspense>
                )}
              </div>
            </aside>
          </Panel>
        </Group>
      </div>
      {settingsOpen && <Suspense fallback={null}><ModelSettingsDialog /></Suspense>}
      {editor && <EntryEditor editor={editor} />}
      {portfolioDialog && <PortfolioEditor dialog={portfolioDialog} />}
      <RecordFeedback />
      <SemesterDialog />
      {previewOpen && <PreviewDialog onExit={(record) => {
        useShell.setState({ previewOpen: false })
        if (record) useShell.getState().quickRecord({})
      }} />}
    </Tooltip.Provider>
  )
}
