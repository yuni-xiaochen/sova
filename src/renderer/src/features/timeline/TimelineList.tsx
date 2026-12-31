import { Circle, CircleCheck, Flag, NotebookText } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Semester, TimelineItem, TimelinePage, TimelineQuery } from '../../../../shared/index.ts'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { areas } from '../workspace/entries.ts'
import { Sketch } from '../workspace/Sketch.tsx'
import { headingHeight, layout, rowHeight, windowRange } from './model.ts'

interface Props {
  query: TimelineQuery
  semesters: Semester[]
  reset?: () => void
}

function usePages(query: TimelineQuery, nearEnd: (items: TimelineItem[]) => boolean) {
  const version = useShell((s) => s.cardsVersion)
  const [retry, setRetry] = useState(0)
  const [page, setPage] = useState<TimelinePage>()
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(version)
  const start = !page || refresh !== version
  const cursor = start ? undefined : page.next
  const needed = start || (!!cursor && nearEnd(page.items))

  useEffect(() => {
    if (!needed || failed) return
    let current = true
    window.sova.invoke('cards.timeline', { ...query, cursor, limit: 80 }).then((result) => {
      if (!current) return
      if (!result.ok) return setFailed(true)
      setPage((old) => cursor && old
        ? { items: old.items.concat(result.data.items), next: result.data.next } : result.data)
      setRefresh(version)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [query, version, needed, failed, cursor, retry])
  return { items: page?.items, busy: needed && !failed, failed, again: () => {
    setFailed(false)
    setRetry((n) => n + 1)
  } }
}

export function TimelineList({ query, semesters, reset }: Props) {
  const spaces = useShell((s) => s.spaces)
  const selected = useShell((s) => s.focusedId)
  const saved = useShell((s) => s.savedRecord?.id)
  const [offset, setOffset] = useState(() => useShell.getState().scrollTop)
  const [height, setHeight] = useState(600)
  const [pinned, setPinned] = useState<number>()
  const scroller = useRef<HTMLDivElement>(null)
  const names = useMemo(() => new Map(spaces.map((space) => [space.id, space.name])), [spaces])
  const { items, busy, failed, again } = usePages(query,
    (loaded) => offset + height + 640 >= loaded.length * rowHeight)
  const list = useMemo(() => layout(items ?? [], semesters), [items, semesters])
  const [from, to] = windowRange(list.rows, offset, height)
  const visible = Array.from({ length: to - from }, (_, i) => from + i)
  if (pinned !== undefined && list.rows[pinned] && (pinned < from || pinned >= to)) {
    if (pinned < from) visible.unshift(pinned)
    else visible.push(pinned)
  }

  useLayoutEffect(() => {
    const el = scroller.current!
    const measure = () => setHeight(el.clientHeight || 600)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const el = scroller.current!
    if (items && el.scrollTop !== offset && !failed) el.scrollTop = offset
  }, [items, failed, offset])

  function open(item: TimelineItem) {
    useShell.setState({ focusedId: item.id, inspectorCollapsed: false, assistantOpen: false })
  }

  return <div className="timeline-scroll" ref={scroller} aria-label="时间线列表" aria-busy={busy}
    onScroll={(e) => {
      const scrollTop = e.currentTarget.scrollTop
      setOffset(scrollTop)
      useShell.setState({ scrollTop })
    }}>
    <div className="time-pages" style={{ height: busy ? Math.max(offset + height, list.height) : list.height }}>
      {visible.map((index) => {
        const { item, header, top } = list.rows[index]
        const Icon = item.milestone ? Flag : item.kind === 'journal' ? NotebookText : item.done ? CircleCheck : Circle
        const info = [item.kind === 'goal' ? (item.done ? '已完成目标' : '目标') : '记录',
          item.spaceId && names.get(item.spaceId), item.area && areas[item.area], item.inferred && '按创建日'].filter(Boolean)
        return <div className="time-slot" key={item.id} style={{ top }}>
          {header && <header style={{ height: headingHeight }}>
            <h2>{header.month}</h2><span className="truncate" title={header.term}>{header.term}</span>
          </header>}
          <button className="time-event control" data-event-id={item.id} aria-pressed={selected === item.id}
            data-milestone={item.milestone} data-fresh={saved === item.id || undefined}
            style={{ height: rowHeight }} onClick={() => open(item)} title={item.title}
            onFocus={() => setPinned(index)} onBlur={() => setPinned(undefined)}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
              event.preventDefault()
              const step = event.key === 'ArrowDown' ? 1 : -1
              const target = list.rows[index + step]
              if (!target) return
              const el = scroller.current!
              const next = el.querySelectorAll<HTMLButtonElement>('.time-event')[visible.indexOf(index + step)]
              if (next) {
                next.focus({ preventScroll: true })
                next.scrollIntoView({ block: 'nearest' })
              }
            }}>
            <time dateTime={item.day}>{item.day.slice(5).replace('-', '/')}</time>
            <span className="time-mark"><Icon /></span>
            <span className="time-copy"><strong className="truncate">{item.title}</strong>
              <small className="truncate">{info.join(' · ')}</small>
            </span>
            {item.milestone && <span className="time-flag">里程碑</span>}
          </button>
        </div>
      })}
    </div>
    {busy && !items && <div className="time-pending" role="status" aria-label="正在加载时间线">
      <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
    </div>}
    {failed && <p role="alert">时间线加载失败。<Button onClick={again}>重试</Button></p>}
    {!failed && !busy && items?.length === 0 && <div className="time-empty">
      <Sketch kind="sunrise" />
      {reset ? <><p>没有符合筛选条件的经历</p><Button onClick={reset}>清除筛选</Button></>
        : <><p>还没有成长记录或目标</p><Button onClick={() => useShell.getState().quickRecord()}>记下第一件事</Button></>}
    </div>}
  </div>
}
