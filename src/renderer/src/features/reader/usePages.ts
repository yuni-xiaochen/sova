import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PageSize } from './PdfPageView.tsx'

const margin = 16

function pageAt(tops: number[], y: number) {
  let first = 0
  let last = tops.length - 1
  while (first < last) {
    const mid = Math.ceil((first + last) / 2)
    if (tops[mid] <= y) first = mid
    else last = mid - 1
  }
  return first
}

export function usePages(
  count: number,
  initial: number,
  base: PageSize,
  onPage: (page: number) => void,
) {
  const viewport = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState({ width: 0, height: 0, dpr: 1 })
  const [zoom, setZoom] = useState<number>()
  const [sizes, setSizes] = useState(new Map<number, PageSize>())
  const [position, setPosition] = useState({ page: initial, end: initial })
  const anchor = useRef({ page: initial, fraction: 0 })

  useLayoutEffect(() => {
    const el = viewport.current!
    function resize() {
      setBox({ width: el.clientWidth, height: el.clientHeight, dpr: window.devicePixelRatio })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    window.addEventListener('resize', resize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [])

  const onMeasure = useCallback(
    (page: number, size: PageSize) => {
      setSizes((prev) => {
        const known = prev.get(page) ?? base
        if (size.width === known.width && size.height === known.height) return prev
        return new Map(prev).set(page, size)
      })
    },
    [base],
  )
  const layout = useMemo(() => {
    const tops: number[] = []
    let top = margin
    let widest = 0
    const fitWidth = Math.max(1, box.width - 2 * margin)
    const pages = Array.from({ length: count }, (_, index) => {
      const size = sizes.get(index + 1) ?? base
      const width = zoom ? size.width * zoom : fitWidth
      const height = (width * size.height) / size.width
      tops.push(top)
      const result = { top, width, height, page: index + 1 }
      top += height + margin
      widest = Math.max(widest, width)
      return result
    })
    return {
      pages,
      tops,
      width: widest + 2 * margin,
      height: Math.max(top, tops[count - 1] + box.height - margin),
    }
  }, [count, base, box.width, box.height, sizes, zoom])

  const scroll = useCallback(() => {
    const el = viewport.current!
    const y = el.scrollTop + margin
    const index = pageAt(layout.tops, y + 0.5)
    const end = pageAt(layout.tops, el.scrollTop + box.height) + 1
    const { page, top, height } = layout.pages[index]
    if (page !== anchor.current.page) onPage(page)
    anchor.current = { page, fraction: Math.max(0, (y - top) / (height + margin)) }
    setPosition((prev) => (prev.page === page && prev.end === end ? prev : { page, end }))
  }, [layout, box.height, onPage])

  useLayoutEffect(() => {
    // The first layout has no measured width. Its tiny placeholder pages may
    // all fit in one viewport, so scrolling now would erase the saved page.
    if (!box.width) return
    const { page, fraction } = anchor.current
    const item = layout.pages[page - 1]
    viewport.current!.scrollTop = item.top - margin + fraction * (item.height + margin)
    scroll()
  }, [layout, scroll, box.width])

  const go = useCallback(
    (page: number) => {
      const index = Math.max(1, Math.min(count, page)) - 1
      viewport.current!.scrollTop = layout.tops[index] - margin
      scroll()
    },
    [count, layout, scroll],
  )

  const current = position.page
  const scale = zoom ?? layout.pages[current - 1].width / (sizes.get(current) ?? base).width
  return {
    viewport,
    scroll,
    go,
    current,
    scale,
    zoom,
    setZoom,
    box,
    onMeasure,
    paper: { width: layout.width, height: layout.height },
    visible: box.width ? layout.pages.slice(Math.max(0, current - 2), position.end + 1) : [],
  }
}
