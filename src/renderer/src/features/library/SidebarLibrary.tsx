import {
  BookOpen,
  ChevronRight,
  FileText,
  Loader2,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { CourseSpace, StudyDocument } from '../../../../shared/index.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import {
  deleteDocument,
  deleteSpace,
  dismissActionError,
  dismissNotice,
  importPdf,
  loadLibrary,
  selectDocument,
  selectSpace,
} from './actions.ts'
import { NewSpaceForm } from './NewSpaceForm.tsx'

type ConfirmTarget = { type: 'space' | 'document'; id: string } | null

function NoticeBanner() {
  const notice = useShell((s) => s.notice)
  if (!notice) return null
  return (
    <div role="status" className="sidebar-banner notice">
      <span>{notice}</span>
      <button type="button" className="banner-close" aria-label="关闭提示" onClick={dismissNotice}>
        ×
      </button>
    </div>
  )
}

function ErrorBanner() {
  const actionError = useShell((s) => s.actionError)
  if (!actionError) return null
  return (
    <div role="alert" className="sidebar-banner error">
      <span>{actionError}</span>
      <button
        type="button"
        className="banner-close"
        aria-label="关闭错误提示"
        onClick={dismissActionError}
      >
        ×
      </button>
    </div>
  )
}

function SpaceRow({
  space,
  documentCount,
  confirming,
  pending,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  space: CourseSpace
  documentCount: number
  confirming: boolean
  pending: boolean
  onRequestDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
}) {
  const selected = useShell((s) => s.spaceId === space.id)
  return (
    <div className="library-item">
      <div className="row-wrap">
        <Button
          className="row"
          aria-pressed={selected}
          onClick={() => selectSpace(space.id)}
        >
          <BookOpen />
          <span className="truncate" title={space.name}>
            {space.name}
          </span>
          {selected && <ChevronRight className="sidebar-detail ml-auto" />}
        </Button>
        <button
          type="button"
          className="row-action delete-action"
          aria-label={`删除空间 ${space.name}`}
          title="删除空间"
          onClick={onRequestDelete}
        >
          <Trash2 />
        </button>
      </div>
      {confirming && (
        <div className="confirm-row" role="group" aria-label="确认删除空间">
          <span>删除该空间及其中 {documentCount} 份文档？</span>
          <div className="confirm-actions">
            <Button type="button" className="danger" disabled={pending} onClick={onConfirmDelete}>
              确认删除
            </Button>
            <Button type="button" disabled={pending} onClick={onCancelDelete}>
              取消
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function DocumentRow({
  doc,
  confirming,
  pending,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  doc: StudyDocument
  confirming: boolean
  pending: boolean
  onRequestDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
}) {
  const selected = useShell((s) => s.documentId === doc.id)
  return (
    <div className="library-item">
      <div className="row-wrap">
        <Button
          className="row document"
          aria-pressed={selected}
          onClick={() => selectDocument(doc.id)}
        >
          <FileText />
          <span className="truncate" title={doc.title}>
            {doc.title}
          </span>
          <span className="sidebar-detail doc-progress ml-auto text-caption tabular-nums">
            p. {doc.lastReadPage}/{doc.pageCount}
          </span>
        </Button>
        <button
          type="button"
          className="row-action delete-action"
          aria-label={`删除文档 ${doc.title}`}
          title="删除文档"
          onClick={onRequestDelete}
        >
          <Trash2 />
        </button>
      </div>
      {confirming && (
        <div className="confirm-row" role="group" aria-label="确认删除文档">
          <span>删除这份文档及其高亮记录？</span>
          <div className="confirm-actions">
            <Button type="button" className="danger" disabled={pending} onClick={onConfirmDelete}>
              确认删除
            </Button>
            <Button type="button" disabled={pending} onClick={onCancelDelete}>
              取消
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

export function SidebarLibrary() {
  const status = useShell((s) => s.status)
  const spaces = useShell((s) => s.spaces)
  const documents = useShell((s) => s.documents)
  const spaceId = useShell((s) => s.spaceId)
  const importing = useShell((s) => s.importing)
  const [creating, setCreating] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmTarget>(null)
  const [pendingDelete, setPendingDelete] = useState(false)

  useEffect(() => {
    setConfirm(null)
  }, [spaceId])

  if (status === 'loading') {
    return (
      <div className="library-loading" role="status" aria-label="正在加载资料">
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className="skeleton" />
        ))}
      </div>
    )
  }

  if (status === 'error') {
    return (
      <div className="library-error">
        <p role="alert">资料加载失败，请重试。</p>
        <Button type="button" onClick={() => void loadLibrary()}>
          重试
        </Button>
      </div>
    )
  }

  const items = documents.filter((doc) => doc.spaceId === spaceId)
  const selectedSpace = spaces.find((space) => space.id === spaceId)

  async function handleDeleteSpace(target: CourseSpace) {
    if (pendingDelete) return
    if (documents.some((doc) => doc.spaceId === target.id)) {
      setConfirm({ type: 'space', id: target.id })
      return
    }
    setPendingDelete(true)
    const deleted = await deleteSpace(target.id)
    setPendingDelete(false)
    if (deleted) setConfirm(null)
  }

  async function confirmDeleteSpace(target: CourseSpace) {
    if (pendingDelete) return
    setPendingDelete(true)
    const deleted = await deleteSpace(target.id, true)
    setPendingDelete(false)
    if (deleted) setConfirm(null)
  }

  async function confirmDeleteDocument(target: StudyDocument) {
    if (pendingDelete) return
    setPendingDelete(true)
    const deleted = await deleteDocument(target.id)
    setPendingDelete(false)
    if (deleted) setConfirm(null)
  }

  return (
    <div className="library">
      <NoticeBanner />
      <ErrorBanner />
      <section className="library-section" aria-label="课程空间">
        <div className="section-header">
          <h2>课程空间</h2>
          <button
            type="button"
            className="row-action add-space"
            aria-label="新建空间"
            aria-expanded={creating}
            title="新建空间"
            onClick={() => {
              setCreating((open) => !open)
              setConfirm(null)
            }}
          >
            <Plus />
          </button>
        </div>
        {creating && <NewSpaceForm onDone={() => setCreating(false)} />}
        {spaces.length === 0 ? (
          <div className="empty-state">
            <p>还没有课程或科研空间</p>
            <p className="text-caption text-muted">先创建一个空间，再导入本地 PDF 开始伴读。</p>
            <Button type="button" className="empty-action" onClick={() => setCreating(true)}>
              <Plus />
              创建第一个空间
            </Button>
          </div>
        ) : (
          spaces.map((space) => (
            <SpaceRow
              key={space.id}
              space={space}
              documentCount={documents.filter((doc) => doc.spaceId === space.id).length}
              confirming={confirm?.type === 'space' && confirm.id === space.id}
              pending={pendingDelete}
              onRequestDelete={() => void handleDeleteSpace(space)}
              onConfirmDelete={() => void confirmDeleteSpace(space)}
              onCancelDelete={() => setConfirm(null)}
            />
          ))
        )}
      </section>

      {selectedSpace && (
        <section className="library-section" aria-label="课程文档">
          <div className="section-header">
            <h2>
              课程文档 <span className="count">{items.length}</span>
            </h2>
            <Button
              type="button"
              className="import-button"
              disabled={importing}
              aria-busy={importing}
              onClick={() => void importPdf(selectedSpace.id)}
            >
              {importing ? <Loader2 className="spin" /> : <Upload />}
              {importing ? '导入中…' : '导入 PDF'}
            </Button>
          </div>
          {items.length === 0 ? (
            <div className="empty-state">
              <p>这个空间还没有 PDF 文档</p>
              <p className="text-caption text-muted">
                导入本地教材或论文，阅读进度与批注会自动保存。
              </p>
              <Button
                type="button"
                className="empty-action"
                disabled={importing}
                onClick={() => void importPdf(selectedSpace.id)}
              >
                <Upload />
                导入第一份 PDF
              </Button>
            </div>
          ) : (
            items.map((doc) => (
              <DocumentRow
                key={doc.id}
                doc={doc}
                confirming={confirm?.type === 'document' && confirm.id === doc.id}
                pending={pendingDelete}
                onRequestDelete={() => setConfirm({ type: 'document', id: doc.id })}
                onConfirmDelete={() => void confirmDeleteDocument(doc)}
                onCancelDelete={() => setConfirm(null)}
              />
            ))
          )}
        </section>
      )}
    </div>
  )
}
