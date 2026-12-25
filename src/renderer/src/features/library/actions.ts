import type { CourseSpace } from '../../../../shared/index.ts'
import type { IpcErrorCode } from '../../../../shared/ipc.ts'
import { useShell } from '../shell/store.ts'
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

export function selectSpace(spaceId: string) {
  const first = useShell.getState().documents.find((doc) => doc.spaceId === spaceId)
  useShell.setState({
    spaceId,
    documentId: first?.id,
    notice: undefined,
    actionError: undefined,
  })
  persistSelection(spaceId, first?.id)
}

export function selectDocument(documentId: string) {
  const doc = useShell.getState().documents.find((item) => item.id === documentId)
  if (!doc) return
  useShell.setState({
    spaceId: doc.spaceId,
    documentId: doc.id,
    notice: undefined,
    actionError: undefined,
  })
  persistSelection(doc.spaceId, doc.id)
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
  useShell.setState({ status: 'loading', notice: undefined, actionError: undefined, importing: false })
  try {
    const [spacesResponse, documentsResponse] = await Promise.all([
      window.sova.invoke('spaces.list'),
      window.sova.invoke('documents.list', {}),
    ])
    if (request !== libraryRequest) return
    if (!spacesResponse.ok || !documentsResponse.ok) {
      useShell.setState({ status: 'error' })
      return
    }
    const spaces = spacesResponse.data
    const documents = documentsResponse.data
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
    useShell.setState({ status: 'error' })
  }
}

export async function createSpace(input: {
  name: string
  category: CourseSpace['category']
  semester?: string
}): Promise<boolean> {
  useShell.setState({ actionError: undefined, notice: undefined })
  const name = input.name.trim()
  const semester = input.semester?.trim()
  const response = await window.sova.invoke('spaces.create', {
    name,
    category: input.category,
    ...(semester ? { semester } : {}),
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
  useShell.setState({
    spaces: [...state.spaces, space],
    spaceId: space.id,
    documentId: undefined,
  })
  persistSelection(space.id, undefined)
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
  useShell.setState({
    spaces,
    documents,
    spaceId: nextSpaceId,
    documentId: nextDocumentId,
  })
  persistSelection(nextSpaceId, nextDocumentId)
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
  useShell.setState({ documents, documentId: nextDocumentId })
  persistSelection(state.spaceId, nextDocumentId)
  return true
}

export async function importPdf(spaceId: string): Promise<void> {
  if (!spaceId) return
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
    const documents = state.documents.some((doc) => doc.id === document.id)
      ? state.documents.map((doc) => (doc.id === document.id ? document : doc))
      : [...state.documents, document]
    const targetSpace = state.spaces.find((space) => space.id === document.spaceId)
    if (duplicated) {
      useShell.setState({
        documents,
        spaceId: document.spaceId,
        documentId: document.id,
        importing: false,
        notice: targetSpace
          ? `该 PDF 已存在于「${targetSpace.name}」，已为你定位到已有文档`
          : '该 PDF 已导入过，已为你定位到已有文档',
      })
    } else {
      useShell.setState({
        documents,
        spaceId: document.spaceId,
        documentId: document.id,
        importing: false,
      })
    }
    persistSelection(document.spaceId, document.id)
  } catch {
    useShell.setState({ importing: false, actionError: '导入 PDF 失败，请重试' })
  }
}
