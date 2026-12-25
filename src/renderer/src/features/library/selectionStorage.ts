export interface SavedSelection {
  spaceId?: string
  documentId?: string
}

const STORAGE_KEY = 'sova:last-selection'

export function loadSavedSelection(): SavedSelection {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const record = parsed as Record<string, unknown>
    return {
      spaceId: typeof record.spaceId === 'string' && record.spaceId ? record.spaceId : undefined,
      documentId:
        typeof record.documentId === 'string' && record.documentId ? record.documentId : undefined,
    }
  } catch {
    return {}
  }
}

export function saveSelection(selection: SavedSelection) {
  try {
    const payload: Record<string, string> = {}
    if (selection.spaceId) payload.spaceId = selection.spaceId
    if (selection.documentId) payload.documentId = selection.documentId
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload))
  } catch {
    // Storage can be unavailable in restricted renderer contexts; selection is best-effort.
  }
}
