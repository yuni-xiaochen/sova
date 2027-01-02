import type { PortfolioDialog } from '../portfolio/model.ts'
import { create } from 'zustand'
import { organize } from '../spaces/organizer.ts'
import { saveSelection } from '../library/selectionStorage.ts'
import { travel, visit, type Direction, type Navigation } from './navigation.ts'
import type { Area, Destination, Editor } from '../workspace/entries.ts'
import type {
  CourseSpace,
  StudyDocument,
  ThemeMode,
  CitationJumpTarget,
  NormalizedRect,
  SelectionAction,
  DocumentAnchor,
} from '../../../../shared/index.ts'

export interface LibraryNotice {
  message: string
  locate?: { spaceId: string; documentId: string }
}

export interface SelectionActionEvent {
  id: string
  action: SelectionAction
  anchor: DocumentAnchor
  surroundingContext: string
  documentTitle: string
  highlightId?: string
}

export interface PendingJump {
  id: string
  target: CitationJumpTarget
  highlightId?: string
  rects?: NormalizedRect[]
}

interface ShellState extends Navigation {
  previewOpen: boolean
  move: (direction: Direction) => void
  portfolioDialog?: PortfolioDialog
  editor?: Editor
  quickRecord: (preset?: Pick<Editor, 'template' | 'area' | 'projectId'>) => void
  savedRecord?: { id: string; day: string; area?: Area; projectId?: string; reveal?: boolean }
  assistantOpen: boolean
  settingsPage: 'appearance' | 'models' | 'keyboard'
  navigate: (view: Destination, area?: Area, day?: string) => void
  pendingJump?: PendingJump
  pendingSelectionAction?: SelectionActionEvent
  jumpToAnchor: (
    target: CitationJumpTarget,
    highlightId?: string,
    rects?: NormalizedRect[],
  ) => Promise<void>
  dispatchSelectionAction: (event: Omit<SelectionActionEvent, 'id'>) => void
  clearPendingJump: (id: string) => void
  clearPendingSelectionAction: (id: string) => void
  progressVersion: ReadonlyMap<string, number>
  snapshotProgress: (id: string, page: number, count?: number) => number
  patchDocument: (doc: StudyDocument, version?: number) => void
  /** Live reader page updated immediately on navigation, independent of the 350ms save debounce. */
  livePage?: { documentId: string; page: number }
  setLivePage: (documentId: string, page: number) => void
  theme: ThemeMode
  resolvedTheme: 'light' | 'dark'
  themeError: boolean
  sidebarCollapsed: boolean
  inspectorCollapsed: boolean
  tab: 'tutor' | 'cards'
  status: 'loading' | 'ready' | 'error'
  spaces: CourseSpace[]
  documents: StudyDocument[]
  importing: boolean
  spaceFormOpen: boolean
  notice?: LibraryNotice
  actionError?: string
  mutationVersion: number
  cardsVersion: number
  bumpCardsVersion: () => void
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
}

let jumpSequence = 0

