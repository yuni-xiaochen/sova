import type { CourseSpace, StudyDocument } from '../../../../shared/index.ts'
import type { IpcErrorCode } from '../../../../shared/ipc.ts'
import { type LibraryNotice, useShell } from '../shell/store.ts'
import { visit } from '../shell/navigation.ts'
import { organize, useOrganizer } from '../spaces/organizer.ts'
import { loadSavedSelection, saveSelection } from './selectionStorage.ts'

const IMPORT_ERROR_MESSAGES: Partial<Record<IpcErrorCode, string>> = {
  NOT_FOUND: '找不到所选 PDF 文件，请确认文件仍然存在',
  INVALID_INPUT: '所选文件不是有效的 PDF 文件',
  PERMISSION_DENIED: '没有读取该 PDF 文件的权限',
  STORAGE_ERROR: '保存本地资料失败，请稍后重试',
}

function importErrorMessage(code: IpcErrorCode) {
  return IMPORT_ERROR_MESSAGES[code] ?? '导入 PDF 失败，请重试'
}

function persistSelection(spaceId?: string, documentId?: string) {
  saveSelection({ spaceId, documentId })
}

function applySelection(
  spaceId: string | undefined,
  documentId: string | undefined,
  clearMessages = true,
) {
  useShell.setState((state) => ({
    ...visit(state, { view: 'reader', spaceId, documentId }),
    ...(clearMessages ? { notice: undefined, actionError: undefined } : {}),
  }))
  persistSelection(spaceId, documentId)
  if (spaceId) void organize({ action: 'visit', spaceId, documentId })
}

export function openSpace(projectId: string) {
  const state = useShell.getState()
  if (!state.spaces.some((space) => space.id === projectId)) return
  useShell.setState({ ...visit(state, { view: 'space', projectId }), actionError: undefined, notice: undefined })
  void organize({ action: 'visit', spaceId: projectId })
}

export function selectSpace(spaceId: string) {
  const recent = useOrganizer.getState().data.recent.find((r) => r.spaceId === spaceId)
  const docs = useShell.getState().documents.filter((doc) => doc.spaceId === spaceId)
  applySelection(spaceId, (docs.find((doc) => doc.id === recent?.documentId) ?? docs[0])?.id)
}

export function selectDocument(documentId: string) {
  const doc = useShell.getState().documents.find((item) => item.id === documentId)
  if (!doc) return
  applySelection(doc.spaceId, doc.id)
}

export function locateDocument(spaceId: string, documentId: string) {
  const state = useShell.getState()
  const doc = state.documents.find((item) => item.id === documentId)
  if (!doc || !state.spaces.some((space) => space.id === doc.spaceId)) return
  applySelection(doc.spaceId, doc.id)
}

export function dismissNotice() {
  useShell.setState({ notice: undefined })
}

export function dismissActionError() {
  useShell.setState({ actionError: undefined })
}

