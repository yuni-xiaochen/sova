import {
  ArrowRight, ArrowUpRight, CalendarCheck, CalendarPlus, Camera, Check, ChevronDown,
  ChevronUp, Circle, CircleCheck, FileChartColumn, Megaphone, Redo2, RotateCcw,
  Signpost, SquarePen, Undo2,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useReducer, useRef, type Dispatch } from 'react'
import { Button, IconButton } from '../../components/ui/Button.tsx'
import { Campus } from '../workspace/Campus.tsx'
import { localDay, monthDays } from '../workspace/entries.ts'
import {
  advance, chapters, deadline, deadlineTime, paths, start, walks, years,
  type Action, type Chapter, type Task,
} from './story.ts'

const icons = {
  'demo:walk': Camera, 'demo:report': FileChartColumn, 'demo:notice': Megaphone, 'demo:paths': Signpost,
}
type SceneProps = { scene: typeof start.scene; dispatch: Dispatch<Action> }

function sampleDate(day: string) {
  return new Date(day + 'T12:00:00')
}

function Source({ id, dispatch }: { id: Chapter; dispatch: Dispatch<Action> }) {
  const Icon = icons[id]
  return (
    <Button className="sample-source" onClick={() => dispatch({ type: 'go', chapter: id, expand: true })}>
      <Icon /><span>{chapters[id].source}</span><ArrowUpRight />
    </Button>
  )
}

function Calendar({ scene, dispatch }: SceneProps) {
  const { chapter, scheduled } = scene
  const day = chapters[chapter].date
  const month = sampleDate(day)
  const thisMonth = day.slice(0, 7) === deadline.slice(0, 7)
  return (
    <section className="context-block sample-calendar" aria-label="示例日历">
      <header>
        <strong>示例日历</strong>
        <time>{month.getFullYear()} 年 {month.getMonth() + 1} 月</time>
      </header>
      <div className="month-grid">
        {Array.from('一二三四五六日', (w) => <span key={w}>{w}</span>)}
        {monthDays(month.getFullYear(), month.getMonth()).map((date) => {
          const key = localDay(date)
          return (
            <time key={key} dateTime={key} data-muted={date.getMonth() !== month.getMonth()}
              data-active={day === key} data-due={scheduled && key === deadline}>
              {date.getDate()}
            </time>
          )
        })}
      </div>
      {scheduled && thisMonth ? (
        <Button className="sample-event" onClick={() => dispatch({ type: 'go', chapter: 'demo:notice', expand: true })}>
          <CalendarCheck /><span>研究助理申请截止<time dateTime={deadline}>{deadline} · {deadlineTime}</time></span>
        </Button>
      ) : <p>本月暂无示例日程</p>}
    </section>
  )
}

function Observations({ chart = false }: { chart?: boolean }) {
  return (
    <figure className="observations">
      {walks.map((walk) => (
        <div key={walk.route}>
          <strong>{walk.route}</strong>
          <span>{walk.length} 米 · {walk.lights} 盏灯</span>
          {chart && <div className="traffic-bar"><i style={{ width: walk.count + '%' }} /></div>}
          <strong>{walk.count} 人次</strong>
        </div>
      ))}
    </figure>
  )
}

function FieldNotes() {
  return (
    <>
      <figure className="sample-sketch">
        <Campus />
        <figcaption><Camera />摄影社手记　·　图书馆到宿舍，19:00 – 19:30</figcaption>
      </figure>
      <Observations />
      <p className="sample-quote">“也许大家更喜欢有灯的路？下次下雨的时候再来看看。”</p>
    </>
  )
}

function Artifact({ scene, dispatch }: SceneProps) {
  const { chapter, expanded, scheduled } = scene
  const Icon = icons[chapter]
  const report = chapter === 'demo:report'
  return (
    <>
      <section className="artifact">
        <button className="control artifact-title" aria-expanded={expanded}
          onClick={() => dispatch({ type: 'expand' })}>
          <Icon />
          <span>
            <strong>{chapters[chapter].source}</strong>
            <small>{report ? '课程作品 · 查看报告节选与本人贡献' : '学院公告 · 查看要求与截止日期'}</small>
          </span>
          {expanded ? <ChevronUp /> : <ChevronDown />}
        </button>
        {expanded && (
          <div className="artifact-detail">
            {report ? (
              <>
                <h3>报告节选</h3>
                <Observations chart />
                <p>湖边路多走 90 米，却占当晚通行人次的 64%。我们把沿途路灯数加入选路模型。一次观察还不足以证明灯光改变了选择。</p>
                <h3>本人贡献</h3>
                <p>整理两条路线的 100 人次记录，核对路灯数，绘制对比图。队友负责模型求解。</p>
              </>
            ) : (
              <>
                <h3>城市计算研究室 · 学生研究助理</h3>
                <p>协助记录校园步行路线并绘制人流图。希望你有实地调研或数据可视化经验。申请材料为一页简历和一份项目作品。</p>
                <p>报名截止　<time dateTime={deadline}>{deadline}　{deadlineTime}</time></p>
                <Button className={scheduled ? 'scheduled' : 'solid'}
                  onClick={() => dispatch({ type: 'schedule' })}>
                  {scheduled ? <><Check />已加入示例日历 · 移除</> : <><CalendarPlus />加入示例日历</>}
                </Button>
                <p role="status">{scheduled ? '已在示例日历标记 3 月 18 日。' : '仅在本次体验中标记，不会报名或发送提醒。'}</p>
              </>
            )}
          </div>
        )}
      </section>
      <h3>{report ? '数据来源' : '可以用上的作品'}</h3>
      <Source id={report ? 'demo:walk' : 'demo:report'} dispatch={dispatch} />
    </>
  )
}

