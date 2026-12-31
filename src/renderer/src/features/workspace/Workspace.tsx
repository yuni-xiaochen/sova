import {
  ArrowUpRight, Check, ChevronRight, FileText,
  Plus, Search, X,
} from 'lucide-react'
import { Fragment, useDeferredValue, useLayoutEffect, useMemo, useRef } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { openSpace, selectDocument } from '../library/actions.ts'
import { Timeline } from '../timeline/Timeline.tsx'
import { SpacePage } from '../spaces/SpacePage.tsx'
import { useShell } from '../shell/store.ts'
import { useToday } from './ContextPane.tsx'
import { areaIcons } from './WorkspaceNav.tsx'
import {
  areaKeys, areas, isComplete, titles, type Area, type Editor, type Entry,
} from './entries.ts'
import { EntryRow } from './EntryRow.tsx'
import { Sketch } from './Sketch.tsx'
import { Today } from './Today.tsx'
import type { useEntries } from './useEntries.ts'

const prompts: Record<Area, [string, string, string]> = {
  course: ['课程复盘', '梳理重点和仍有疑问的概念', '今天学会了什么\n\n还有哪些疑问\n\n下一步\n'],
  research: ['研究进展', '记下实验结果与下一步思路', '研究问题\n\n方法与结果\n\n下一步验证\n'],
  exam: ['备考笔记', '分析错题和薄弱环节', '本次练习\n\n易错点\n\n复习计划\n'],
  career: ['面试复盘', '记录岗位要求、提问和反馈', '岗位与方向\n\n问题与回答\n\n下次如何改进\n'],
  interest: ['实践经历', '整理社团、竞赛与志愿活动的收获', '活动与角色\n\n我的贡献\n\n成果和收获\n'],
}

function edit(editor: Editor) {
  if (editor.kind === 'journal') useShell.getState().quickRecord(editor)
  else useShell.setState({ editor })
}

const pageSize = 20

