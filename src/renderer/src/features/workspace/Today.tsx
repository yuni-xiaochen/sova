import { ArrowRight, ArrowUpRight, BookOpen, ChevronRight, History, Plus, RefreshCw, Route, SquarePen } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { loadLibrary, selectDocument } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { Campus } from './Campus.tsx'
import { EntryRow } from './EntryRow.tsx'
import { Sketch } from './Sketch.tsx'
import { localDay } from './entries.ts'
import { todaySummary } from './todaySummary.ts'
import type { useEntries } from './useEntries.ts'

const questions = [
  [
    ['camera', '校园生活', '今天哪一刻，你想在毕业时再想起？'],
    ['compass', '兴趣探索', '这学期，有什么一直想试的事？'],
    ['conversation', '团队合作', '最近一次合作，你负责了哪一部分？'],
  ],
  [
    ['sunrise', '日常片段', '今天有什么意料之外的小收获？'],
    ['plane', '未来方向', '如果能跟着一个人工作一天，你会选谁？'],
    ['book', '学习心得', '最近弄懂的一个问题，你会怎么讲给朋友听？'],
  ],
] as const

function Inspirations() {
  const [index, setIndex] = useState(0)
  return (
    <section className="today-section inspirations">
      <header>
        <h2>记录灵感</h2>
        <Button onClick={() => setIndex((index + 1) % questions.length)}><RefreshCw />换一组</Button>
      </header>
      {questions[index].map(([art, label, question]) => (
        <button className="control prompt-line" key={label}
          onClick={() => useShell.getState().quickRecord({ template: question + '\n\n' })}>
          <Sketch kind={art} /><strong>{label}</strong><span>{question}</span><ArrowUpRight />
        </button>
      ))}
    </section>
  )
}

export function Today({ data, date }: { data: ReturnType<typeof useEntries>; date: Date }) {
  const status = useShell((s) => s.status)
  const documents = useShell((s) => s.documents)
  const selected = useShell((s) => s.documentId)
  const navigate = useShell((s) => s.navigate)
  const day = localDay(date)
  const summary = useMemo(() => todaySummary(data.entries, documents, day, selected),
    [data.entries, documents, day, selected])
  const { goals, doc, previous, notes } = summary
  const { goalCount, noteCount } = data.home ?? summary
  const memory = data.home?.memory
  const empty = status === 'ready' && !data.loading && !data.failed && summary.empty && !data.home?.hasCards
  const waiting = status === 'loading' || data.loading
  return (
    <div className="workspace-page today-page">
      <header className="today-masthead">
        <Campus />
        <div>
          <time dateTime={day}>
            {date.getFullYear()} 年 {date.getMonth() + 1} 月 {date.getDate()} 日
            <span>{date.toLocaleDateString('zh-CN', { weekday: 'long' })}</span>
          </time>
          <h1>今天</h1>
          <div className="today-actions">
            <Button id="today-record" className="solid" onClick={() => useShell.getState().quickRecord()}>
              <SquarePen />记一件事
            </Button>
            {empty && <Button className="preview-start" onClick={() => useShell.setState({ previewOpen: true })}>
              <Route />体验四年
            </Button>}
          </div>
        </div>
      </header>
      {data.failed && (
        <p role="alert">无法读取目标和记录。<Button onClick={data.retry}>重试记录</Button></p>
      )}
      {status === 'error' && (
        <p role="alert">无法读取资料。<Button onClick={() => void loadLibrary()}>重试资料</Button></p>
      )}
      {waiting ? (
        <div className="library-loading" role="status" aria-label="正在加载今天的内容">
          <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
        </div>
      ) : empty ? <Inspirations /> : (
        <>
          {!data.failed && (
            <section className="today-section">
              <header>
                <h2>当前目标{goalCount > 0 && <span>{goalCount}</span>}</h2>
                <Button onClick={() => navigate('goals')}>所有目标<ChevronRight /></Button>
              </header>
              {goals.map((entry) => <EntryRow entry={entry} today key={entry.card.id} />)}
              {!goalCount && <Button className="add-goal" onClick={() => useShell.setState({ editor: { kind: 'goal' } })}>
                <Plus />添加目标
              </Button>}
            </section>
          )}
          {status === 'ready' && (doc || (previous && previous.card.id !== memory?.id && !data.failed)) && (
            <section className="today-section">
              <header><h2>继续上次工作</h2></header>
              {doc ? (
                <button className="control resume-file" onClick={() => selectDocument(doc.id)} title={doc.title}>
                  <BookOpen />
                  <strong className="truncate">{doc.title}</strong>
                  <span>第 {doc.lastReadPage} / {doc.pageCount} 页</span>
                  <ArrowRight />
                  <progress aria-hidden="true" value={doc.lastReadPage} max={doc.pageCount} />
                </button>
              ) : previous && <EntryRow entry={previous} />}
            </section>
          )}
          {!data.failed && (
            <section className="today-section">
              <header>
                <h2>今天的记录{noteCount > 0 && <span>{noteCount}</span>}</h2>
                <Button onClick={() => navigate('journal', undefined, day)}>查看当天<ChevronRight /></Button>
              </header>
              {notes.map((entry) => <EntryRow entry={entry} key={entry.card.id} today />)}
              {!noteCount && <p className="workspace-quiet">今天的成长记录和知识卡片会留在这里。</p>}
            </section>
          )}
          {!data.failed && memory && (
            <section className="today-section">
              <header><h2>往年今天</h2></header>
              <Button className="lookup-file memory-link" onClick={() => {
                navigate('journal', undefined, memory.day)
                useShell.setState({ focusedId: memory.id, inspectorCollapsed: false })
              }}>
                <History /><span className="truncate">{memory.title}</span>
                <time dateTime={memory.day}>{memory.day.slice(0, 4)} 年</time><ChevronRight />
              </Button>
            </section>
          )}
        </>
      )}
    </div>
  )
}