let libraryRequest = 0
export async function loadLibrary() {
  const request = ++libraryRequest
  const startMutation = useShell.getState().mutationVersion
  const startSelection = useShell.getState().selectionVersion
  useShell.setState({ status: 'loading', notice: undefined, actionError: undefined })
  try {
    const [spacesResponse, documentsResponse] = await Promise.all([
      window.sova.invoke('spaces.list'),
      window.sova.invoke('documents.list', {}),
    ])
    if (request !== libraryRequest) return
    if (!spacesResponse.ok || !documentsResponse.ok) {
      if (startMutation !== useShell.getState().mutationVersion) {
        useShell.setState({ status: 'ready' })
        return
      }
      useShell.setState({ status: 'error' })
      return
    }
    const spaces = spacesResponse.data
    const documents = documentsResponse.data
    if (startMutation !== useShell.getState().mutationVersion) {
      // A local mutation landed while this snapshot was in flight; keep the newer state.
      useShell.setState({ status: 'ready' })
      return
    }
    const current = useShell.getState()
    if (
      startSelection !== current.selectionVersion &&
      current.spaceId &&
      spaces.some((space) => space.id === current.spaceId)
    ) {
      const keepDoc = current.documentId
        ? documents.find((doc) => doc.id === current.documentId && doc.spaceId === current.spaceId)
            ?.id
        : undefined
      const documentId = keepDoc ?? documents.find((doc) => doc.spaceId === current.spaceId)?.id
      useShell.setState({ status: 'ready', spaces, documents, documentId })
      persistSelection(current.spaceId, documentId)
      return
    }
    const saved = loadSavedSelection()
    let spaceId: string | undefined
    let documentId: string | undefined
    const savedDocument = saved.documentId
      ? documents.find((doc) => doc.id === saved.documentId)
      : undefined
    if (savedDocument && spaces.some((space) => space.id === savedDocument.spaceId)) {
      spaceId = savedDocument.spaceId
      documentId = savedDocument.id
    } else if (saved.spaceId && spaces.some((space) => space.id === saved.spaceId)) {
      spaceId = saved.spaceId
      documentId = documents.find((doc) => doc.spaceId === spaceId)?.id
    } else {
      spaceId = spaces[0]?.id
      documentId = documents.find((doc) => doc.spaceId === spaceId)?.id
    }
    useShell.setState({ status: 'ready', spaces, documents, spaceId, documentId })
    persistSelection(spaceId, documentId)
  } catch {
    if (request !== libraryRequest) return
    if (startMutation !== useShell.getState().mutationVersion) {
      useShell.setState({ status: 'ready' })
      return
    }
    useShell.setState({ status: 'error' })
  }
}

export async function createSpace(input: {
  name: string
  category: CourseSpace['category']
  semester?: string
  semesterId?: string
}, showHome = false): Promise<boolean> {
  useShell.setState({ actionError: undefined, notice: undefined })
  const name = input.name.trim()
  const semester = input.semester?.trim()
  const response = await window.sova.invoke('spaces.create', {
    name,
    category: input.category,
    ...(semester ? { semester } : {}),
    ...(input.semesterId ? { semesterId: input.semesterId } : {}),
  })
  if (!response.ok) {
    useShell.setState({
      actionError:
        response.error.code === 'INVALID_INPUT'
          ? '请输入有效的空间名称与分类'
          : '创建空间失败，请重试',
    })
    return false
  }
  const space = response.data
  const state = useShell.getState()
  if (state.spaces.some((item) => item.id === space.id)) {
    return true
  }
  useShell.setState((current) => ({
    ...visit(current, showHome ? { view: 'space', projectId: space.id, spaceId: current.spaceId ?? space.id }
      : { view: 'reader', spaceId: space.id, documentId: undefined }),
    spaces: [...current.spaces, space],
    mutationVersion: current.mutationVersion + 1,
  }))
  if (!showHome || !state.spaceId) persistSelection(space.id, undefined)
  void organize({ action: 'visit', spaceId: space.id })
  return true
}

export async function deleteSpace(spaceId: string, cascadeDocuments = false): Promise<boolean> {
  useShell.setState({ actionError: undefined, notice: undefined })
  const response = await window.sova.invoke(
    'spaces.delete',
    cascadeDocuments ? { spaceId, cascadeDocuments: true } : { spaceId },
  )
  if (!response.ok) {
    useShell.setState({
      actionError:
        response.error.code === 'CONFLICT'
          ? '该空间仍包含文档，请确认是否一并删除'
          : '删除空间失败，请重试',
    })
    return false
  }
  const state = useShell.getState()
  const spaces = state.spaces.filter((space) => space.id !== spaceId)
  const documents = state.documents.filter((doc) => doc.spaceId !== spaceId)
  let nextSpaceId = state.spaceId
  let nextDocumentId = state.documentId
  if (state.spaceId === spaceId) {
    nextSpaceId = spaces[0]?.id
    nextDocumentId = documents.find((doc) => doc.spaceId === nextSpaceId)?.id
  } else if (nextDocumentId && !documents.some((doc) => doc.id === nextDocumentId)) {
    nextDocumentId = documents.find((doc) => doc.spaceId === nextSpaceId)?.id
  }
  const selectionChanged = nextSpaceId !== state.spaceId || nextDocumentId !== state.documentId
  useShell.setState((current) => ({
    spaces,
    documents,
    spaceId: nextSpaceId,
    documentId: nextDocumentId,
    pendingJump:
      current.pendingJump?.target.anchor.documentId === nextDocumentId
        ? current.pendingJump
        : undefined,
    selectionVersion: current.selectionVersion + (selectionChanged ? 1 : 0),
    mutationVersion: current.mutationVersion + 1,
  }))
  persistSelection(nextSpaceId, nextDocumentId)
  if (state.projectId === spaceId) useShell.getState().navigate('spaces')
  void organize()
  return true
}

