import { lazy, Suspense } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '../../components/ui/Button.tsx'
import { loadLibrary } from '../library/actions.ts'
import { ReaderWelcome } from './ReaderWelcome.tsx'
import { selectedDocument, useShell } from './store.ts'

const PdfReader = lazy(() => import('../reader/PdfReader.tsx'))

interface ReaderProps {
  toggleLeft: () => void
}

export function ReaderPane({ toggleLeft }: ReaderProps) {
  const status = useShell((s) => s.status)
  const doc = useShell(selectedDocument)
  return (
    <section aria-label="阅读画布" className="flex min-h-0 flex-1 flex-col">
      <Suspense fallback={<div className="skeleton m-auto" aria-label="正在加载阅读器" />}>
        {status === 'loading' ? (
          <div className="skeleton m-auto" aria-label="正在加载文档" />
        ) : status === 'error' ? (
          <div className="m-auto text-center">
            <p role="alert">无法读取文档，请重试。</p>
            <Button onClick={() => void loadLibrary()}><RefreshCw />重新加载</Button>
          </div>
        ) : doc ? (
          <PdfReader doc={doc} />
        ) : (
          <ReaderWelcome toggleLeft={toggleLeft} />
        )}
      </Suspense>
    </section>
  )
}
