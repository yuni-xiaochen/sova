import { create } from 'zustand'
import type { CourseSpace, StudyDocument, ThemeMode } from '../../../../shared/index.ts'

interface ShellState {
  theme: ThemeMode
  resolvedTheme: 'light' | 'dark'
  themeError: boolean
  sidebarCollapsed: boolean
  inspectorCollapsed: boolean
  tab: 'tutor' | 'cards'
  status: 'loading' | 'ready' | 'error'
  spaces: CourseSpace[]
  documents: StudyDocument[]
  spaceId?: string
  documentId?: string
}

export const useShell = create<ShellState>(() => ({
  theme: 'system',
  resolvedTheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  themeError: false,
  sidebarCollapsed: false,
  inspectorCollapsed: false,
  tab: 'tutor',
  status: 'loading',
  spaces: [],
  documents: [],
}))

export function selectedDocument(state: ShellState) {
  return state.documents.find((doc) => doc.id === state.documentId)
}

export function selectSpace(spaceId: string) {
  const first = useShell.getState().documents.find((doc) => doc.spaceId === spaceId)
  useShell.setState({ spaceId, documentId: first?.id })
}

let libraryRequest = 0
export async function loadLibrary() {
  const request = ++libraryRequest
  useShell.setState({ status: 'loading' })
  const [spaces, documents] = await Promise.all([
    window.sova.invoke('spaces.list'),
    window.sova.invoke('documents.list', {}),
  ])
  if (request !== libraryRequest) return
  if (!spaces.ok || !documents.ok) {
    useShell.setState({ status: 'error' })
    return
  }
  const spaceId = spaces.data[0]?.id
  useShell.setState({
    status: 'ready',
    spaces: spaces.data,
    documents: documents.data,
    spaceId,
    documentId: documents.data.find((doc) => doc.spaceId === spaceId)?.id,
  })
}

function applyTheme(theme: ThemeMode, saved = false) {
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const resolvedTheme = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  document.documentElement.dataset.theme = resolvedTheme
  // A passive refresh after disk recovery must not dismiss a failed save.
  useShell.setState({ theme, resolvedTheme, themeError: !saved && useShell.getState().themeError })
}

// A notification during a write must read after that write has settled.
let pendingTheme = Promise.resolve()
export function changeTheme(theme?: ThemeMode) {
  pendingTheme = pendingTheme
    .then(async () => {
      const response = theme
        ? await window.sova.invoke('settings.update', { theme })
        : await window.sova.invoke('settings.get')
      if (response.ok) applyTheme(response.data.theme, theme !== undefined)
      else useShell.setState({ themeError: true })
    })
    .catch(() => {
      useShell.setState({ themeError: true })
    })
  return pendingTheme
}

export function watchTheme() {
  const scheme = window.matchMedia('(prefers-color-scheme: dark)')
  function resolveSystem() {
    if (useShell.getState().theme === 'system') applyTheme('system')
  }
  const refresh = () => void changeTheme()
  scheme.addEventListener('change', resolveSystem)
  window.addEventListener('sova:menu-theme', refresh)
  refresh()
  return () => {
    scheme.removeEventListener('change', resolveSystem)
    window.removeEventListener('sova:menu-theme', refresh)
  }
}