export async function deleteDocument(documentId: string): Promise<boolean> {
  useShell.setState({ actionError: undefined, notice: undefined })
  const response = await window.sova.invoke('documents.delete', { documentId })
  if (!response.ok) {
    useShell.setState({ actionError: '删除文档失败，请重试' })
    return false
  }
  const state = useShell.getState()
  const documents = state.documents.filter((doc) => doc.id !== documentId)
  let nextDocumentId = state.documentId
  if (state.documentId === documentId) {
    nextDocumentId = documents.find((doc) => doc.spaceId === state.spaceId)?.id
  }
  const selectionChanged = nextDocumentId !== state.documentId
  useShell.setState((current) => ({
    documents,
    documentId: nextDocumentId,
    pendingJump:
      current.pendingJump?.target.anchor.documentId === nextDocumentId
        ? current.pendingJump
        : undefined,
    selectionVersion: current.selectionVersion + (selectionChanged ? 1 : 0),
    mutationVersion: current.mutationVersion + 1,
  }))
  persistSelection(state.spaceId, nextDocumentId)
  void organize()
  return true
}

export async function importPdf(spaceId: string): Promise<void> {
  if (!spaceId) return
  const startSelection = useShell.getState().selectionVersion
  useShell.setState({ importing: true, actionError: undefined, notice: undefined })
  try {
    const response = await window.sova.invoke('documents.importPdf', { spaceId })
    if (!response.ok) {
      useShell.setState({
        importing: false,
        actionError: importErrorMessage(response.error.code),
      })
      return
    }
    if (response.data === null) {
      useShell.setState({ importing: false })
      return
    }
    const { document, duplicated } = response.data
    const state = useShell.getState()
    const documents: StudyDocument[] = state.documents.some((doc) => doc.id === document.id)
      ? state.documents.map((doc) => (doc.id === document.id ? document : doc))
      : [...state.documents, document]
    const targetSpace = state.spaces.find((space) => space.id === document.spaceId)
    const targetExists = targetSpace !== undefined
    const canAutoSelect = state.selectionVersion === startSelection && targetExists
    const base = duplicated
      ? targetSpace
        ? `该 PDF 已存在于「${targetSpace.name}」`
        : '该 PDF 已存在'
      : `已导入「${document.title}」`
    const notice: LibraryNotice = {
      message: canAutoSelect && !duplicated ? 'PDF 已导入' : base,
      ...(targetExists && !canAutoSelect
        ? { locate: { spaceId: document.spaceId, documentId: document.id } }
        : {}),
    }
    if (canAutoSelect) {
      useShell.setState((current) => ({
        ...visit(current, { view: 'reader', spaceId: document.spaceId, documentId: document.id }),
        documents,
        importing: false,
        notice,
        mutationVersion: current.mutationVersion + 1,
      }))
      persistSelection(document.spaceId, document.id)
      void organize({ action: 'visit', spaceId: document.spaceId, documentId: document.id })
    } else {
      useShell.setState((current) => ({
        documents,
        importing: false,
        notice,
        mutationVersion: current.mutationVersion + 1,
      }))
    }
  } catch {
    useShell.setState({ importing: false, actionError: '导入 PDF 失败，请重试' })
  }
}
