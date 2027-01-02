import { Impact } from '../portfolio/Impact.tsx'
import {
  BookOpen,
  BriefcaseBusiness,
  FileText,
  FlaskConical,
  GraduationCap,
  Heart,
  Loader2,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { CourseSpace, StudyDocument } from '../../../../shared/index.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { SpaceShortcuts, useSpaceList } from '../spaces/SpaceControls.tsx'
import {
  deleteDocument,
  deleteSpace,
  dismissActionError,
  dismissNotice,
  importPdf,
  loadLibrary,
  locateDocument,
  openSpace,
  selectDocument,
  selectSpace,
} from './actions.ts'
import { NewSpaceForm } from './NewSpaceForm.tsx'

const SPACE_ICONS = {
  course: BookOpen,
  research: FlaskConical,
  exam: GraduationCap,
  interest: Heart,
  career: BriefcaseBusiness,
}

type ConfirmTarget = { type: 'space' | 'document'; id: string } | null

const VIRTUAL_THRESHOLD = 40
const DOC_ROW_HEIGHT = 32
const OVERSCAN = 4
const DEFAULT_VIEWPORT = 600

function NoticeBanner() {
  const notice = useShell((s) => s.notice)
  if (!notice) return null
  return (
    <div role="status" className="sidebar-banner notice">
      <span>{notice.message}</span>
      {notice.locate && (
        <button
          type="button"
          className="notice-action"
          onClick={() => locateDocument(notice.locate!.spaceId, notice.locate!.documentId)}
        >
          查看
        </button>
      )}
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
  showSelection,
  reader,
  documentCount,
  confirming,
  pending,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  space: CourseSpace
  showSelection: boolean
  reader: boolean
  documentCount: number
  confirming: boolean
  pending: boolean
  onRequestDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
}) {
  const selected = useShell((s) => (reader ? s.spaceId : s.projectId) === space.id)
  const Icon = SPACE_ICONS[space.category] ?? BookOpen
  return (
    <div className="library-item">
      <div className="row-wrap">
        <Button className="row" aria-pressed={selected && showSelection}
          onClick={() => reader ? selectSpace(space.id) : openSpace(space.id)}>
          <Icon />
          <span className="truncate" title={space.name}>
            {space.name}
          </span>
          <span aria-hidden="true" className="space-count ml-auto text-caption">{reader ? documentCount : ''}</span>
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
          <span>{documentCount ? '删除该空间及其中 ' + documentCount + ' 份文档？' : '删除该空间？'}个人记录和目标仍会保留。<Impact kind="space" id={space.id} /></span>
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

function DocumentConfirm({
  id,
  pending,
  onConfirm,
  onCancel,
}: {
  id: string
  pending: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <div className="confirm-row" role="group" aria-label="确认删除文档">
      <span>删除这份文档及其高亮记录？<Impact kind="pdf" id={id} /></span>
      <div className="confirm-actions">
        <Button type="button" className="danger" disabled={pending} onClick={onConfirm}>
          确认删除
        </Button>
        <Button type="button" disabled={pending} onClick={onCancel}>
          取消
        </Button>
      </div>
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
        <DocumentConfirm id={doc.id} pending={pending} onConfirm={onConfirmDelete} onCancel={onCancelDelete} />
      )}
    </div>
  )
}

function VirtualDocumentList({
  items,
  confirmDocId,
  pending,
  layoutSignal,
  onRequestDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  items: StudyDocument[]
  confirmDocId?: string
  pending: boolean
  layoutSignal: string
  onRequestDelete: (doc: StudyDocument) => void
  onConfirmDelete: (doc: StudyDocument) => void
  onCancelDelete: () => void
}) {
  const listRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({
    scrollTop: 0,
    height: DEFAULT_VIEWPORT,
    listTop: 0,
  })

  const measure = useCallback(() => {
    const el = listRef.current
    if (!el) return
    const scroller = el.closest('[data-library-scroll]') as HTMLElement | null
    const scrollTop = scroller?.scrollTop ?? 0
    const measured = scroller?.clientHeight ?? el.clientHeight
    const height = measured > 0 ? measured : DEFAULT_VIEWPORT
    const listTop = scroller
      ? el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scrollTop
      : 0
    setViewport((previous) =>
      previous.scrollTop === scrollTop &&
      previous.height === height &&
      previous.listTop === listTop
        ? previous
        : { scrollTop, height, listTop },
    )
  }, [])

  useLayoutEffect(() => {
    measure()
    const el = listRef.current
    if (!el) return
    const scroller = el.closest('[data-library-scroll]') as HTMLElement | null
    scroller?.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => measure())
      const observed = new Set<Element>()
      const observe = (node: Element | null) => {
        if (!node || observed.has(node)) return
        observed.add(node)
        observer?.observe(node)
      }
      observe(scroller)
      observe(el)
      observe(el.parentElement)
      const root = el.closest('.library')
      if (root) {
        observe(root)
        for (const child of root.children) observe(child)
      }
    }
    return () => {
      scroller?.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
      observer?.disconnect()
    }
  }, [measure, layoutSignal, items.length, confirmDocId])

  useEffect(() => {
    measure()
  }, [measure, items.length, confirmDocId, layoutSignal])

  const relativeTop = viewport.scrollTop - viewport.listTop
  const low = relativeTop - OVERSCAN * DOC_ROW_HEIGHT
  const high = relativeTop + viewport.height + OVERSCAN * DOC_ROW_HEIGHT
  const start = Math.max(
    0,
    Math.min(items.length, Math.floor(low / DOC_ROW_HEIGHT)),
  )
  const end = Math.max(start, Math.min(items.length, Math.ceil(high / DOC_ROW_HEIGHT)))
  const topHeight = start * DOC_ROW_HEIGHT
  const bottomHeight = Math.max(0, items.length - end) * DOC_ROW_HEIGHT

  return (
    <div ref={listRef} className="virtual-list" data-virtualized="true">
      <div className="virtual-spacer" style={{ height: topHeight }} aria-hidden="true" />
      {items.slice(start, end).map((doc) => (
        <div key={doc.id} className="virtual-row">
          <DocumentRow
            doc={doc}
            confirming={confirmDocId === doc.id}
            pending={pending}
            onRequestDelete={() => onRequestDelete(doc)}
            onConfirmDelete={() => onConfirmDelete(doc)}
            onCancelDelete={onCancelDelete}
          />
        </div>
      ))}
      <div className="virtual-spacer" style={{ height: bottomHeight }} aria-hidden="true" />
    </div>
  )
}

