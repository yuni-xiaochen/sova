import { CalendarDays, ChevronDown, Flag, Folder, Plus, SlidersHorizontal, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import type { Navigation } from '../shell/navigation.ts'
import { useShell } from '../shell/store.ts'
import { termLabel, useOrganizer } from '../spaces/organizer.ts'
import { areaKeys, areas, type Area } from '../workspace/entries.ts'
import { timelineRange } from './model.ts'
import { TimelineList } from './TimelineList.tsx'

function Picker({ label, icon, value, select, children }: {
  label: string; icon: ReactNode; value?: string; select: (value?: string) => void; children: ReactNode
}) {
  return <label className="time-picker">
    {icon}
    <select className="field" aria-label={label} value={value ?? ''} onChange={(e) => select(e.target.value || undefined)}>
      <option value="">{label}</option>{children}
    </select>
    <ChevronDown />
  </label>
}

export function Timeline({ templates }: { templates: ReactNode }) {
  const semesters = useOrganizer((s) => s.data.semesters)
  const spaces = useShell((s) => s.spaces)
  const area = useShell((s) => s.area)
  const filter = useShell((s) => s.timelineFilter)
  const [showTemplates, setShowTemplates] = useState(false)
  const { from, to, spaceId, milestonesOnly } = timelineRange(semesters, filter)
  const query = useMemo(() => ({ from, to, area, spaceId, milestonesOnly }), [from, to, area, spaceId, milestonesOnly])
  const active = !!(area || spaceId || from || milestonesOnly)
  function change(timelineFilter: Navigation['timelineFilter']) {
    useShell.setState({ timelineFilter, focusedId: undefined, scrollTop: 0, listPage: 0 })
  }
  const clear = () => useShell.setState({
    area: undefined, timelineFilter: undefined, focusedId: undefined, scrollTop: 0, listPage: 0,
  })

  return <section className="timeline-page">
    <div className="time-controls">
      <header>
        <h1>成长时间线</h1>
        <Button className="time-template" aria-expanded={showTemplates}
          onClick={() => setShowTemplates(!showTemplates)}>记录模板<ChevronDown /></Button>
        <Button className="solid" onClick={() => useShell.getState().quickRecord()}><Plus />写记录</Button>
      </header>
      {showTemplates && <div className="time-templates" onClick={() => setShowTemplates(false)}>{templates}</div>}
      <div className="time-filters">
        {!!semesters.length && <Picker label="全部学期" icon={<CalendarDays />} value={filter?.semesterId}
          select={(semesterId) => change({ ...filter, semesterId })}>
          {semesters.map((term) => <option key={term.id} value={term.id}>{termLabel(term)}</option>)}
        </Picker>}
        <Picker label="全部方向" icon={<SlidersHorizontal />} value={area}
          select={(id) => useShell.setState({ area: id as Area | undefined, scrollTop: 0, focusedId: undefined })}>
          {areaKeys.map((key) => <option key={key} value={key}>{areas[key]}</option>)}
        </Picker>
        {!!spaces.length && <Picker label="全部空间" icon={<Folder />} value={filter?.spaceId}
          select={(spaceId) => change({ ...filter, spaceId })}>
          {spaces.map((space) => <option key={space.id} value={space.id}>{space.name}</option>)}
        </Picker>}
        <Button className="time-milestones" aria-pressed={!!filter?.milestonesOnly}
          onClick={() => change({ ...filter, milestonesOnly: !filter?.milestonesOnly })}>
          <Flag />里程碑
        </Button>
        {active && <Button className="icon-button" onClick={clear} title="重置筛选" aria-label="重置筛选"><X /></Button>}
      </div>
    </div>
    <TimelineList key={JSON.stringify(query)} query={query} semesters={semesters} reset={active ? clear : undefined} />
  </section>
}
