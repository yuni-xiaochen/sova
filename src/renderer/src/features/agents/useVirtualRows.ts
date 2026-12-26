import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

export const VIRTUAL_MESSAGE_THRESHOLD = 30
export const ESTIMATED_MESSAGE_HEIGHT = 160
const OVERSCAN_PX = 600

export interface VirtualRowsResult<T> {
  containerRef: React.RefObject<HTMLDivElement | null>
  virtualized: boolean
  windowItems: Array<{ item: T; index: number }>
  topSpacer: number
  bottomSpacer: number
  measureRow: (id: string, height: number) => void
}

/**
 * Lightweight dynamic-height virtual window for long message lists. Heights are measured
 * by visible rows (ResizeObserver); unmeasured rows use a conservative estimate. Short
 * conversations render fully without spacers.
 */
export function useVirtualRows<T extends { id: string }>(items: T[]): VirtualRowsResult<T> {
  const containerRef = useRef<HTMLDivElement>(null)
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 })
  const heightsRef = useRef(new Map<string, number>())
  const [measureVersion, setMeasureVersion] = useState(0)
  const virtualized = items.length > VIRTUAL_MESSAGE_THRESHOLD

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      setViewport((previous) =>
        previous.scrollTop === el.scrollTop && previous.height === el.clientHeight
          ? previous
          : { scrollTop: el.scrollTop, height: el.clientHeight },
      )
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update)
      observer.observe(el)
    }
    return () => {
      el.removeEventListener('scroll', update)
      observer?.disconnect()
    }
  }, [])

  useEffect(() => {
    if (heightsRef.current.size === 0) return
    const ids = new Set(items.map((item) => item.id))
    let removed = false
    for (const id of [...heightsRef.current.keys()]) {
      if (!ids.has(id)) {
        heightsRef.current.delete(id)
        removed = true
      }
    }
    if (removed) setMeasureVersion((version) => version + 1)
  }, [items])

  const measureRow = useCallback((id: string, height: number) => {
    if (!height || height <= 0) return
    const previous = heightsRef.current.get(id)
    if (previous !== undefined && Math.abs(previous - height) < 0.5) return
    heightsRef.current.set(id, height)
    setMeasureVersion((version) => version + 1)
  }, [])

  const layout = useMemo(() => {
    if (!virtualized) return undefined
    const offsets = new Array<number>(items.length + 1)
    offsets[0] = 0
    for (let index = 0; index < items.length; index++) {
      const item = items[index]!
      const height = heightsRef.current.get(item.id) ?? ESTIMATED_MESSAGE_HEIGHT
      offsets[index + 1] = offsets[index]! + height
    }
    return { offsets, total: offsets[items.length]! }
    // measureVersion intentionally invalidates cached heights
  }, [items, virtualized, measureVersion])

  const range = useMemo(() => {
    if (!layout) return undefined
    const top = Math.max(0, viewport.scrollTop - OVERSCAN_PX)
    const bottom = viewport.scrollTop + Math.max(viewport.height, 600) + OVERSCAN_PX
    let low = 0
    let high = items.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (layout.offsets[mid + 1]! <= top) low = mid + 1
      else high = mid
    }
    const start = low
    low = start
    high = items.length
    while (low < high) {
      const mid = (low + high) >> 1
      if (layout.offsets[mid]! < bottom) low = mid + 1
      else high = mid
    }
    const end = Math.min(items.length, Math.max(start + 1, low))
    return {
      start,
      end,
      topSpacer: layout.offsets[start]!,
      bottomSpacer: layout.total - layout.offsets[end]!,
    }
  }, [layout, viewport.scrollTop, viewport.height, items.length])

  const windowItems = useMemo(() => {
    if (!range) return undefined
    const visible: Array<{ item: T; index: number }> = []
    for (let index = range.start; index < range.end; index++) {
      visible.push({ item: items[index]!, index })
    }
    return visible
  }, [range, items])

  return {
    containerRef,
    virtualized,
    windowItems: windowItems ?? items.map((item, index) => ({ item, index })),
    topSpacer: range?.topSpacer ?? 0,
    bottomSpacer: range?.bottomSpacer ?? 0,
    measureRow,
  }
}
