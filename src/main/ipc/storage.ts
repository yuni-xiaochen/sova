import type { StorageService } from '../storage/client.ts'
import { type Handlers, RequestError } from './result.ts'

export interface StorageHandlerDependencies {
  choosePdfFile: () => Promise<string | null>
  onDocumentsDeleted?: (documentIds: string[]) => void
}

export function createStorageHandlers(
  storage: StorageService,
  dependencies: StorageHandlerDependencies,
) {
  const handlers = {
    'spaces.list': () => storage.listSpaces(),
    'spaces.organizer': () => storage.spaceOrganizer(),
    'spaces.organize': (request) => storage.organizeSpace(request),
    'spaces.create': (request) => storage.createSpace(request),
    'spaces.delete': async (request) => {
      const result = await storage.deleteSpace(request)
      const deletedDocumentIds = result.deletedDocumentIds ?? []
      if (deletedDocumentIds.length > 0) {
        dependencies.onDocumentsDeleted?.(deletedDocumentIds)
      }
      return { deletedId: result.deletedId }
    },
    'documents.list': (request) => storage.listDocuments(request),
    'documents.importPdf': async (request) => {
      const spaces = await storage.listSpaces()
      if (!spaces.some((space) => space.id === request.spaceId)) {
        throw new RequestError({ code: 'NOT_FOUND', message: 'Space not found' })
      }
      let filePath = request.filePath
      if (filePath === undefined) {
        const chosen = await dependencies.choosePdfFile()
        if (chosen === null) return null
        filePath = chosen
      }
      return storage.importPdf({ ...request, filePath })
    },
    'documents.updateProgress': (request) => storage.updateDocumentProgress(request),
    'documents.delete': async (request) => {
      const result = await storage.deleteDocument(request)
      dependencies.onDocumentsDeleted?.([request.documentId])
      return result
    },
    'highlights.listByDocument': (request) => storage.listHighlightsByDocument(request),
    'highlights.create': (request) => storage.createHighlight(request),
    'highlights.update': (request) => storage.updateHighlight(request),
    'highlights.delete': (request) => storage.deleteHighlight(request),
    'portfolio.list': (request) => storage.listAchievements(request),
    'portfolio.get': (request) => storage.getAchievement(request),
    'portfolio.save': (request) => storage.saveAchievement(request),
    'portfolio.delete': (request) => storage.deleteAchievement(request),
    'portfolio.materials': (request) => storage.findMaterials(request),
    'portfolio.impact': (request) => storage.evidenceImpact(request),
    'cards.list': (request) => storage.listCards(request),
    'cards.get': (request) => storage.getCard(request),
    'cards.timeline': (request) => storage.timeline(request),
    'cards.home': (request) => storage.home(request),
    'cards.calendar': (request) => storage.calendar(request),
    'cards.search': (request) => storage.searchCards(request),
    'cards.create': (request) => storage.createCard(request),
    'cards.update': (request) => storage.updateCard(request),
    'cards.delete': (request) => storage.deleteCard(request),
  } satisfies Partial<Handlers>
  return handlers
}
