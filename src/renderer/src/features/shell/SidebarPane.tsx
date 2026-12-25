import { BookOpen, ChevronRight, FileText, Monitor, Moon, Sun } from 'lucide-react'
import { Separator } from '@base-ui/react/separator'
import { Button, IconButton } from '../../components/ui/Button.tsx'
import { Owl } from '../../components/ui/Owl.tsx'
import { changeTheme, loadLibrary, selectSpace, useShell } from './store.ts'

function ThemePicker() {
  const theme = useShell((s) => s.theme)
  const choices = [
    ['system', '跟随系统', Monitor],
    ['light', '浅色', Sun],
    ['dark', '深色', Moon],
  ] as const
  return (
    <footer className="toolbar gap-2">
      <span className="sidebar-detail mr-auto text-secondary">外观</span>
      <div role="group" aria-label="主题" className="theme-picker flex">
        {choices.map(([mode, label, Icon]) => (
          <IconButton
            label={label}
            key={mode}
            aria-pressed={theme === mode}
            onClick={() => changeTheme(mode)}
          >
            <Icon />
          </IconButton>
        ))}
      </div>
    </footer>
  )
}

function Library() {
  const status = useShell((s) => s.status)
  const spaces = useShell((s) => s.spaces)
  const documents = useShell((s) => s.documents)
  const spaceId = useShell((s) => s.spaceId)
  const documentId = useShell((s) => s.documentId)
  const items = documents.filter((doc) => doc.spaceId === spaceId)

  if (status === 'loading') return <div className="skeleton" aria-label="正在加载课程" />
  if (status === 'error')
    return (
      <div role="alert">
        资料加载失败 <Button onClick={loadLibrary}>重试</Button>
      </div>
    )
  return (
    <>
      <h2>课程空间</h2>
      {!spaces.length && <p className="px-2 text-muted">暂无课程</p>}
      {spaces.map((space) => (
        <Button
          key={space.id}
          className="row"
          aria-pressed={spaceId === space.id}
          onClick={() => selectSpace(space.id)}
        >
          <BookOpen />
          <span className="truncate" title={space.name}>
            {space.name}
          </span>
          {space.id === spaceId && <ChevronRight className="sidebar-detail ml-auto" />}
        </Button>
      ))}
      <Separator className="rule my-4" />
      <h2>
        课程文档 <span className="sidebar-detail">{items.length}</span>
      </h2>
      {!items.length && <p className="px-2 text-muted">暂无文档</p>}
      {items.map((doc) => (
        <Button
          key={doc.id}
          className="row document"
          aria-pressed={documentId === doc.id}
          onClick={() => useShell.setState({ documentId: doc.id })}
        >
          <FileText />
          <span className="truncate" title={doc.title}>
            {doc.title}
          </span>
          <span className="sidebar-detail ml-auto text-caption">{doc.kind.toUpperCase()}</span>
        </Button>
      ))}
    </>
  )
}

export function SidebarPane() {
  return (
    <>
      <header className="toolbar gap-2">
        <Owl />
        <strong className="brand">sova</strong>
      </header>
      <nav className="min-h-0 flex-1 overflow-auto p-3">
        <Library />
      </nav>
      <ThemePicker />
    </>
  )
}
