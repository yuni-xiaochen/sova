import { CalendarDays, ChevronDown, Clock3, Settings2, Star } from 'lucide-react'
import { useMemo } from 'react'
import type { CourseSpace } from '../../../../shared/document.ts'
import { Button } from '../../components/ui/Button.tsx'
import { openSpace } from '../library/actions.ts'
import { useShell } from '../shell/store.ts'
import { useToday } from '../workspace/ContextPane.tsx'
import { localDay } from '../workspace/entries.ts'
import { organize, organizeList, termLabel, useOrganizer } from './organizer.ts'

export function useSpaceList() {
  const data = useOrganizer((s) => s.data)
  const spaces = useShell((s) => s.spaces)
  const day = localDay(useToday())
  return useMemo(() => organizeList(spaces, data, day), [spaces, data, day])
}

export function SemesterPicker({ compact = false }: { compact?: boolean }) {
  const { semesters, selection } = useOrganizer((s) => s.data)
  const busy = useOrganizer((s) => s.pending > 0 || s.status !== 'ready')
  const { suggested } = useSpaceList()
  return (
    <div className="term-controls">
      <label className="term-select">
        <CalendarDays />
        <select aria-label={compact ? '侧栏学期' : '当前学期'} disabled={busy}
          value={typeof selection === 'string' ? selection : selection.semesterId}
          onChange={(event) => {
            const id = event.target.value
            if (useShell.getState().view === 'spaces') useShell.setState({ listPage: 0, scrollTop: 0 })
            void organize({ action: 'select', selection: id === 'auto' || id === 'all' || id === 'unassigned'
              ? id : { semesterId: id } })
          }}>
          <option value="auto">{suggested ? '当前 · ' + suggested.name : '自动 · 全部空间'}</option>
          <option value="all">全部学期</option>
          <option value="unassigned">未归档</option>
          {semesters.map((s) => <option key={s.id} value={s.id}>{termLabel(s)}</option>)}
        </select>
        <ChevronDown />
      </label>
      <Button className="icon-button" disabled={busy} aria-label={compact ? '侧栏管理学期' : '管理学期'}
        title="管理学期" onClick={() => useOrganizer.setState({ dialog: 'terms' })}><Settings2 /></Button>
    </div>
  )
}

export function SpaceShortcuts({ list }: { list: ReturnType<typeof useSpaceList> }) {
  const project = useShell((s) => s.view === 'space')
  const busy = useOrganizer((s) => s.pending > 0)
  const selection = useOrganizer((s) => s.data.selection)
  return (
    <div className="space-shortcuts">
      {project && <SemesterPicker compact />}
      {list.favorites.length > 0 && <>
        <h3>收藏</h3>
        {list.favorites.map((space) => <Button key={space.id} className="row"
          onClick={() => openSpace(space.id)} title={space.name}>
          <Star /><span className="truncate">{space.name}</span>
        </Button>)}
      </>}
      {list.recent.length > 0 && <>
        <h3>最近访问<Button disabled={busy} aria-label="清空最近访问"
          onClick={() => void organize({ action: 'clearRecent' })}>清空</Button></h3>
        {list.recent.slice(0, 4).map((space) => <Button key={space.id} className="row"
          onClick={() => openSpace(space.id)} title={space.name}>
          <Clock3 /><span className="truncate">{space.name}</span>
        </Button>)}
      </>}
      <h3><span className="truncate">{list.selected?.name ?? (selection === 'unassigned' ? '未归档' : '全部空间')}</span></h3>
    </div>
  )
}

export function Favorite({ space }: { space: CourseSpace }) {
  const value = useOrganizer((s) => s.data.favorites.includes(space.id))
  const busy = useOrganizer((s) => s.pending > 0 || s.status !== 'ready')
  const label = (value ? '取消收藏 ' : '收藏 ') + space.name
  return <Button className="favorite icon-button" title={label} disabled={busy} aria-label={label}
    aria-pressed={value} onClick={() => void organize({ action: 'favorite', spaceId: space.id, value: !value })}>
    <Star fill={value ? 'currentColor' : 'none'} />
  </Button>
}

export function Assign({ space, label }: { space: CourseSpace; label?: string }) {
  const disabled = useOrganizer((s) => s.pending > 0 || s.status !== 'ready')
  return <Button className="assign-button" disabled={disabled} aria-label={'设置学期 ' + space.name}
    title={label || '设置学期'} onClick={() => useOrganizer.setState({ dialog: { spaceId: space.id } })}>
    <CalendarDays /><span className="truncate">{label || '设置学期'}</span>
  </Button>
}
