import { useCallback, useEffect, useRef, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { Highlight, HighlightColor, StudyDocument } from '../../../../shared/index.ts'
import { useShell } from '../shell/store.ts'
import { openPdfDocument, pdfErrors } from './pdfLoader.ts'
import type { ActiveSelection, PageSize } from './PdfPageView.tsx'

interface Loaded {
  pdf: PDFDocumentProxy
  initial: number
  base: PageSize
}

export function useDocument(doc: StudyDocument) {
  // The parent keys this hook by document and retry. Progress patches must not reopen it.
  const initial = useRef(doc)
  const loadToken = useRef(0)
  const [loaded, setLoaded] = useState<Loaded>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const progress = useRef<(page: number) => void>(() => {})

  useEffect(() => {
    const token = ++loadToken.current
    const controller = new AbortController()
    const active = () => !controller.signal.aborted && loadToken.current === token
    const { id: documentId, pageCount, lastReadPage } = initial.current
    let pending: number | undefined
    let timer: number | undefined

    async function write(page: number, count?: number) {
      try {
        const version = useShell.getState().snapshotProgress(documentId, page, count)
        const result = await window.sova.invoke('documents.updateProgress', {
          documentId,
          lastReadPage: page,
          ...(count ? { pageCount: count } : {}),
        })
        if (!result.ok) throw new Error()
        useShell.getState().patchDocument(result.data, version)
      } catch {
        if (count) throw new Error('PROGRESS')
        if (active()) setNotice('阅读进度未保存，请重试。')
      }
    }
    function flush() {
      window.clearTimeout(timer)
      if (pending === undefined) return
      const page = pending
      pending = undefined
      void write(page)
    }
    progress.current = (page) => {
      useShell.getState().setLivePage(documentId, page)
      pending = page
      window.clearTimeout(timer)
      timer = window.setTimeout(flush, 350)
    }
    window.addEventListener('pagehide', flush)

    async function open() {
      const pdf = await openPdfDocument(documentId, controller.signal, fail)
      if (!active()) return
      const page = Math.min(pdf.numPages, Math.max(1, lastReadPage))
      useShell.getState().setLivePage(documentId, page)
      if (pdf.numPages !== pageCount) await write(page, pdf.numPages)
      if (!active()) return
      const [first, marks] = await Promise.all([
        pdf.getPage(1),
        window.sova.invoke('highlights.listByDocument', { documentId }),
      ])
      if (!active()) return
      if (!marks.ok) throw new Error('MARKS')
      const { width, height } = first.getViewport({ scale: 1 })
      setHighlights(marks.data)
      setLoaded({ pdf, initial: page, base: { width, height } })
    }
    function fail(err: unknown) {
      if (!active()) return
      const errors: Record<string, string> = {
        ...pdfErrors,
        MARKS: '无法读取文档高亮。',
        PROGRESS: '无法更新文档页数。',
      }
      flush()
      setLoaded(undefined)
      setHighlights([])
      setError(
        errors[err instanceof Error ? err.message : ''] ?? '无法打开此 PDF，请检查文件后重试。',
      )
      controller.abort()
      loadToken.current++
    }
    void open().catch(fail)
    return () => {
      controller.abort()
      loadToken.current++
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [])

  const updateHighlight = useCallback(
    async (selection: ActiveSelection, color?: HighlightColor) => {
      const token = loadToken.current
      const { anchor, highlight } = selection
      try {
        if (!color && highlight) {
          const deleted = await window.sova.invoke('highlights.delete', {
            highlightId: highlight.id,
          })
          if (!deleted.ok) throw new Error()
          if (token === loadToken.current)
            setHighlights((items) => items.filter((h) => h.id !== highlight.id))
        } else if (color) {
          const result = highlight
            ? await window.sova.invoke('highlights.update', { highlightId: highlight.id, color })
            : await window.sova.invoke('highlights.create', { anchor, color })
          if (!result.ok) throw new Error()
          if (token === loadToken.current)
            setHighlights((items) =>
              highlight
                ? items.map((h) => (h.id === highlight.id ? result.data : h))
                : [...items, result.data],
            )
        }
      } catch {
        if (token === loadToken.current) setNotice('高亮未能保存，请重试。')
      }
    },
    [],
  )
  return { loaded, error, notice, setNotice, highlights, updateHighlight, progress }
}