export function SidebarLibrary({ showDocuments = true }: { showDocuments?: boolean }) {
  const browsing = useShell((s) => s.view === 'spaces' || s.view === 'space')
  const list = useSpaceList()
  const status = useShell((s) => s.status)
  const spaces = useShell((s) => s.spaces)
  const documents = useShell((s) => s.documents)
  const spaceId = useShell((s) => s.spaceId)
  const importing = useShell((s) => s.importing)
  const hasNotice = useShell((s) => Boolean(s.notice))
  const hasError = useShell((s) => Boolean(s.actionError))
  const creating = useShell((s) => s.spaceFormOpen)
  const [formInstance, setFormInstance] = useState(0)
  const [formBusy, setFormBusy] = useState(false)
  const formInstanceRef = useRef(0)
  const [confirm, setConfirm] = useState<ConfirmTarget>(null)
  const [pendingDelete, setPendingDelete] = useState(false)

  useEffect(() => {
    setConfirm(null)
  }, [spaceId])

  const documentsBySpace = useMemo(() => {
    const grouped = new Map<string, StudyDocument[]>()
    for (const doc of documents) {
      const list = grouped.get(doc.spaceId)
      if (list) list.push(doc)
      else grouped.set(doc.spaceId, [doc])
    }
    return grouped
  }, [documents])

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

  const items = spaceId ? (documentsBySpace.get(spaceId) ?? []) : []
  const selectedSpace = spaces.find((space) => space.id === spaceId)
  const confirmDocId = confirm?.type === 'document' ? confirm.id : undefined
  const layoutSignal = [
    spaces.length,
    hasNotice ? 1 : 0,
    hasError ? 1 : 0,
    creating ? 1 : 0,
    formBusy ? 1 : 0,
    spaceId ?? '',
  ].join(':')

  function toggleForm() {
    if (formBusy) return
    if (creating) {
      useShell.setState({ spaceFormOpen: false })
      setFormBusy(false)
    } else {
      formInstanceRef.current += 1
      setFormInstance(formInstanceRef.current)
      useShell.setState({ spaceFormOpen: true })
      setConfirm(null)
    }
  }

  function handleFormDone(instanceId: number) {
    if (instanceId !== formInstanceRef.current) return
    useShell.setState({ spaceFormOpen: false })
    setFormBusy(false)
  }

  async function handleDeleteSpace(target: CourseSpace) {
    if (pendingDelete) return
    if (!showDocuments || (documentsBySpace.get(target.id)?.length ?? 0) > 0) {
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
      <section className="library-section" aria-label="我的空间">
        <div className="section-header">
          {showDocuments ? <h2>我的空间</h2> : (
            <h2><Button className="spaces-heading" onClick={() => useShell.getState().navigate('spaces')}>
              我的空间
            </Button></h2>
          )}
          <button
            type="button"
            className="row-action add-space"
            aria-label="新建空间"
            aria-expanded={creating}
            title="新建空间"
            disabled={formBusy}
            onClick={toggleForm}
          >
            <Plus />
          </button>
        </div>
        {creating && (
          <NewSpaceForm
            showHome={!showDocuments}
            semesterId={list.selected?.id}
            key={formInstance}
            instanceId={formInstance}
            onBusyChange={setFormBusy}
            onDone={handleFormDone}
          />
        )}
        {browsing && spaces.length > 0 && <SpaceShortcuts list={list} />}
        {spaces.length === 0 ? (
          !creating && <p className="empty-state">{showDocuments ? '还没有资料空间' : '还没有空间'}</p>
        ) : browsing && !list.visible.length ? (
          <p className="empty-state">当前筛选下没有空间</p>
        ) : (
          (browsing ? list.visible : spaces).map((space) => (
            <SpaceRow
              key={space.id}
              showSelection={showDocuments || browsing}
              reader={showDocuments}
              space={space}
              documentCount={documentsBySpace.get(space.id)?.length ?? 0}
              confirming={confirm?.type === 'space' && confirm.id === space.id}
              pending={pendingDelete}
              onRequestDelete={() => void handleDeleteSpace(space)}
              onConfirmDelete={() => void confirmDeleteSpace(space)}
              onCancelDelete={() => setConfirm(null)}
            />
          ))
        )}
      </section>

      {selectedSpace && showDocuments && (
        <section className="library-section" aria-label="空间文档">
          <div className="section-header">
            <h2>
              空间文档 <span className="count">{items.length}</span>
            </h2>
            <Button
              type="button"
              className="import-button"
              aria-label={importing ? '导入中…' : '导入 PDF'}
              title="导入 PDF"
              disabled={importing}
              aria-busy={importing}
              onClick={() => void importPdf(selectedSpace.id)}
            >
              {importing ? <Loader2 className="spin" /> : <Upload />}
              <span>{importing ? '导入中…' : '导入 PDF'}</span>
            </Button>
          </div>
          {items.length === 0 ? (
            <p className="empty-state">这个空间还没有 PDF 文档</p>
          ) : items.length > VIRTUAL_THRESHOLD ? (
            <VirtualDocumentList
              items={items}
              confirmDocId={confirmDocId}
              pending={pendingDelete}
              layoutSignal={layoutSignal}
              onRequestDelete={(doc) => setConfirm({ type: 'document', id: doc.id })}
              onConfirmDelete={(doc) => void confirmDeleteDocument(doc)}
              onCancelDelete={() => setConfirm(null)}
            />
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
