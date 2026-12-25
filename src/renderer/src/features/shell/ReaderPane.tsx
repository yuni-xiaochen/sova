import { Moon, PanelLeft, PanelRight, Sun } from 'lucide-react'
import { IconButton } from '../../components/ui/Button.tsx'
import { changeTheme, selectedDocument, useShell } from './store.ts'

function ReadingMark() {
  return (
    <svg aria-hidden="true" className="reading-mark" viewBox="0 0 240 156" fill="none">
      <g stroke="var(--border-default)">
        {Array.from({ length: 9 }, (_, i) => (
          <path
            key={i}
            d={`M${16 + i * 13} ${92 - i * 6}l104 48 M${16 + i * 13} ${92 + i * 6}l104 -48`}
          />
        ))}
      </g>
      <g stroke="var(--text-faint)" strokeDasharray="3 4">
        <path d="M120 12v132m-110-1 220-102M10 41l220 102" />
      </g>
      <g stroke="currentColor" strokeLinejoin="round" strokeWidth="1.5">
        <path fill="var(--accent-soft)" d="m55 71 65-30 65 30-65 31Z" />
        <path fill="var(--accent-soft)" d="m55 71 65 31v26L55 97Z" />
        <path fill="var(--accent-soft)" d="m185 71-65 31v26l65-31Z" />
        <path d="M120 102V18m-4 7 4-7 4 7M120 102l65-31-9-1m9 1-5 7" />
        <circle cx="120" cy="102" r="3" fill="currentColor" />
      </g>
    </svg>
  )
}

function Canvas() {
  const doc = useShell(selectedDocument)
  const status = useShell((s) => s.status)
  if (status === 'loading') return <div className="skeleton" aria-label="正在加载文档" />
  if (status === 'error') return <p>无法读取文档，请重试。</p>
  if (!doc) return <p>请选择文档</p>
  const percent = Math.round((doc.lastReadPage / doc.pageCount) * 100)
  return (
    <div className="reading-info">
      <ReadingMark />
      <h1>{doc.title}</h1>
      <p className="mt-2 text-secondary">本地 PDF 已就绪 · 阅读渲染即将开放</p>
      <div className="progress mx-auto mt-6">
        <div className="flex justify-between text-caption">
          <span>阅读进度</span>
          <span>{percent}%</span>
        </div>
        <progress value={doc.lastReadPage} max={doc.pageCount} aria-label="阅读进度" />
      </div>
    </div>
  )
}

interface ReaderProps {
  toggleLeft: () => void
  toggleRight: () => void
}

export function ReaderPane({ toggleLeft, toggleRight }: ReaderProps) {
  const doc = useShell(selectedDocument)
  const left = useShell((s) => s.sidebarCollapsed)
  const right = useShell((s) => s.inspectorCollapsed)
  const dark = useShell((s) => s.resolvedTheme === 'dark')
  const themeError = useShell((s) => s.themeError)
  return (
    <>
      <header className="toolbar gap-2">
        <IconButton
          label={left ? '展开左栏' : '折叠左栏'}
          aria-expanded={!left}
          onClick={toggleLeft}
        >
          <PanelLeft />
        </IconButton>
        <span className="mr-auto truncate" title={doc?.title}>
          {doc?.title ?? '阅读区'}
        </span>
        {doc && (
          <span className="reader-detail text-caption text-muted">
            {doc.lastReadPage} / {doc.pageCount} 页
          </span>
        )}
        <IconButton
          label={dark ? '切换到浅色' : '切换到深色'}
          onClick={() => changeTheme(dark ? 'light' : 'dark')}
        >
          {dark ? <Sun /> : <Moon />}
        </IconButton>
        <IconButton
          label={right ? '展开右栏' : '折叠右栏'}
          aria-expanded={!right}
          onClick={toggleRight}
        >
          <PanelRight />
        </IconButton>
      </header>
      {themeError && <p role="alert">主题设置失败，请重试。</p>}
      <section
        aria-label="阅读画布"
        className="canvas grid min-h-0 flex-1 place-items-center overflow-auto p-5 text-center text-muted"
      >
        <Canvas />
      </section>
    </>
  )
}
