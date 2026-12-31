import { ArrowRight, BookOpen, ChevronRight, FileText, Info, Plus, Upload } from 'lucide-react'
import { useMemo } from 'react'
import type { CourseSpace, StudyDocument } from '../../../../shared/document.ts'
import { Button } from '../../components/ui/Button.tsx'
import { importPdf, loadLibrary, openSpace, selectDocument } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { EntryRow } from '../workspace/EntryRow.tsx'
import { Sketch } from '../workspace/Sketch.tsx'
import { areaIcons } from '../workspace/WorkspaceNav.tsx'
import { areas, isComplete } from '../workspace/entries.ts'
import type { useEntries } from '../workspace/useEntries.ts'
import { Assign, Favorite, SemesterPicker, useSpaceList } from './SpaceControls.tsx'
import { Desk } from './Desk.tsx'
import { organize, termLabel, useOrganizer } from './organizer.ts'

type Data = ReturnType<typeof useEntries>
const size = 20

function Pages({ count }: { count: number }) {
  const page = useShell((s) => s.listPage)
  const last = Math.max(0, Math.ceil(count / size) - 1)
  if (!last) return null
  const current = Math.min(page, last)
  const move = (listPage: number) => useShell.setState({ listPage, scrollTop: 0 })
  return <div className="entry-pages">
    <Button disabled={!current} onClick={() => move(current - 1)}>上一页</Button>
    {current + 1} / {last + 1}
    <Button disabled={current === last} onClick={() => move(current + 1)}>下一页</Button>
  </div>
}

function pageOf<T>(items: T[], page: number, overview = false) {
  if (overview) return items.slice(0, 4)
  const offset = Math.min(page, Math.max(0, Math.ceil(items.length / size) - 1)) * size
  return items.slice(offset, offset + size)
}

function Directory({ data }: { data: Data }) {
  const { visible, assigned, selected } = useSpaceList()
  const { semesters, selection } = useOrganizer((s) => s.data)
  const spaces = useShell((s) => s.spaces)
  const creating = useShell((s) => s.spaceFormOpen)
  const docs = useShell((s) => s.documents)
  const page = useShell((s) => s.listPage)
  const counts = useMemo(() => {
    const totals = new Map<string, number>()
    for (const doc of docs) totals.set(doc.spaceId, (totals.get(doc.spaceId) ?? 0) + 1)
    for (const { projectId } of data.entries) {
      if (projectId) totals.set(projectId, (totals.get(projectId) ?? 0) + 1)
    }
    return totals
  }, [docs, data.entries])

  return <>
    <header className="space-hero">
      <div>
        <h1>个人空间</h1>
        <p>{spaces.length ? '按学期整理课程、项目和生活。' : '从一门课、一个项目或一次兴趣探索开始。'}</p>
        <Button className="solid" disabled={creating} onClick={() => useShell.setState({ spaceFormOpen: true })}>
          <Plus />{spaces.length ? '创建空间' : '创建第一个空间'}
        </Button>
      </div>
      <Desk />
    </header>
    {spaces.length > 0 && <section className="space-list">
      <header>
        <h2>{selected?.name ?? (selection === 'unassigned' ? '未归档' : '全部空间')}<small>{visible.length}</small></h2>
        <SemesterPicker />
      </header>
      {!visible.length && <div className="space-quiet"><Sketch kind="folder" />
        <p>这里还没有空间</p>
        <Button onClick={() => void organize({ action: 'select', selection: 'all' })}>查看全部空间<ArrowRight /></Button>
      </div>}
      {pageOf(visible, page).map((space) => {
        const Icon = areaIcons[space.category] ?? BookOpen
        const terms = semesters.filter((s) => assigned.get(space.id)?.has(s.id))
        const label = terms.length > 1 ? '跨 ' + terms.length + ' 个学期' :
          terms[0]?.name ?? (space.semester ? '待确认 · ' + space.semester : '未归档')
        return (
          <div className="space-line" key={space.id}>
            <Button className="space-link" onClick={() => openSpace(space.id)} title={space.name}>
              <span className="space-symbol"><Icon /></span>
              <span><strong className="truncate">{space.name}</strong>
                <small>{areas[space.category]}{!data.loading && !data.failed && ' · ' + (counts.get(space.id) ?? 0) + ' 项内容'}</small>
              </span>
            </Button>
            <Assign space={space} label={label} />
            <Favorite space={space} />
          </div>
        )
      })}
      <Pages count={visible.length} />
    </section>}
  </>
}

function DocumentLine({ doc, resume = false }: { doc: StudyDocument; resume?: boolean }) {
  const selected = useShell((s) => s.focusedId === doc.id)
  return <div className="space-line" data-selected={selected}>
    {resume ? <button className="control resume-file" title={doc.title} onClick={() => selectDocument(doc.id)}>
      <BookOpen /><strong className="truncate">{doc.title}</strong><span>第 {doc.lastReadPage} / {doc.pageCount} 页</span>
      <ArrowRight /><progress aria-hidden="true" value={doc.lastReadPage} max={doc.pageCount} />
    </button> : <Button className="space-link" title={doc.title} onClick={() => selectDocument(doc.id)}>
      <FileText /><span className="truncate">{doc.title}</span>
      <small>{doc.lastReadPage} / {doc.pageCount} 页</small>
    </Button>}
    <Button className="icon-button" aria-label={'查看资料详情 ' + doc.title} title="查看资料详情"
      aria-pressed={selected} onClick={() => useShell.setState({
        focusedId: doc.id, inspectorCollapsed: false, assistantOpen: false,
      })}><Info /></Button>
  </div>
}