export const useShell = create<ShellState>((set, get) => ({
  view: 'today',
  query: '',
  listPage: 0,
  scrollTop: 0,
  back: [],
  forward: [],
  previewOpen: false,
  assistantOpen: false,
  settingsPage: 'models',
  quickRecord(preset) {
    const { spaces, projectId, area } = get()
    const owner = projectId ?? get().timelineFilter?.spaceId
    const context = preset ?? { projectId: owner, area: spaces.find((s) => s.id === owner)?.category ?? area }
    set({ editor: { ...context, kind: 'journal' }, savedRecord: undefined })
  },
  navigate(view, area, day) {
    const state = get()
    if (state.previewOpen) return
    const route = view === 'reader'
      ? { view, documentId: state.documentId, spaceId: state.spaceId }
      : { view, area, day }
    set(visit(state, route))
    if (view === 'reader' && state.spaceId) {
      void organize({ action: 'visit', spaceId: state.spaceId, documentId: state.documentId })
    }
  },
  move(direction) {
    const state = get()
    if (state.editor || state.portfolioDialog || state.settingsOpen || state.previewOpen) return
    const next = travel(state, direction)
    if (!next) return
    set(next)
    if (next.projectId) void organize({ action: 'visit', spaceId: next.projectId })
    if (next.view === 'reader' && next.spaceId) {
      void organize({ action: 'visit', spaceId: next.spaceId, documentId: next.documentId })
    }
    if (next.view === 'reader') saveSelection({ spaceId: next.spaceId, documentId: next.documentId })
  },
  dispatchSelectionAction(event) {
    set({
      view: 'reader',
      area: undefined,
      day: undefined,
      inspectorCollapsed: false,
      tab: event.action === 'save-card' ? 'cards' : 'tutor',
      pendingSelectionAction: { ...event, id: crypto.randomUUID() },
    })
  },
  clearPendingSelectionAction(id) {
    if (get().pendingSelectionAction?.id === id) set({ pendingSelectionAction: undefined })
  },
  clearPendingJump(id) {
    if (get().pendingJump?.id === id) set({ pendingJump: undefined })
  },
  progressVersion: new Map(),
  snapshotProgress(id, page, count) {
    const versions = new Map(get().progressVersion)
    const version = (versions.get(id) ?? 0) + 1
    versions.set(id, version)
    set((state) => ({
      progressVersion: versions,
      // A failed count correction must be retried on the next open.
      documents: state.documents.map((doc) =>
        doc.id === id && count === undefined ? { ...doc, lastReadPage: page } : doc,
      ),
    }))
    return version
  },
  patchDocument(doc, version) {
    if (version !== undefined && get().progressVersion.get(doc.id) !== version) return
    set((state) => ({
      documents: state.documents.map((item) => (item.id === doc.id ? doc : item)),
    }))
  },
  livePage: undefined,
  setLivePage(documentId, page) {
    const current = get().livePage
    if (current?.documentId === documentId && current.page === page) return
    set({ livePage: { documentId, page } })
  },
  async jumpToAnchor(target, highlightId, rects) {
    const sequence = ++jumpSequence
    const { documentId } = target.anchor
    const { documents, spaceId, selectionVersion, mutationVersion } = get()
    const valid = () =>
      sequence === jumpSequence &&
      get().selectionVersion === selectionVersion &&
      get().mutationVersion === mutationVersion
    const pendingJump = { id: crypto.randomUUID(), target, highlightId, rects }
    if (documentId === get().documentId) {
      set({ ...visit(get(), { view: 'reader', spaceId, documentId }), pendingJump })
      if (spaceId) void organize({ action: 'visit', spaceId, documentId })
      return
    }
    try {
      let doc = documents.find((item) => item.id === documentId)
      if (!doc) {
        const all = await window.sova.invoke('documents.list', {})
        if (!valid()) return
        if (all.ok) doc = all.data.find((item) => item.id === documentId)
      }
      if (!doc) throw new Error()
      const dest = doc.spaceId
      let updated = get().documents
      if (dest !== spaceId || !updated.some((item) => item.id === documentId)) {
        const list = await window.sova.invoke('documents.list', { spaceId: dest })
        if (!valid()) return
        if (!list.ok || !list.data.some((item) => item.id === documentId)) throw new Error()
        updated = [
          ...get().documents.filter((item) => item.spaceId !== dest),
          ...list.data
            .filter((item) => item.spaceId === dest)
            .map((item) => {
              if (!get().progressVersion.has(item.id)) return item
              return get().documents.find((doc) => doc.id === item.id) ?? item
            }),
        ]
      }
      set({
        ...visit(get(), { view: 'reader', spaceId: dest, documentId }),
        pendingJump,
        documents: updated,
      })
      saveSelection({ spaceId: dest, documentId })
      void organize({ action: 'visit', spaceId: dest, documentId })
    } catch {
      if (valid()) set({ actionError: '无法定位引用的文档，请检查资料库。' })
    }
  },
  theme: 'system',
  resolvedTheme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  themeError: false,
  sidebarCollapsed: false,
  inspectorCollapsed: false,
  tab: 'tutor',
  status: 'loading',
  spaces: [],
  documents: [],
  importing: false,
  spaceFormOpen: false,
  selectionVersion: 0,
  mutationVersion: 0,
  cardsVersion: 0,
  bumpCardsVersion() {
    set((state) => ({ cardsVersion: state.cardsVersion + 1 }))
  },
  settingsOpen: false,
  setSettingsOpen(open) {
    set({ settingsOpen: open, settingsPage: 'models' })
  },
}))

export function selectedDocument(state: ShellState) {
  return state.documents.find((doc) => doc.id === state.documentId)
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
