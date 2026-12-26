import {
  ArrowUpRight, Check, ChevronRight, Circle, CircleCheck, FileText, Layers,
  NotebookText, Plus, Search, X,
} from 'lucide-react'
import { Fragment, useDeferredValue, useMemo, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { selectDocument } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { useToday } from './ContextPane.tsx'
import { areaIcons } from './WorkspaceNav.tsx'
import {
  areaKeys, areas, isComplete, titles, toggleStatus, type Area, type Editor, type Entry,
} from './entries.ts'
import type { useEntries } from './useEntries.ts'

const prompts: Record<Area, [string, string, string]> = {
  course: ['课程复盘', '梳理重点和仍有疑问的概念', '今天学会了什么\n\n还有哪些疑问\n\n下一步\n'],
  research: ['研究进展', '记下实验结果与下一步思路', '研究问题\n\n方法与结果\n\n下一步验证\n'],
  exam: ['备考笔记', '分析错题和薄弱环节', '本次练习\n\n易错点\n\n复习计划\n'],
  career: ['面试复盘', '记录岗位要求、提问和反馈', '岗位与方向\n\n问题与回答\n\n下次如何改进\n'],
  interest: ['实践经历', '整理社团、竞赛与志愿活动的收获', '活动与角色\n\n我的贡献\n\n成果和收获\n'],
}

function edit(editor: Editor) {
  useShell.setState({ editor })
}

function EntryRow({ entry }: { entry: Entry }) {
  const { card, area, kind, day } = entry
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const completed = isComplete(card)
  async function toggle() {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const result = await window.sova.invoke('cards.update', {
        cardId: card.id, tags: toggleStatus(card),
      })
      if (!result.ok) throw new Error()
      useShell.getState().bumpCardsVersion()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const Icon = kind === 'knowledge' ? Layers : NotebookText
  return (
    <div className="entry-row" data-complete={completed}>
      {kind === 'goal' ? (
        <button className="control icon-button" disabled={busy} aria-pressed={completed}
          aria-label={(completed ? '重新开启 ' : '完成 ') + card.title}
          onClick={() => void toggle()}>
          {completed ? <CircleCheck /> : <Circle />}
        </button>
      ) : <Icon />}
      <button className="control entry-open" onClick={() => edit(entry)} title={card.title}>
        <span className="truncate">{card.title}</span>
        {area && <small>{areas[area]}</small>}
        {kind !== 'goal' && day && (
          <time dateTime={day} title={day}>
            {(day.startsWith(String(new Date().getFullYear())) ? day.slice(5) : day).replaceAll('-', '/')}
          </time>
        )}
      </button>
      {failed && <span role="alert">更新失败，请重试</span>}
    </div>
  )
}

const pageSize = 20

function List({ entries, empty, byMonth }: { entries: Entry[]; empty: string; byMonth?: boolean }) {
  const [page, setPage] = useState(0)
  const last = Math.max(0, Math.ceil(entries.length / pageSize) - 1)
  const index = Math.min(page, last)
  if (!entries.length) return <p className="workspace-quiet">{empty}</p>
  const visible = entries.slice(index * pageSize, (index + 1) * pageSize)
  return (
    <>
      {visible.map((entry, i) => {
        const month = entry.day.slice(0, 7)
        return (
          <Fragment key={entry.card.id}>
            {byMonth && month && month !== visible[i - 1]?.day.slice(0, 7) && (
              <h2 className="journal-month">{month.slice(0, 4)} 年 {Number(month.slice(5))} 月</h2>
            )}
            <EntryRow entry={entry} />
          </Fragment>
        )
      })}
      {last > 0 && (
        <div className="entry-pages">
          <Button disabled={!index} onClick={() => setPage(index - 1)}>上一页</Button>
          {index + 1} / {last + 1}
          <Button disabled={index === last} onClick={() => setPage(index + 1)}>下一页</Button>
        </div>
      )}
    </>
  )
}

function Templates({ area }: { area?: Area }) {
  return (
    <div className="template-list">
      {(area ? [area] : areaKeys).map((key) => {
        const Icon = areaIcons[key]
        const [title, hint, template] = prompts[key]
        return (
          <button key={key} className="control template-row" onClick={() =>
            edit({ kind: 'journal', area: key, template })
          }>
            <Icon /><strong>{title}</strong><span>{hint}</span><ArrowUpRight />
          </button>
        )
      })}
    </div>
  )
}

function Lookup({ entries }: { entries: Entry[] }) {
  const [input, setInput] = useState('')
  const term = useDeferredValue(input.trim().toLowerCase())
  const docs = useShell((s) => s.documents)
  const matches = useMemo(() => {
    const cards = entries.filter(({ card, area }) =>
      [card.title, card.body, area ? areas[area] : '', ...(card.tags ?? []).filter((tag) => !tag.startsWith('sova:'))]
        .some((value) => value.toLowerCase().includes(term)),
    )
    const files = docs.filter((doc) => doc.title.toLowerCase().includes(term))
    return { cards, files }
  }, [term, entries, docs])
  return (
    <>
      <label className="workspace-search">
        <Search />
        <input autoFocus type="search" aria-label="搜索工作区" placeholder="搜索目标、记录、知识卡片和文档标题"
          value={input} onChange={(event) => setInput(event.target.value)} />
      </label>
      <h2>资料</h2>
      {matches.files.slice(0, 10).map((doc) => (
        <Button key={doc.id} className="lookup-file" onClick={() => selectDocument(doc.id)}>
          <FileText /><span className="truncate">{doc.title}</span>
        </Button>
      ))}
      {!matches.files.length && <p className="workspace-quiet">没有匹配的资料</p>}
      {matches.files.length > 10 && <p className="workspace-quiet">显示前 10 份资料，输入更完整的标题可缩小范围。</p>}
      <h2>目标、记录与知识卡片</h2>
      <List key={term} entries={matches.cards} empty="没有匹配的内容" />
    </>
  )
}

export function Workspace({ data }: { data: ReturnType<typeof useEntries> }) {
  const { entries, failed, loading, retry } = data
  const view = useShell((s) => s.view)
  const area = useShell((s) => s.area)
  const day = useShell((s) => s.day)
  const navigate = useShell((s) => s.navigate)
  const today = useToday()
  const finished = view === 'completed'
  const overview = view === 'overview'
  const goals = entries.filter((entry) => entry.kind === 'goal')
  const active = goals.filter(({ card }) => !isComplete(card))
  const records = entries.filter((entry) => entry.kind === 'journal')
  const date = today.toLocaleDateString('zh-CN', {
    year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
  })
  const kind = view === 'goals' || finished ? 'goal' : view === 'knowledge' ? 'knowledge' : 'journal'
  return (
    <section className="workspace-scroll">
      <div className="workspace-page">
        <header className="page-heading">
          <div>
            <h1>{day ? '当天内容' : area && overview ? areas[area] : titles[view]}</h1>
            {overview && <p>{date}</p>}
          </div>
          {view !== 'search' && (
            <Button className="solid" onClick={() => edit({ kind, area })}>
              <Plus />{kind === 'goal' ? '添加目标' : kind === 'knowledge' ? '新建卡片' : '写记录'}
            </Button>
          )}
        </header>
        {loading ? (
          <div className="library-loading" aria-label="正在加载工作台">
            <div className="skeleton" /><div className="skeleton" /><div className="skeleton" />
          </div>
        ) : failed ? (
          <p role="alert">无法读取记录。<Button onClick={retry}>重试</Button></p>
        ) : overview ? (
          <>
            <section className="home-section">
              <header>
                <h2>当前目标</h2>
                {goals.length > 0 && (
                  <Button onClick={() => navigate('completed', area)}>
                    已完成 {goals.length - active.length} / {goals.length}<ChevronRight />
                  </Button>
                )}
              </header>
              {active.slice(0, 5).map((entry) => <EntryRow key={entry.card.id} entry={entry} />)}
              {active.length > 5 && (
                <Button onClick={() => navigate('goals', area)}>查看其余 {active.length - 5} 项</Button>
              )}
              {goals.length > 0 && !active.length && (
                <p className="workspace-quiet"><Check />全部目标已完成</p>
              )}
              <Button className="add-goal" onClick={() => edit({ kind: 'goal', area })}>
                <Plus />添加目标
              </Button>
            </section>
            <section className="home-section">
              <header>
                <h2>{records.length ? '最近记录' : '从模板开始'}</h2>
                {records.length > 0 && (
                  <Button onClick={() => navigate('journal', area)}>查看全部<ChevronRight /></Button>
                )}
              </header>
              {records.length ? records.slice(0, 6).map((entry) => (
                <EntryRow key={entry.card.id} entry={entry} />
              )) : <Templates area={area} />}
            </section>
          </>
        ) : view === 'search' ? <Lookup entries={entries} /> : (
          <>
            {area && <Button className="filter-chip" onClick={() => navigate(view, undefined, day)}>
              {areas[area]}<X />
            </Button>}
            {day && <Button className="filter-chip" onClick={() => navigate(view, area)}>{day}<X /></Button>}
            {kind === 'goal' ? (
              <>
                <div className="goal-filters">
                  <Button aria-pressed={!finished} onClick={() => navigate('goals', area)}>进行中 {active.length}</Button>
                  <Button aria-pressed={finished} onClick={() => navigate('completed', area)}>已完成 {goals.length - active.length}</Button>
                </div>
                <List key={String(finished)} entries={finished ? goals.filter(({ card }) => isComplete(card)) : active}
                  empty={finished ? '还没有已完成的目标' : '没有进行中的目标'} />
              </>
            ) : (
              <List byMonth={view === 'journal' && !day}
                entries={day ? entries.filter((entry) => entry.day === day)
                  : view === 'knowledge' ? entries.filter((entry) => entry.kind === 'knowledge') : records}
                empty={day ? '当天没有创建记录或目标' : view === 'knowledge'
                  ? '新建卡片，或在阅读资料时选中文字保存到这里。' : '还没有记录'} />
            )}
            {view === 'journal' && !day && (
              <section className="home-section"><h2>记录模板</h2><Templates area={area} /></section>
            )}
          </>
        )}
      </div>
    </section>
  )
}