function Paths({ scene, dispatch }: SceneProps) {
  const { route, checked } = scene
  const choice = paths[route]
  const tasks: [Task, string][] = [
    ['notes', '核对当晚的原始观察记录'], ['chart', '整理对比图和个人分工'], [route, choice.task],
  ]
  return (
    <>
      <div role="group" aria-label="选择路线" className="sample-paths">
        {(['research', 'internship'] as const).map((key) => (
          <Button key={key} aria-pressed={route === key} onClick={() => dispatch({ type: 'route', route: key })}>
            {paths[key].label}
          </Button>
        ))}
      </div>
      <h3>面试前的准备</h3>
      {tasks.map(([task, label]) => (
        <button key={task} className="control sample-task" aria-pressed={checked.includes(task)}
          onClick={() => dispatch({ type: 'check', task })}>
          {checked.includes(task) ? <CircleCheck /> : <Circle />}
          <span>{label}</span>
          {task !== route && <small>两条路线共用</small>}
        </button>
      ))}
      <h3>示例简历 · {choice.label}</h3>
      <blockquote>{choice.text}</blockquote>
      <div className="sample-sources">
        <Source id="demo:walk" dispatch={dispatch} />
        <Source id="demo:report" dispatch={dispatch} />
      </div>
    </>
  )
}

export function FourYears({ onRecord }: { onRecord: () => void }) {
  const [{ scene, past, future }, dispatch] = useReducer(advance, start)
  const { chapter } = scene
  const item = chapters[chapter]
  const index = years.indexOf(chapter)
  const next = years[index + 1]
  const heading = useRef<HTMLHeadingElement>(null)

  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true })
    if (heading.current?.parentElement) heading.current.parentElement.scrollTop = 0
  }, [chapter])

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.isComposing || event.keyCode === 229) return
      const mod = event.metaKey || event.ctrlKey
      const undo = (event.altKey && event.key === 'ArrowLeft') || event.key === 'Backspace'
      const redo = event.altKey && event.key === 'ArrowRight'
      if (undo || redo || (mod && event.key.toLowerCase() === 'z')) {
        event.preventDefault()
        dispatch({ type: redo || (mod && event.shiftKey) ? 'redo' : 'undo' })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const props = { scene, dispatch }
  return (
    <div className="journey">
      <nav aria-label="切换学年" className="journey-years">
        <h2>我的大学四年</h2>
        {years.map((id) => (
          <button className="control" key={id} aria-current={id === chapter ? 'step' : undefined}
            onClick={() => dispatch({ type: 'go', chapter: id })}>
            <strong>{chapters[id].year}</strong>
            <time dateTime={chapters[id].date.slice(0, 4)} aria-hidden="true">{chapters[id].date.slice(0, 4)}</time>
            <span>{chapters[id].name}</span>
          </button>
        ))}
        <p>虚构故事，可自由切换学年。</p>
      </nav>
      <main className="pane reader">
        <header className="workspace-header">
          <IconButton label="撤销" disabled={!past.length} onClick={() => dispatch({ type: 'undo' })}><Undo2 /></IconButton>
          <IconButton label="重做" disabled={!future.length} onClick={() => dispatch({ type: 'redo' })}><Redo2 /></IconButton>
          <strong>{item.feature} · 预览</strong>
          <Button className="ml-auto" onClick={() => dispatch({ type: 'reset' })}><RotateCcw />重置</Button>
        </header>
        <article className="workspace-scroll chapter" key={chapter}>
          <time dateTime={item.date}><span>{item.year}</span>{sampleDate(item.date).toLocaleDateString('zh-CN', {
            year: 'numeric', month: 'long', day: 'numeric',
          })}</time>
          <h1 tabIndex={-1} ref={heading}>{item.title}</h1>
          <p>{item.intro}</p>
          {chapter === 'demo:walk' ? <FieldNotes /> : chapter === 'demo:paths' ?
            <Paths {...props} /> : <Artifact {...props} />}
          <footer>
            {next ? (
              <Button className="solid" onClick={() => dispatch({ type: 'go', chapter: next })}>
                {chapters[next].year} · {chapters[next].name}<ArrowRight />
              </Button>
            ) : (
              <Button className="solid" onClick={onRecord}><SquarePen />记录我的第一件事</Button>
            )}
          </footer>
        </article>
      </main>
      <aside className="pane inspector" aria-label="示例资料">
        <div className="context-pane">
          <Calendar {...props} />
          {index > 0 && (
            <section className="context-block">
              <header><strong>回看原始材料</strong></header>
              {years.slice(0, index).map((id) => <Source key={id} id={id} dispatch={dispatch} />)}
            </section>
          )}
        </div>
      </aside>
    </div>
  )
}
