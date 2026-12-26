import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ListTree, Maximize2, Minus, Plus } from 'lucide-react'
import type { Highlight, StudyDocument } from '../../../../shared/index.ts'
import { useShell } from '../shell/store.ts'
import type { PendingJump } from '../shell/store.ts'
import { OutlineDrawer } from './OutlineDrawer.tsx'
import { PdfPageView } from './PdfPageView.tsx'
import type { ActiveSelection } from './PdfPageView.tsx'
import { SelectionToolbar } from './SelectionToolbar.tsx'
import { useDocument } from './useDocument.ts'
import { usePages } from './usePages.ts'
import './reader.css'

type Model = ReturnType<typeof useDocument>
const empty: Highlight[] = []

function Pages({
  doc,
  loaded,
  model,
}: {
  doc: StudyDocument
  loaded: NonNullable<Model['loaded']>
  model: Model
}) {
  const { pdf, base, initial } = loaded
  const count = pdf.numPages
  const { progress, highlights, updateHighlight } = model
  const { viewport, scroll, go, current, scale, zoom, setZoom, box, onMeasure, paper, visible } =
    usePages(count, initial, base, progress.current)
  const [draft, setDraft] = useState<string>()
  const [outline, setOutline] = useState(false)
  const [selection, setSelection] = useState<ActiveSelection>()
  const [flash, setFlash] = useState<PendingJump>()
  const pending = useShell((s) => s.pendingJump)
  const container = useRef<HTMLDivElement>(null)
  const byPage = useMemo(() => {
    const pages = new Map<number, Highlight[]>()
    for (const h of highlights) {
      const page = h.anchor.page
      if (!pages.has(page)) pages.set(page, [])
      pages.get(page)!.push(h)
    }
    return pages
  }, [highlights])
  const close = useCallback(() => setSelection(undefined), [])
  useLayoutEffect(close, [box, zoom, close])
  function navigate(page: number) {
    close()
    setOutline(false)
    setDraft(undefined)
    go(page)
  }
  function finish() {
    window.getSelection()?.removeAllRanges()
    close()
  }

  useLayoutEffect(() => {
    if (
      !box.width ||
      !pending ||
      pending.target.anchor.documentId !== doc.id ||
      pending.id === flash?.id
    )
      return
    const { page } = pending.target.anchor
    const mark = highlights.find((h) => h.id === pending.highlightId)
    const dest = Math.max(1, Math.min(page, count))
    setFlash({
      ...pending,
      rects: pending.rects ?? pending.target.anchor.rects ?? mark?.anchor.rects,
      target: { ...pending.target, anchor: { ...pending.target.anchor, page: dest } },
    })
    navigate(dest)
  }, [pending, box.width, doc.id, flash?.id, count, highlights, go])

  const timer = useRef<number>(undefined)
  const onFocus = useCallback((id: string) => {
    useShell.getState().clearPendingJump(id)
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(
      () => setFlash((old) => (old?.id === id ? undefined : old)),
      1800,
    )
  }, [])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  return (
    <>
      <div className="pdf-controls" role="toolbar" aria-label="阅读控制">
        <button
          className="control"
          aria-label="切换目录"
          title="目录"
          aria-expanded={outline}
          onClick={() => setOutline(!outline)}
        >
          <ListTree />
        </button>
        <span className="pdf-divider" />
        <button
          className="control"
          aria-label="上一页"
          title="上一页"
          disabled={current === 1}
          onClick={() => navigate(current - 1)}
        >
          <ChevronLeft />
        </button>
        <input
          aria-label="页码"
          inputMode="numeric"
          value={draft ?? current}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              const n = Number(draft ?? current)
              if (Number.isSafeInteger(n) && n > 0) navigate(n)
              e.currentTarget.blur()
            }
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
        />
        <span>/ {count}</span>
        <button
          className="control"
          aria-label="下一页"
          title="下一页"
          disabled={current === count}
          onClick={() => navigate(current + 1)}
        >
          <ChevronRight />
        </button>
        <span className="pdf-divider" />
        <button
          className="control"
          aria-label="缩小"
          title="缩小"
          disabled={scale <= 0.25}
          onClick={() => setZoom(Math.max(0.25, scale - 0.1))}
        >
          <Minus />
        </button>
        <span className="pdf-scale">{Math.round(scale * 100)}%</span>
        <button
          className="control"
          aria-label="放大"
          title="放大"
          disabled={scale >= 4}
          onClick={() => setZoom(Math.min(4, scale + 0.1))}
        >
          <Plus />
        </button>
        <button
          className="control fit-width"
          aria-label="适合页宽"
          title="适合页宽"
          aria-pressed={!zoom}
          onClick={() => setZoom(zoom ? undefined : 1)}
        >
          <Maximize2 />
          <span>适合页宽</span>
        </button>
      </div>
      <div className="pdf-body" ref={container}>
        {outline && <OutlineDrawer pdf={pdf} onJump={navigate} />}
        <div
          ref={viewport}
          className="pdf-scroll"
          onScroll={() => {
            scroll()
            close()
          }}
        >
          <div className="pdf-paper" style={paper}>
            {visible.map((item) => (
              <PdfPageView
                key={item.page}
                {...item}
                pdf={pdf}
                docId={doc.id}
                onMeasure={onMeasure}
                onSelect={setSelection}
                highlights={byPage.get(item.page) ?? empty}
                jump={flash?.target.anchor.page === item.page ? flash : undefined}
                onFocus={onFocus}
              />
            ))}
          </div>
        </div>
        {selection && container.current && (
          <SelectionToolbar
            container={container.current}
            selectionRect={selection.selectionRect}
            onClose={close}
            onColor={(color) => {
              void updateHighlight(selection, color)
              finish()
            }}
            onDelete={
              selection.highlight
                ? () => {
                    void updateHighlight(selection)
                    finish()
                  }
                : undefined
            }
            onAction={(action) => {
              useShell.getState().dispatchSelectionAction({
                action,
                anchor: selection.anchor,
                documentTitle: doc.title,
                surroundingContext: selection.surroundingContext,
                highlightId: selection.highlight?.id,
              })
              finish()
            }}
          />
        )}
      </div>
    </>
  )
}

function DocumentView({ doc, retry }: { doc: StudyDocument; retry: () => void }) {
  const model = useDocument(doc)
  if (model.error)
    return (
      <div className="m-auto text-center">
        <p role="alert">{model.error}</p>
        <button className="control px-2" onClick={retry}>
          重试
        </button>
      </div>
    )
  if (!model.loaded) return <div className="skeleton m-auto" aria-label="正在加载 PDF" />
  return (
    <>
      {model.notice && (
        <div role="alert">
          {model.notice}
          <button className="control" onClick={() => model.setNotice('')}>
            关闭
          </button>
        </div>
      )}
      <Pages doc={doc} loaded={model.loaded} model={model} />
    </>
  )
}

export default function PdfReader({ doc }: { doc?: StudyDocument }) {
  const [attempt, retry] = useState(0)
  if (!doc) return <p className="m-auto text-muted">请选择文档</p>
  return <DocumentView key={doc.id + ':' + attempt} doc={doc} retry={() => retry((n) => n + 1)} />
}
