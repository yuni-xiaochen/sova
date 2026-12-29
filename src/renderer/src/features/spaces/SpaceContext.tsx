import { ArrowUpRight, BookOpen, CalendarDays, FileText, FolderOpen } from 'lucide-react'
import { Button } from '../../components/ui/Button.tsx'
import { openSpace, selectDocument } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { type Entry, localDay } from '../workspace/entries.ts'
import { useToday } from '../workspace/ContextPane.tsx'
import { Assign, useSpaceList } from './SpaceControls.tsx'
import { useOrganizer } from './organizer.ts'

export function SpaceContext({ entries }: { entries: Entry[] }) {
  const spaces = useShell((s) => s.spaces)
  const project = useShell((s) => s.spaces.find((item) => item.id === s.projectId))
  const docs = useShell((s) => s.documents)
  const focusedId = useShell((s) => s.focusedId)
  const ready = useOrganizer((s) => s.status === 'ready')
  const { selected, assigned, recent } = useSpaceList()
  const today = localDay(useToday())
  const doc = project && docs.find((d) => d.id === focusedId && d.spaceId === project.id)
  const entry = project && entries.find((e) => e.card.id === focusedId)
  if (!spaces.length) return null

  if (!project) {
    const unassigned = spaces.filter((space) => !assigned.has(space.id))
    return <div className="context-pane space-context">
      <section className="context-block">
        <header><strong>学期</strong><CalendarDays /></header>
        {selected ? <>
          <h3>{selected.name}</h3>
          <p>{selected.startsOn} 至 {selected.endsOn}</p>
          <p>{today < selected.startsOn ? '尚未开始' : today > selected.endsOn ? '已结束' : '进行中'}</p>
        </> : <p>学期由你设置，课程、社团和项目都可以跨学期保留。</p>}
        <Button className="context-add" disabled={!ready} onClick={() => useOrganizer.setState({ dialog: 'terms' })}>
          管理学期<ArrowUpRight />
        </Button>
      </section>
      {ready && unassigned.length > 0 && <section className="context-block">
        <header><strong>未归档</strong><span>{unassigned.length}</span></header>
        {unassigned.slice(0, 4).map((space) =>
          <Button key={space.id} className="recent-doc" title={space.name} onClick={() => openSpace(space.id)}>
            <FolderOpen /><span className="truncate">{space.name}</span>
          </Button>)}
      </section>}
    </div>
  }
  return <div className="context-pane space-context">
    {doc ? <section className="context-block">
      <header><strong>资料详情</strong><FileText /></header>
      <h3>{doc.title}</h3>
      <p>PDF · 共 {doc.pageCount} 页</p>
      <p>阅读至第 {doc.lastReadPage} 页</p>
      <progress aria-label="阅读进度" value={doc.lastReadPage} max={doc.pageCount} />
      <Button className="context-add" onClick={() => selectDocument(doc.id)}><BookOpen />继续阅读</Button>
    </section> : entry ? <section className="context-block focus-detail">
      <header><strong>所选内容</strong><time>{entry.day}</time></header>
      <h3>{entry.card.title}</h3>
      {entry.card.body && <p>{entry.card.body}</p>}
    </section> : <section className="context-block">
      <header><strong>空间信息</strong><FolderOpen /></header>
      <h3>{project.name}</h3>
      <p>创建于 {localDay(new Date(project.createdAt))}</p>
      <Assign space={project} label="管理学期归属" />
    </section>}
    {recent.some((s) => s.id !== project.id) && <section className="context-block">
      <header><strong>其他最近空间</strong></header>
      {recent.filter((s) => s.id !== project.id).slice(0, 4).map((space) =>
        <Button key={space.id} className="recent-doc" title={space.name} onClick={() => openSpace(space.id)}>
          <FolderOpen /><span className="truncate">{space.name}</span>
        </Button>)}
    </section>}
  </div>
}
