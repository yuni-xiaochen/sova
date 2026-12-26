import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import type { PDFDocumentProxy, RenderTask, TextLayer } from 'pdfjs-dist'
import type { Highlight, NormalizedRect } from '../../../../shared/index.ts'
import type { PendingJump } from '../shell/store.ts'
import { extractSelectionAnchor, resolveAnchorRects } from './anchor.ts'
import type { SelectionContext } from './anchor.ts'
import { loadPdfJs } from './pdfLoader.ts'

export interface ActiveSelection extends SelectionContext {
  selectionRect: DOMRect
  highlight?: Highlight
}

export interface PageSize {
  width: number
  height: number
}

interface Props extends PageSize {
  top: number
  page: number
  docId: string
  pdf: PDFDocumentProxy
  highlights: Highlight[]
  jump?: PendingJump
  onMeasure: (page: number, size: PageSize) => void
  onSelect: (selection: ActiveSelection) => void
  onFocus: (id: string) => void
}

function geometry(rect: NormalizedRect) {
  return {
    left: rect.x * 100 + '%',
    top: rect.y * 100 + '%',
    width: rect.width * 100 + '%',
    height: rect.height * 100 + '%',
  }
}

function FlashFocusLayer({
  jump,
  root,
  onFocus,
}: {
  jump: PendingJump
  root: HTMLElement
  onFocus: Props['onFocus']
}) {
  const ref = useRef<HTMLDivElement>(null)
  const rects = useMemo(
    () => resolveAnchorRects({ ...jump.target.anchor, rects: jump.rects }, root),
    [jump, root],
  )
  useLayoutEffect(() => {
    const first = ref.current?.firstElementChild
    if (rects.length) first?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    onFocus(jump.id)
  }, [jump.id, onFocus, rects])
  return (
    <div className="flash-focus" ref={ref} aria-hidden>
      {rects.length ? (
        rects.map((rect, i) => <i key={i} style={geometry(rect)} />)
      ) : (
        <i className="inset-0" />
      )}
    </div>
  )
}

export function PdfPageView({
  top,
  width,
  height,
  page,
  docId,
  pdf,
  highlights,
  jump,
  onMeasure,
  onSelect,
  onFocus,
}: Props) {
  const sheet = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(0)
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const loadToken = useRef(0)
  const dpr = window.devicePixelRatio || 1

  useLayoutEffect(() => {
    const token = ++loadToken.current
    const controller = new AbortController()
    const stale = () => controller.signal.aborted || token !== loadToken.current
    const buffer = canvas.current!
    const container = layer.current!
    let task: RenderTask | undefined
    let text: TextLayer | undefined
    setReady(0)
    setError(false)
    async function paint() {
      const [proxy, js] = await Promise.all([pdf.getPage(page), loadPdfJs()])
      if (stale()) return
      const base = proxy.getViewport({ scale: 1 })
      onMeasure(page, { width: base.width, height: base.height })
      const scale = width / base.width
      const viewport = proxy.getViewport({ scale })
      buffer.width = Math.ceil(width * dpr)
      buffer.height = Math.ceil(viewport.height * dpr)
      container.style.setProperty('--total-scale-factor', String(scale * proxy.userUnit))
      task = proxy.render({ canvas: buffer, viewport, transform: [dpr, 0, 0, dpr, 0, 0] })
      text = new js.TextLayer({ container, viewport, textContentSource: proxy.streamTextContent() })
      await Promise.all([task.promise, text.render()])
      if (!stale()) setReady(token)
    }
    void paint().catch(() => {
      if (!stale()) setError(true)
    })
    return () => {
      controller.abort()
      task?.cancel()
      text?.cancel()
      container.replaceChildren()
      buffer.width = buffer.height = 0
    }
  }, [page, pdf, width, dpr, retry, onMeasure])

  const marks = useMemo(
    () =>
      ready && sheet.current
        ? highlights.map((highlight) => ({
            highlight,
            rects: resolveAnchorRects(highlight.anchor, sheet.current!),
          }))
        : [],
    [ready, highlights],
  )

  function select(e: MouseEvent<HTMLDivElement>) {
    if (!ready || e.button !== 0) return
    const selected = window.getSelection()
    if (selected && !selected.isCollapsed) {
      const context = extractSelectionAnchor(selected, e.currentTarget, page, docId)
      if (context)
        onSelect({ ...context, selectionRect: selected.getRangeAt(0).getBoundingClientRect() })
      return
    }
    const box = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - box.left) / box.width
    const y = (e.clientY - box.top) / box.height
    for (const { highlight, rects } of [...marks].reverse()) {
      const hit = rects.find(
        (r) => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height,
      )
      if (!hit) continue
      const anchor = highlight.anchor
      onSelect({
        anchor,
        highlight,
        surroundingContext: (anchor.prefix ?? '') + anchor.exactQuote + (anchor.suffix ?? ''),
        selectionRect: new DOMRect(
          box.left + hit.x * box.width,
          box.top + hit.y * box.height,
          hit.width * box.width,
          hit.height * box.height,
        ),
      })
      return
    }
  }
  return (
    <div
      className="pdf-page"
      ref={sheet}
      style={{ top, width, height }}
      data-page={page}
      aria-label={`第 ${page} 页`}
      onMouseUp={select}
    >
      <canvas ref={canvas} />
      <div className="highlight-layer" aria-hidden>
        {marks.map(({ highlight, rects }) =>
          rects.map((r, i) => (
            <i
              key={highlight.id + '-' + i}
              data-color={highlight.color}
              style={{ ...geometry(r), backgroundColor: `var(--hl-${highlight.color})` }}
            />
          )),
        )}
      </div>
      <div className="textLayer" ref={layer} />
      {!!ready && sheet.current && jump && (
        <FlashFocusLayer key={jump.id} root={sheet.current} jump={jump} onFocus={onFocus} />
      )}
      {!ready && (
        <div className="page-status">
          {error ? (
            <p role="alert">
              此页渲染失败{' '}
              <button className="control" onClick={() => setRetry((n) => n + 1)}>
                重试
              </button>
            </p>
          ) : (
            <div className="skeleton" aria-label="正在绘制页面" />
          )}
        </div>
      )}
    </div>
  )
}
