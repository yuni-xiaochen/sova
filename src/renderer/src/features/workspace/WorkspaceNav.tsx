import {
  Award, BookOpen, BriefcaseBusiness, Compass, FlaskConical, GraduationCap, Languages, Layers,
  CalendarDays, ChevronLeft, ChevronRight, CircleHelp, FolderOpen, House,
  LayoutGrid, MessageCircle, Moon, NotebookText, PanelLeft, PanelRight, Search,
  Settings, SquarePen, Sun, Target, type LucideIcon,
} from 'lucide-react'
import { Button, IconButton } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { changeTheme, selectedDocument, useShell } from '../shell/store.ts'
import { findVisit } from '../shell/navigation.ts'
import { areaKeys, areas, titles, type Area } from './entries.ts'

export const areaIcons: Record<Area, LucideIcon> = {
  course: GraduationCap,
  research: FlaskConical,
  exam: Languages,
  career: BriefcaseBusiness,
  interest: Compass,
}

export function ActivityRail() {
  const view = useShell((s) => s.view)
  const assistant = useShell((s) => s.assistantOpen && !s.inspectorCollapsed)
  const navigate = useShell((s) => s.navigate)
  const dark = useShell((s) => s.resolvedTheme === 'dark')
  const reading = view === 'reader'
  return (
    <nav className="activity-rail" aria-label="工作区切换">
      <IconButton label="工作台" aria-pressed={!reading && view !== 'knowledge' && view !== 'space' && view !== 'spaces'}
        onClick={() => navigate('today')}><House /></IconButton>
      <IconButton id="quick-record" label="快速记录" onClick={() => useShell.getState().quickRecord()}><SquarePen /></IconButton>
      <IconButton label="个人空间" aria-pressed={view === 'spaces' || view === 'space'}
        onClick={() => navigate('spaces')}><FolderOpen /></IconButton>
      <IconButton label="资料阅读" aria-pressed={reading}
        onClick={() => navigate('reader')}><BookOpen /></IconButton>
      <IconButton label="知识库" aria-pressed={view === 'knowledge'}
        onClick={() => navigate('knowledge')}><Layers /></IconButton>
      <IconButton label="智能助手" aria-pressed={reading ? undefined : assistant}
        onClick={() => useShell.setState({
          assistantOpen: !assistant, inspectorCollapsed: false, tab: 'tutor',
        })}><MessageCircle /></IconButton>
      <div className="flex-1" />
      <IconButton label="帮助 · 体验四年" onClick={() => useShell.setState({ previewOpen: true })}>
        <CircleHelp />
      </IconButton>
      <IconButton label={dark ? '切换到浅色' : '切换到深色'}
        onClick={() => void changeTheme(dark ? 'light' : 'dark')}>
        {dark ? <Sun /> : <Moon />}
      </IconButton>
      <IconButton label="设置" onClick={() => useShell.setState({
        settingsOpen: true, settingsPage: 'appearance',
      })}><Settings /></IconButton>
    </nav>
  )
}

const links = [
  ['today', CalendarDays], ['overview', LayoutGrid], ['goals', Target], ['journal', NotebookText], ['portfolio', Award],
] as const

export function WorkspaceNav() {
  const view = useShell((s) => s.view)
  const area = useShell((s) => s.area)
  const navigate = useShell((s) => s.navigate)
  return (
    <div className="workspace-nav">
      {links.map(([key, Icon]) => (
        <Button key={key} aria-pressed={(!area || view === 'journal') && (view === key || (key === 'goals' && view === 'completed'))}
          onClick={() => {
            if (view === 'portfolio' && key === 'portfolio') useShell.setState({ focusedId: undefined })
            else navigate(key)
          }}>
          <Icon />{titles[key]}
        </Button>
      ))}
      <h2>生涯方向</h2>
      {areaKeys.map((key) => {
        const Icon = areaIcons[key]
        return (
          <Button key={key} aria-pressed={area === key && view !== 'journal'} onClick={() => navigate('overview', key)}>
            <Icon />{areas[key]}
          </Button>
        )
      })}
    </div>
  )
}

function ReadingTitle() {
  const doc = useShell(selectedDocument)
  const spaceName = useShell((s) => s.spaces.find((item) => item.id === s.spaceId)?.name)
  const livePage = useShell((s) => s.livePage)
  const page = livePage && livePage.documentId === doc?.id ? livePage.page : doc?.lastReadPage
  return (
    <>
      <h1 className="truncate" title={doc?.title ?? spaceName}>
        {doc?.title ?? spaceName ?? titles.reader}
      </h1>
      {doc && <span className="reader-detail text-caption text-muted">{page} / {doc.pageCount} 页</span>}
    </>
  )
}

export function WorkspaceHeader({ toggleLeft, toggleRight }: {
  toggleLeft: () => void
  toggleRight: () => void
}) {
  const left = useShell((s) => s.sidebarCollapsed)
  const right = useShell((s) => s.inspectorCollapsed)
  const area = useShell((s) => s.area)
  const view = useShell((s) => s.view)
  const navigate = useShell((s) => s.navigate)
  const themeError = useShell((s) => s.themeError)
  const project = useShell((s) => s.projectId && s.spaces.find((item) => item.id === s.projectId)?.name)
  const back = useShell((s) => findVisit(s, 'back') >= 0)
  const forward = useShell((s) => findVisit(s, 'forward') >= 0)
  const move = useShell((s) => s.move)
  return (
    <>
      <header className="workspace-header" aria-label="工作台工具栏">
        <div className="brand-header">
          <Owl />
          <strong className="brand">sova</strong>
        </div>
        <IconButton label={left ? '展开左栏' : '折叠左栏'} aria-expanded={!left} onClick={toggleLeft}>
          <PanelLeft />
        </IconButton>
        <IconButton label="后退" disabled={!back} onClick={() => move('back')}><ChevronLeft /></IconButton>
        <IconButton label="前进" disabled={!forward} onClick={() => move('forward')}><ChevronRight /></IconButton>
        {project ? <Button className="workspace-crumb" onClick={() => navigate('spaces')}>个人空间</Button>
          : <span className="workspace-crumb">个人工作区</span>}
        <ChevronRight className="crumb-chevron" aria-hidden="true" />
        {view === 'reader' ? <ReadingTitle /> : (
          <strong className="truncate">{project || (area && view !== 'journal' ? areas[area] : titles[view])}</strong>
        )}
        <Button className="search-link" aria-label="搜索" onClick={() => navigate('search')}>
          <Search /><span>搜索</span><kbd>{navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K'}</kbd>
        </Button>
        <IconButton label={right ? '展开右栏' : '折叠右栏'} aria-expanded={!right} onClick={toggleRight}>
          <PanelRight />
        </IconButton>
      </header>
      {themeError && <p role="alert">主题设置失败，请重试。</p>}
    </>
  )
}
