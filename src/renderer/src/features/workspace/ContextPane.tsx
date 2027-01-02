import { CalendarDays, ChevronLeft, ChevronRight, FileText, FolderPlus, Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Button, IconButton } from '../../components/ui/Button.tsx'
import { selectDocument } from '../library/actions.ts'
import { collect } from '../portfolio/actions.ts'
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

function Calendar() {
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
  const days = useMemo(() => monthDays(year, month), [year, month])
  const version = useShell((s) => s.cardsVersion)
  const retry = useShell((s) => s.bumpCardsVersion)
  const [marked, setMarked] = useState<Set<string>>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    setFailed(false)
    setMarked(undefined)
    window.sova.invoke('cards.calendar', {
      from: localDay(days[0]), to: localDay(days[days.length - 1]), area,
    }).then((result) => {
      if (!active) return
      if (result.ok) setMarked(new Set(result.data))
      else setFailed(true)
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [days, version, area])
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
      <div className="month-grid" aria-busy={!marked && !failed}>
        {Array.from('一二三四五六日', (w) => <span key={w}>{w}</span>)}
        {days.map((date) => {
          const key = localDay(date)
          const active = marked?.has(key)
          return (
            <button key={key} className="control" aria-label={key}
              aria-current={key === localDay(today) ? 'date' : undefined}
              aria-pressed={day === key}
              data-muted={date.getMonth() !== month}
              data-marked={active}
              title={!marked || active ? '查看当天内容' : '当天没有记录'}
              onClick={() => {
                navigate('journal', area, day === key ? undefined : key)
                setCursor(date)
              }}>
              {date.getDate()}
            </button>
          )
        })}
      </div>
      {failed ? <p role="alert">日历标记加载失败<Button onClick={retry}>重试</Button></p>
        : <p><CalendarDays />按日期回顾记录，不含待办日程</p>}
    </section>
  )
}

export function ContextPane({ entries, newSpace }: { entries: Entry[]; newSpace: () => void }) {
  const journal = useShell((s) => s.view === 'journal')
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
      <Calendar />
      {focus && (
        <section className="context-block focus-detail" aria-label="所选内容">
          <header>
            <strong>{{ goal: '目标', journal: '成长记录', knowledge: '知识卡片' }[focus.kind]}</strong>
            <time>{focus.day}</time>
          </header>
          <h3>{focus.card.title}</h3>
          {focus.card.body && <p>{focus.card.body}</p>}
          {focus.area && <p>{areas[focus.area]}</p>}
          {focus.card.event && <Button onClick={() => useShell.setState({ editor: focus })}>编辑这条记录</Button>}
          {focus.kind === 'journal' && <Button onClick={() => collect(focus.card.id)}>收为成果</Button>}
        </section>
      )}
      {!journal && <section className="context-block recent-files">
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
            {spaces.length ? '新建个人空间' : '创建第一个空间'}
          </Button>
        )}
      </section>}
    </div>
  )
}
