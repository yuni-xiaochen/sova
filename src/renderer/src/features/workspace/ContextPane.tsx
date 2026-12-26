import { CalendarDays, ChevronLeft, ChevronRight, FileText, FolderPlus, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button, IconButton } from '../../components/ui/Button.tsx'
import { selectDocument } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { localDay, monthDays, type Entry } from './entries.ts'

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
  const [cursor, setCursor] = useState<Date>()
  const day = useShell((s) => s.day)
  const area = useShell((s) => s.area)
  const navigate = useShell((s) => s.navigate)
  const month = (cursor ?? today).getMonth()
  const year = (cursor ?? today).getFullYear()
  const marked = useMemo(() => new Set(entries.map((item) => item.day)), [entries])
  return (
    <section className="context-block" aria-label="记录日历">
      <header>
        <strong>{year} 年 {month + 1} 月</strong>
        <span className="flex-1" />
        <IconButton label="上个月" onClick={() => setCursor(new Date(year, month - 1, 1))}>
          <ChevronLeft />
        </IconButton>
        <Button className="calendar-reset" onClick={() => {
          setCursor(undefined)
          navigate('journal', area, localDay(today))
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
                setCursor(date)
                navigate('journal', area, day === key ? undefined : key)
              }}>
              {date.getDate()}
            </button>
          )
        })}
      </div>
      <p><CalendarDays />选择日期回看当天创建的内容</p>
    </section>
  )
}

export function ContextPane({ entries, newSpace }: { entries: Entry[]; newSpace: () => void }) {
  const documents = useShell((s) => s.documents)
  const spaces = useShell((s) => s.spaces)
  const area = useShell((s) => s.area)
  const status = useShell((s) => s.status)
  const creating = useShell((s) => s.spaceFormOpen)
  const recent = useMemo(() => {
    const ids = new Set(spaces.filter((space) => !area || space.category === area).map((s) => s.id))
    return documents.filter((d) => ids.has(d.spaceId))
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '')).slice(0, 4)
  }, [documents, spaces, area])

  return (
    <div className="context-pane">
      <Calendar entries={entries} />
      <section className="context-block">
        <header><strong>最近资料</strong></header>
        {status === 'loading' ? <div className="skeleton" /> : status === 'error' ? (
          <p role="alert">资料暂时不可用</p>
        ) : recent.length ? recent.map((doc) => (
          <Button className="recent-doc" key={doc.id} title={doc.title} onClick={() => selectDocument(doc.id)}>
            <FileText /><span className="truncate">{doc.title}</span>
            <span className="ml-auto shrink-0 text-caption">{doc.lastReadPage} / {doc.pageCount}</span>
          </Button>
        )) : (
          <p>导入的讲义、论文和简历会显示在这里。</p>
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