const tabs = { overview: '概览', documents: '资料', entries: '记录', goals: '目标' } as const
type Tab = keyof typeof tabs
function Project({ space, data }: { space: CourseSpace; data: Data }) {
  const { entries, failed, loading, retry } = data
  const tab = useShell((s) => s.spaceTab ?? 'overview')
  const page = useShell((s) => s.listPage)
  const importing = useShell((s) => s.importing)
  const documents = useShell((s) => s.documents)
  const { links, semesters, recent } = useOrganizer((s) => s.data)
  const docs = useMemo(() => documents.filter((doc) => doc.spaceId === space.id), [documents, space.id])
  const last = recent.find((item) => item.spaceId === space.id)?.documentId
  const resume = docs.find((item) => item.id === last)
  const terms = semesters.filter((s) => links.some((l) => l.semesterId === s.id && l.spaceId === space.id))
  const records = entries.filter((entry) => entry.kind !== 'goal')
  const goals = entries.filter((entry) => entry.kind === 'goal')
  const overview = tab === 'overview'
  const files = overview && resume ? docs.filter((d) => d.id !== resume.id) : docs
  const tasks = overview ? goals.filter((entry) => !isComplete(entry.card)) : goals
  const show = (spaceTab: Tab) => useShell.setState({ spaceTab, listPage: 0, scrollTop: 0, focusedId: undefined })
  const create = (kind: 'journal' | 'goal') => {
    if (kind === 'journal') useShell.getState().quickRecord()
    else useShell.setState({ editor: { kind, area: space.category, projectId: space.id } })
  }
  const Icon = areaIcons[space.category] ?? BookOpen
  const more = (name: Tab, count: number) => overview && count > 4 &&
    <Button onClick={() => show(name)}>全部 {count} 项<ChevronRight /></Button>
  return <>
    <header className="space-title">
      <div className="space-eyebrow"><Icon />{areas[space.category]}
        <Favorite space={space} />
      </div>
      <h1>{space.name}</h1>
      <div className="space-actions">
        <Assign space={space} label={terms.length === 1 ? termLabel(terms[0]) : terms.map((s) => s.name).join('、')} />
        <Button className="solid" onClick={() => create('journal')}><Plus />写记录</Button>
      </div>
      {space.semester && !terms.length && <p>原学期备注「{space.semester}」，请在设置学期中确认归属。</p>}
    </header>
    <nav className="space-tabs" aria-label="空间内容">
      {(Object.keys(tabs) as Tab[]).map((key) => (
        <Button key={key} aria-pressed={key === tab} onClick={() => show(key)}>{tabs[key]}</Button>
      ))}
    </nav>
    {(overview || tab === 'documents') && <section className="today-section">
      <header><h2>{overview && resume && docs.length === 1 ? '继续上次阅读' : <>空间资料<span>{docs.length}</span></>}</h2>
        {more('documents', docs.length)}
        <Button disabled={importing} onClick={() => void importPdf(space.id)}>
          <Upload />{importing ? '导入中…' : docs.length ? '导入 PDF' : '导入第一份 PDF'}
        </Button>
      </header>
      {overview && resume && <DocumentLine doc={resume} resume />}
      {pageOf(files, page, overview).map((doc) => <DocumentLine key={doc.id} doc={doc} />)}
      {!docs.length && <p className="space-tip">讲义、论文和项目报告都可以放在这里。</p>}
      {!overview && <Pages count={docs.length} />}
    </section>}
    {tab !== 'documents' && (loading ? <div className="skeleton" /> : failed ? (
      <p role="alert">记录加载失败。<Button onClick={retry}>重试</Button></p>
    ) : <>
      {(overview || tab === 'goals') && <section className="today-section">
        <header><h2>{overview ? '当前目标' : '全部目标'}<span>{tasks.length}</span></h2>
          {more('goals', tasks.length)}
          <Button onClick={() => create('goal')}><Plus />添加目标</Button>
        </header>
        {!tasks.length && <p className="space-tip">{goals.length ? '目标已全部完成。' : '还没有目标。'}</p>}
        {pageOf(tasks, page, overview).map((entry) => <EntryRow key={entry.card.id} entry={entry} />)}
        {!overview && <Pages count={tasks.length} />}
      </section>}
      {(overview || tab === 'entries') && <section className="today-section">
        <header><h2>{overview ? '最近记录' : '记录与知识卡片'}<span>{records.length}</span></h2>{more('entries', records.length)}</header>
        {pageOf(records, page, overview).map((entry) => <EntryRow key={entry.card.id} entry={entry} />)}
        {!records.length && <p className="space-tip">在这里写下新经历，或在编辑已有记录时选择这个空间。</p>}
        {!overview && <Pages count={records.length} />}
      </section>}
    </>)}
  </>
}

export function SpacePage({ data }: { data: Data }) {
  const project = useShell((s) => s.spaces.find((item) => item.id === s.projectId))
  const status = useShell((s) => s.status)
  const state = useOrganizer((s) => s.status)
  const error = useOrganizer((s) => s.error)
  return <div className="workspace-page spaces-page">
    {status === 'error' ? <p role="alert">空间加载失败。<Button onClick={() => void loadLibrary()}>重试</Button></p>
      : status === 'loading' || state === 'loading' ? (
        <div className="library-loading" aria-label="正在加载空间"><div className="skeleton" /><div className="skeleton" /></div>
      ) : <>
        {state === 'error' ? <p role="alert">学期和收藏暂时不可用。<Button onClick={() => void organize()}>重试</Button></p>
          : error && <p role="alert">{error}</p>}
        {project ? <Project space={project} data={data} /> : <Directory data={data} />}
      </>}
  </div>
}
