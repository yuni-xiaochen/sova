import { ArrowUpRight, Check, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '../../components/ui/Button.tsx'
import { useShell } from '../shell/store.ts'
import { areas } from './entries.ts'

function dismiss() {
  useShell.setState({ savedRecord: undefined })
}

export function RecordFeedback() {
  const saved = useShell((s) => s.savedRecord)
  const project = useShell((s) => s.savedRecord?.projectId
    ? s.spaces.find((space) => space.id === s.savedRecord?.projectId)?.name : undefined)
  const blocked = useShell((s) => !!s.editor || s.previewOpen || s.settingsOpen)
  const [paused, setPaused] = useState<string>()
  useEffect(() => {
    if (!saved) return
    if (blocked) { dismiss(); return }
    if (paused === saved.id && !saved.reveal) return
    const timer = window.setTimeout(dismiss, saved.reveal ? 2500 : 9000)
    return () => window.clearTimeout(timer)
  }, [saved, paused, blocked])

  useEffect(() => {
    if (!saved || saved.reveal || blocked) return
    // Prefer the dialog's own focus restoration. A template or sample may have disappeared.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      const trigger = document.getElementById('today-record') ?? document.getElementById('quick-record')
      trigger?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [saved, blocked])

  if (!saved || saved.reveal || blocked) return null
  const destination = [saved.day, saved.area ? areas[saved.area] : '未分类', project].filter(Boolean).join(' · ')
  function showRecord() {
    if (!saved) return
    useShell.getState().navigate('journal', saved.area, saved.day)
    useShell.setState({ savedRecord: { ...saved, reveal: true }, listPage: 0, scrollTop: 0 })
  }

  return (
    <div className="record-feedback" onMouseEnter={() => setPaused(saved.id)} onMouseLeave={() => setPaused(undefined)}
      onFocus={() => setPaused(saved.id)} onBlur={() => setPaused(undefined)}>
      <span role="status"><Check />已保存<span className="truncate" title={destination}>{destination}</span></span>
      <Button onClick={showRecord}>查看记录<ArrowUpRight /></Button>
      <Button className="icon-button" aria-label="关闭保存提示" onClick={dismiss}><X /></Button>
    </div>
  )
}
