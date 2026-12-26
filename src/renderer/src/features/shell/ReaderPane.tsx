import { lazy, Suspense } from 'react'
import { Moon, PanelLeft, PanelRight, Sun } from 'lucide-react'
import { IconButton } from '../../components/ui/Button.tsx'
import { changeTheme, selectedDocument, useShell } from './store.ts'

const PdfReader = lazy(() => import('../reader/PdfReader.tsx'))

interface ReaderProps {
  toggleLeft: () => void
  toggleRight: () => void
}

export function ReaderPane({ toggleLeft, toggleRight }: ReaderProps) {
  const status = useShell((s) => s.status)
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
        <h1 className="mr-auto truncate" title={doc?.title}>
          {doc?.title ?? '阅读区'}
        </h1>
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
      <section aria-label="阅读画布" className="flex min-h-0 flex-1 flex-col">
        <Suspense fallback={<div className="skeleton m-auto" aria-label="正在加载阅读器" />}>
          {status === 'loading' ? (
            <div className="skeleton m-auto" aria-label="正在加载文档" />
          ) : status === 'error' ? (
            <p className="m-auto" role="alert">
              无法读取文档，请重试。
            </p>
          ) : doc ? (
            <PdfReader doc={doc} />
          ) : (
            <p className="m-auto text-muted">请选择文档</p>
          )}
        </Suspense>
      </section>
    </>
  )
}
