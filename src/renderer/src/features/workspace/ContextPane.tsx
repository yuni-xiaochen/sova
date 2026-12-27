import { CalendarDays, ChevronLeft, ChevronRight, FileText, FolderPlus, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button, IconButton } from '../../components/ui/Button.tsx'
import { selectDocument } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { Sketch } from './Sketch.tsx'
import { areas, localDay, monthDays, type Entry } from './entries.ts'

export function useToday() {
  const [today, set] = useState(() => new Date())
  useEffect(() => {
    function update() {
      const now = new Date()
      set((previous) => localDay(now) === localDay(previous) ? previous : now)
    }
    const timer = window.setInterval(update, 60000)
    window.addEventListener('focus', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [])
  return today
}

function Calendar({ entries }: { entries: Entry[] }) {
  const today = useToday()
  const cursorMonth = useShell((s) => s.calendarMonth)
  const cursor = cursorMonth ? new Date(cursorMonth + '-01T12:00:00') : today
  function setCursor(date: Date) {
    useShell.setState({ calendarMonth: localDay(date).slice(0, 7) })
  }
  const day = useShell((s) => s.day)
  const area = useShell((s) => s.area)
  const navigate = useShell((s) => s.navigate)
  const month = cursor.getMonth()
  const year = cursor.getFullYear()
  const marked = useMemo(() => new Set(entries.map((item) => item.day)), [entries])
  return (
    <section className="context-block record-calendar" aria-label="记录日历">
      <header>
        <strong>{year} 年 {month + 1} 月</strong>
        <span className="flex-1" />
        <IconButton label="上个月" onClick={() => setCursor(new Date(year, month - 1, 1))}>
          <ChevronLeft />
        </IconButton>
        <Button className="calendar-reset" aria-label="回看今天的记录" onClick={() => {
          navigate('journal', area, localDay(today))
          setCursor(today)
        }}>今天</Button>
        <IconButton label="下个月" onClick={() => setCursor(new Date(year, month + 1, 1))}>
          <ChevronRight />
        </IconButton>
      </header>
      <div className="month-grid">
        {Array.from('一二三四五六日', (w) => <span key={w}>{w}</span>)}
        {monthDays(year, month).map((date) => {
          const key = localDay(date)
          const active = marked.has(key)
          return (
            <button key={key} className="control" aria-label={key}
              aria-current={key === localDay(today) ? 'date' : undefined}
              aria-pressed={day === key}
              data-muted={date.getMonth() !== month}
              data-marked={active}
              title={active ? '查看当天记录' : '当天没有记录'}
              onClick={() => {
                navigate('journal', area, day === key ? undefined : key)
                setCursor(date)
              }}>
              {date.getDate()}
            </button>
          )
        })}
      </div>
      <p><CalendarDays />选择日期，回看记录</p>
    </section>
  )
}

export function ContextPane({ entries, newSpace }: { entries: Entry[]; newSpace: () => void }) {
  const documents = useShell((s) => s.documents)
  const spaces = useShell((s) => s.spaces)
  const area = useShell((s) => s.area)
  const status = useShell((s) => s.status)
  const creating = useShell((s) => s.spaceFormOpen)
  const focusedId = useShell((s) => s.focusedId)
  const focus = focusedId ? entries.find((entry) => entry.card.id === focusedId) : undefined
  const recent = useMemo(() => {
    const ids = new Set(spaces.filter((space) => !area || space.category === area).map((s) => s.id))
    return documents.filter((d) => ids.has(d.spaceId))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).slice(0, 4)
  }, [documents, spaces, area])

  return (
    <div className="context-pane">
      <Calendar entries={entries} />
      {focus && (
        <section className="context-block focus-detail" aria-label="所选内容">
          <header>
            <strong>{{ goal: '目标', journal: '成长记录', knowledge: '知识卡片' }[focus.kind]}</strong>
            <time>{focus.day}</time>
          </header>
          <h3>{focus.card.title}</h3>
          {focus.card.body && <p>{focus.card.body}</p>}
          {focus.area && <p>{areas[focus.area]}</p>}
        </section>
      )}
      <section className="context-block recent-files">
        <header><strong>最近资料</strong></header>
        {status === 'loading' ? <div className="skeleton" /> : status === 'error' ? (
          <p role="alert">资料暂时不可用</p>
        ) : recent.length ? recent.map((doc) => (
          <Button className="recent-doc" key={doc.id} title={doc.title} onClick={() => selectDocument(doc.id)}>
            <FileText /><span className="truncate">{doc.title}</span>
            <span className="ml-auto shrink-0 text-caption">{doc.lastReadPage} / {doc.pageCount}</span>
          </Button>
        )) : (
          <div className="recent-empty">
            <Sketch kind="folder" />
            <p>导入的讲义、论文和简历会显示在这里。</p>
          </div>
        )}
        {status === 'ready' && (
          <Button className="context-add" disabled={creating} onClick={newSpace}>
            {spaces.length ? <Plus /> : <FolderPlus />}
            {spaces.length ? '新建资料空间' : '创建第一个空间'}
          </Button>
        )}
      </section>
    </div>
  )
}