function List({ entries, empty, art, grouped }: {
  entries: Entry[]
  empty: string
  grouped?: boolean
  art?: 'plane' | 'book' | 'sunrise'
}) {
  const page = useShell((s) => s.listPage)
  function setPage(listPage: number) {
    useShell.setState({ listPage, scrollTop: 0 })
  }
  const last = Math.max(0, Math.ceil(entries.length / pageSize) - 1)
  const index = Math.min(page, last)
  if (!entries.length) return (
    <p className={art ? 'collection-empty' : 'workspace-quiet'}>
      {art && <Sketch kind={art} />}{empty}
    </p>
  )
  const ordered = grouped ? [...entries.filter((entry) => entry.kind !== 'knowledge'),
    ...entries.filter((entry) => entry.kind === 'knowledge')] : entries
  const visible = ordered.slice(index * pageSize, (index + 1) * pageSize)
  return (
    <>
      {visible.map((entry, i) => (
        <Fragment key={entry.card.id}>
          {grouped && (i === 0 || (entry.kind === 'knowledge' && visible[i - 1].kind !== 'knowledge')) &&
            <h2 className="entry-group">{entry.kind === 'knowledge' ? '知识卡片' : '经历与目标'}</h2>}
          <EntryRow entry={entry} />
        </Fragment>
      ))}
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
  const projectId = useShell((s) => s.timelineFilter?.spaceId)
  return (
    <div className="template-list">
      {(area ? [area] : areaKeys).map((key) => {
        const Icon = areaIcons[key]
        const [title, hint, template] = prompts[key]
        return (
          <button key={key} className="control template-row" onClick={() =>
            edit({ kind: 'journal', area: key, template, projectId })
          }>
            <Icon /><strong>{title}</strong><span>{hint}</span><ArrowUpRight />
          </button>
        )
      })}
    </div>
  )
}

function Lookup({ entries }: { entries: Entry[] }) {
  const input = useShell((s) => s.query)
  const term = useDeferredValue(input.trim().toLowerCase())
  const docs = useShell((s) => s.documents)
  const spaces = useShell((s) => s.spaces)
  const found = useMemo(() => term ? spaces.filter((space) => space.name.toLowerCase().includes(term)) : [], [spaces, term])
  const matches = useMemo(() => {
    const exact: Entry[] = []
    const partial: Entry[] = []
    for (const entry of entries) {
      const { card, area } = entry
      const title = card.title.toLowerCase()
      if (title === term) exact.push(entry)
      else if (title.includes(term) || card.body?.toLowerCase().includes(term) ||
        card.event?.day.includes(term) || (area && areas[area].includes(term)) ||
        card.tags?.some((tag) => !tag.startsWith('sova:') && tag.toLowerCase().includes(term))) partial.push(entry)
    }
    const cards = exact.concat(partial)
    const files = docs.filter((doc) => doc.title.toLowerCase().includes(term))
    return { cards, files }
  }, [term, entries, docs])
  return (
    <>
      <label className="workspace-search">
        <Search />
        <input autoFocus type="search" aria-label="搜索工作区" placeholder="搜索空间、目标、记录、知识卡片和文档标题"
          value={input} onChange={(event) => useShell.setState({ query: event.target.value, listPage: 0, scrollTop: 0 })} />
      </label>
      {found.length > 0 && <>
        <h2>空间</h2>
        {found.slice(0, 10).map((space) => {
          const Icon = areaIcons[space.category] ?? FileText
          return <Button key={space.id} className="lookup-file" onClick={() => openSpace(space.id)}>
            <Icon /><span className="truncate">{space.name}</span>
          </Button>
        })}
        {found.length > 10 && <p className="workspace-quiet">显示前 10 个空间，请输入更完整的名称。</p>}
      </>}
      <h2>资料</h2>
      {matches.files.slice(0, 10).map((doc) => (
        <Button key={doc.id} className="lookup-file" onClick={() => selectDocument(doc.id)}>
          <FileText /><span className="truncate">{doc.title}</span>
        </Button>
      ))}
      {!matches.files.length && <p className="workspace-quiet">没有匹配的资料</p>}
      {matches.files.length > 10 && <p className="workspace-quiet">显示前 10 份资料，输入更完整的标题可缩小范围。</p>}
      <List grouped key={term} entries={matches.cards} empty="没有匹配的内容" />
    </>
  )
}

export function Workspace({ data }: { data: ReturnType<typeof useEntries> }) {
  const { failed, loading } = data
  const view = useShell((s) => s.view)
  const today = useToday()
  const area = useShell((s) => s.area)
  const day = useShell((s) => s.day)
  const scroller = useRef<HTMLElement>(null)
  const page = useShell((s) => s.listPage)
  useLayoutEffect(() => {
    if (scroller.current && !loading && !failed) scroller.current.scrollTop = useShell.getState().scrollTop
  }, [loading, failed, page])
  if (view === 'journal' && !day) return <Timeline templates={<Templates area={area} />} />
  return (
    <section className="workspace-scroll" ref={scroller}
      onScroll={(event) => useShell.setState({ scrollTop: event.currentTarget.scrollTop })}>
      {view === 'space' || view === 'spaces' ? <SpacePage data={data} /> :
        view === 'today' ? <Today data={data} date={today} /> : <Collection data={data} today={today} />}
    </section>
  )
}

function Collection({ data, today }: { data: ReturnType<typeof useEntries>; today: Date }) {
  const { entries, failed, loading, retry } = data
  const view = useShell((s) => s.view)
  const area = useShell((s) => s.area)
  const day = useShell((s) => s.day)
  const navigate = useShell((s) => s.navigate)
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
      <div className="workspace-page">
        <header className="page-heading">
          <div>
            <h1>{day ? '当天内容' : area && overview ? areas[area] : titles[view]}</h1>
            {overview && <p>{date}</p>}
          </div>
          {view !== 'search' && (
            <Button className="solid" onClick={() => edit({ kind, area, day })}>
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
            {day ? (
              <List grouped entries={entries} art="sunrise" empty="这一天还没有记录" />
            ) : kind === 'goal' ? (
              <>
                <div className="goal-filters">
                  <Button aria-pressed={!finished} onClick={() => navigate('goals', area)}>进行中 {active.length}</Button>
                  <Button aria-pressed={finished} onClick={() => navigate('completed', area)}>已完成 {goals.length - active.length}</Button>
                </div>
                <List key={String(finished)} art="plane" entries={finished ? goals.filter(({ card }) => isComplete(card)) : active}
                  empty={finished ? '还没有已完成的目标' : '没有进行中的目标'} />
              </>
            ) : (
              <List art="book" entries={entries.filter((entry) => entry.kind === 'knowledge')}
                empty="新建卡片，或在阅读资料时选中文字保存到这里。" />
            )}
          </>
        )}
      </div>
  )
}
