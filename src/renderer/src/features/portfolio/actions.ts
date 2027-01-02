import { useEffect, useState } from 'react'
import type { Achievement, Evidence } from '../../../../shared/portfolio.ts'
import { useShell } from '../shell/store.ts'
import { mapEntries } from '../workspace/entries.ts'

export function collect(recordId?: string) {
  useShell.setState({ portfolioDialog: { mode: 'new', recordId } })
}

export function showAchievement(id?: string) {
  if (useShell.getState().view !== 'portfolio') useShell.getState().navigate('portfolio')
  useShell.setState({ portfolioDialog: undefined, focusedId: id, assistantOpen: false,
    ...(id && { inspectorCollapsed: false }) })
}

export async function readEntry(id: string) {
  const result = await window.sova.invoke('cards.get', { cardId: id })
  if (!result.ok) throw new Error()
  const { spaces, documents } = useShell.getState()
  return mapEntries([result.data], spaces, documents)[0]
}

export async function openSource({ title, ref }: Evidence) {
  const shell = useShell.getState()
  if (ref.kind === 'pdf') {
    await shell.jumpToAnchor({ label: title, anchor: { documentId: ref.id, page: ref.page ?? 1, exactQuote: '' } })
  } else if (ref.kind !== 'link') {
    const entry = await readEntry(ref.id)
    if (shell.selectionVersion === useShell.getState().selectionVersion) useShell.setState({ editor: entry })
  }
}

export function useCurrentAchievement() {
  const id = useShell((s) => s.view === 'portfolio' ? s.focusedId : undefined)
  const version = useShell((s) => s.view === 'portfolio' ? s.cardsVersion : 0)
  const mutation = useShell((s) => s.view === 'portfolio' ? s.mutationVersion : 0)
  const [item, setItem] = useState<Achievement>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setFailed(false)
    if (!id) { setItem(undefined); return }
    window.sova.invoke('portfolio.get', { id }).then((result) => {
      if (!current) return
      if (!result.ok) setFailed(true)
      else if (result.data) setItem(result.data)
      else showAchievement()
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [id, version, mutation, attempt])
  return { id, item: item?.id === id && !failed ? item : undefined, failed, retry: () => setAttempt((n) => n + 1) }
}

export type Current = ReturnType<typeof useCurrentAchievement>
